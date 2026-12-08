/**
 * Categorização por IA (marco 1.8; documento interno, seção 2.8). Quarto passo da ordem
 * regra → histórico → IA → você, opcional e desligado por padrão.
 *
 * - Junta os lançamentos de gasto sem categoria por estabelecimento (ou pela descrição normalizada, quando
 *   não há estabelecimento) e manda um pedido por estabelecimento num lote (Message Batches, metade do
 *   preço). Vai só a descrição normalizada (sem datas e com números longos mascarados) e o valor, mais a
 *   lista de categorias. Nada disso vai para os logs.
 * - A resposta é validada aqui (zod e lista de categorias); fora da lista é descartada.
 * - Confiança acima do limite: categoria "sugerida" com selo IA e sugestão `auto_applied`. Abaixo (ou com
 *   "sempre perguntar"): sugestão `pending` e item de revisão `ai_category_suggestion`. Aceitar na revisão
 *   grava a categoria como sua (alimenta o histórico do estabelecimento).
 * - A chave fica em `secrets` (banco cifrado, fora da auditoria e da exportação). Ligar, desligar, limite,
 *   lotes e custo ficam em `settings`, que é auditada; as categorias aplicadas, com o ator `ai`.
 */
import Anthropic from '@anthropic-ai/sdk';
import { foldText, systemTreatment, ulid, type Treatment } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  AI_BATCH_PRICE,
  AI_MODEL,
  aiDecisionBody,
  aiKeyBody,
  aiSettingsBody,
  type AiPayload,
  type AiReviewDetail,
  type AiRun,
  type AiStatus,
  type AiThreshold,
} from '@ped/shared';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { applyHistory } from './categorize';
import { conflict, HttpError, notFound } from './errors';

const { transactions: t, categories, categorySuggestions: cs, reviewQueue: q, settings, secrets } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const SETTINGS_KEY = 'ai';
const SECRET_KEY = 'ai.api_key';
export const AI_ACTOR = 'ai';
/** Estabelecimentos por lote. */
const MAX_GROUPS = 300;
/** Intervalo mínimo entre dois lotes automáticos. */
const SUBMIT_EVERY_MS = 20 * 3600_000;
/** Tratamentos que não são gasto do dia a dia: ficam fora da categorização. */
const SKIP_TREATMENTS = new Set<Treatment>(['transfer', 'excluded', 'investment', 'income']);

/** O pedaço do SDK que usamos; injetável nos testes. */
export type AiBatches = Pick<Anthropic['messages']['batches'], 'create' | 'retrieve' | 'results'>;
export type AiClientFactory = (apiKey: string) => AiBatches;
export const defaultAiClient: AiClientFactory = (apiKey) => new Anthropic({ apiKey }).messages.batches;

interface AiState {
  enabled: boolean;
  threshold: AiThreshold;
  pending: AiStatus['pending'];
  lastRun: AiRun | null;
  lastError: string | null;
  lastSubmitAt: string | null;
  /** Custo em US$ por mês (AAAA-MM). */
  costs: Record<string, number>;
}
const EMPTY: AiState = {
  enabled: false,
  threshold: '0.9',
  pending: null,
  lastRun: null,
  lastError: null,
  lastSubmitAt: null,
  costs: {},
};

// ---------------------------------------------------------------------------------------------------------
// O que é enviado

/** Descrição como vai para a IA: sem acento, maiúsculas, sem datas e com números de 4+ dígitos mascarados. */
export function normalizeForAi(raw: string): string {
  return foldText(raw)
    .toUpperCase()
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ')
    .replace(/\d{4,}/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

interface Candidate {
  id: string;
  merchantId: string | null;
  descriptionRaw: string;
  amountCents: number;
}
const groupKey = (c: Pick<Candidate, 'merchantId' | 'descriptionRaw'>) =>
  c.merchantId ? `m:${c.merchantId}` : `d:${normalizeForAi(c.descriptionRaw)}`;

/** Gastos sem categoria, agrupados por estabelecimento; o primeiro de cada grupo é o mais recente. */
function candidateGroups(db: Db): Map<string, Candidate[]> {
  const asked = new Set(
    db
      .select({ id: cs.transactionId })
      .from(cs)
      .where(and(eq(cs.source, 'ai'), inArray(cs.status, ['pending', 'rejected'])))
      .all()
      .map((r) => r.id),
  );
  const rows = db
    .select({
      id: t.id,
      kind: t.kind,
      treatment: t.treatment,
      merchantId: t.merchantId,
      descriptionRaw: t.descriptionRaw,
      amountCents: t.amountCents,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), isNull(t.categoryId), eq(t.direction, 'debit')))
    .orderBy(desc(t.competenceDate), desc(t.id))
    .all();
  const groups = new Map<string, Candidate[]>();
  for (const r of rows) {
    const treatment = systemTreatment(r.kind) ?? (r.treatment as Treatment);
    if (SKIP_TREATMENTS.has(treatment) || asked.has(r.id)) continue;
    if (!normalizeForAi(r.descriptionRaw)) continue;
    const k = groupKey(r);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  return groups;
}

const payloadOf = (c: Candidate): AiPayload => ({
  descricao: normalizeForAi(c.descriptionRaw),
  valor: -c.amountCents / 100,
});

// ---------------------------------------------------------------------------------------------------------
// Categorias, prompt e resposta

interface CatTree {
  parents: { id: string; name: string; subs: { id: string; name: string }[] }[];
}
function categoryTree(db: Db): CatTree {
  const rows = db
    .select({ id: categories.id, parentId: categories.parentId, name: categories.name })
    .from(categories)
    .where(isNull(categories.deletedAt))
    .orderBy(categories.name)
    .all();
  const parents = rows
    .filter((r) => !r.parentId)
    .map((p) => ({
      id: p.id,
      name: p.name,
      subs: rows.filter((r) => r.parentId === p.id).map((s) => ({ id: s.id, name: s.name })),
    }));
  return { parents };
}

function systemPrompt(tree: CatTree): string {
  const list = tree.parents
    .map((p) => `- ${p.name}${p.subs.length ? `: ${p.subs.map((s) => s.name).join(', ')}` : ''}`)
    .join('\n');
  return [
    'Você categoriza gastos pessoais de uma pessoa no Brasil, lançados em cartão de crédito ou conta corrente.',
    'Cada pedido traz a descrição como aparece na fatura ou no extrato (sem acentos, com números longos trocados por #) e o valor em reais (negativo é gasto).',
    'Escolha a categoria e a subcategoria mais prováveis da lista abaixo. Use o nome exatamente como está na lista. Se nenhuma subcategoria servir, deixe a subcategoria vazia.',
    'Em "confidence", dê um número de 0 a 1: perto de 1 só quando o estabelecimento é inequívoco; nomes genéricos, siglas ou transferências para pessoas pedem confiança baixa.',
    '',
    'Categorias (categoria: subcategorias):',
    list,
  ].join('\n');
}

function outputSchema(tree: CatTree) {
  return {
    type: 'object',
    properties: {
      category: { type: 'string', enum: tree.parents.map((p) => p.name) },
      subcategory: { type: 'string' },
      confidence: { type: 'number' },
    },
    required: ['category', 'subcategory', 'confidence'],
    additionalProperties: false,
  };
}

const answer = z.object({
  category: z.string(),
  subcategory: z.string(),
  confidence: z.number().min(0).max(1),
});

/** Resposta da IA → categoria (a subcategoria quando existe; senão a categoria). Fora da lista: null. */
export function resolveAnswer(
  tree: CatTree,
  text: string,
): { categoryId: string; name: string; confidence: number } | null {
  let parsed: z.infer<typeof answer>;
  try {
    parsed = answer.parse(JSON.parse(text));
  } catch {
    return null;
  }
  const same = (a: string, b: string) => foldText(a) === foldText(b);
  const parent = tree.parents.find((p) => same(p.name, parsed.category));
  if (!parent) return null;
  const sub = parsed.subcategory ? parent.subs.find((s) => same(s.name, parsed.subcategory)) : undefined;
  return sub
    ? { categoryId: sub.id, name: `${parent.name} › ${sub.name}`, confidence: parsed.confidence }
    : { categoryId: parent.id, name: parent.name, confidence: parsed.confidence };
}

function friendlyError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError)
    return 'a Anthropic recusou a chave; confira e cadastre de novo';
  if (e instanceof Anthropic.PermissionDeniedError) return 'a chave não tem permissão para usar a API';
  if (e instanceof Anthropic.RateLimitError) return 'limite de uso da API atingido; tento de novo mais tarde';
  if (e instanceof Anthropic.APIConnectionError)
    return 'sem conexão com a Anthropic; tento de novo mais tarde';
  if (e instanceof Anthropic.APIError) return `erro da API da Anthropic (${e.status ?? 'sem status'})`;
  return 'falha inesperada ao falar com a Anthropic';
}

const month = () => new Date().toISOString().slice(0, 7);
const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/** Hora local de Brasília, para mandar o lote automático de madrugada. */
const brHour = () =>
  Number(
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hour12: false,
      timeZone: 'America/Sao_Paulo',
    }).format(new Date()),
  ) % 24;

// ---------------------------------------------------------------------------------------------------------
// Serviço

export interface AiService {
  /** Chamado de hora em hora: busca o lote pendente ou, de madrugada, manda um novo. */
  tick(): Promise<void>;
}

export function registerAi(
  app: FastifyInstance,
  getDb: () => Db | null,
  auth: preHandlerHookHandler,
  makeClient: AiClientFactory = defaultAiClient,
): AiService {
  const log: FastifyBaseLogger = app.log;
  let busy: Promise<unknown> = Promise.resolve();
  /** Uma operação com a API por vez (o timer e o "rodar agora" não se atropelam). */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = busy.then(fn, fn);
    busy = run.catch(() => undefined);
    return run;
  };

  const db = () => {
    const d = getDb();
    if (!d) throw new HttpError(423, 'app bloqueado');
    return d;
  };
  const read = (): AiState => {
    const row = db().select().from(settings).where(eq(settings.key, SETTINGS_KEY)).get();
    return { ...EMPTY, ...(row ? (JSON.parse(row.valueJson) as Partial<AiState>) : {}) };
  };
  const write = (actor: string, patch: Partial<AiState>): AiState => {
    const next = { ...read(), ...patch };
    const valueJson = JSON.stringify(next);
    withActor(db(), actor, (tx) =>
      tx
        .insert(settings)
        .values({ key: SETTINGS_KEY, valueJson })
        .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt: new Date().toISOString() } })
        .run(),
    );
    return next;
  };
  const apiKey = () => db().select().from(secrets).where(eq(secrets.key, SECRET_KEY)).get()?.value ?? null;
  const setKey = (value: string | null) => {
    if (value === null) db().delete(secrets).where(eq(secrets.key, SECRET_KEY)).run();
    else
      db()
        .insert(secrets)
        .values({ key: SECRET_KEY, value })
        .onConflictDoUpdate({ target: secrets.key, set: { value, updatedAt: new Date().toISOString() } })
        .run();
  };

  const status = (): AiStatus => {
    const s = read();
    const groups = [...candidateGroups(db()).values()];
    return {
      enabled: s.enabled,
      threshold: s.threshold,
      hasKey: !!apiKey(),
      model: AI_MODEL,
      pending: s.pending,
      lastRun: s.lastRun,
      lastError: s.lastError,
      month: month(),
      monthCostUsd: round(s.costs[month()] ?? 0),
      candidates: groups.length,
      preview: groups.slice(0, 3).map((g) => payloadOf(g[0]!)),
    };
  };

  /** Manda um lote com os estabelecimentos sem categoria. */
  async function submit(key: string): Promise<void> {
    // A IA fica só para os indefinidos: antes, o histórico do mesmo nome resolve o que já tem precedente.
    applyHistory(db());
    const groups = [...candidateGroups(db()).values()].slice(0, MAX_GROUPS);
    const at = new Date().toISOString();
    if (!groups.length) {
      write(AI_ACTOR, {
        lastSubmitAt: at,
        lastError: null,
        lastRun: { at, sent: 0, applied: 0, asked: 0, discarded: 0 },
      });
      return;
    }
    const tree = categoryTree(db());
    const system = systemPrompt(tree);
    const format = { type: 'json_schema' as const, schema: outputSchema(tree) };
    const batch = await makeClient(key).create({
      requests: groups.map((g) => ({
        custom_id: g[0]!.id,
        params: {
          model: AI_MODEL,
          max_tokens: 2048,
          system,
          messages: [{ role: 'user' as const, content: JSON.stringify(payloadOf(g[0]!)) }],
          output_config: { effort: 'low' as const, format },
        },
      })),
    });
    write(AI_ACTOR, {
      pending: { batchId: batch.id, submittedAt: at, count: groups.length },
      lastSubmitAt: at,
      lastError: null,
    });
    log.info({ event: 'ai', step: 'submit', groups: groups.length }, 'lote de categorização enviado');
  }

  /** Busca o resultado do lote pendente, se já terminou, e aplica. */
  async function collect(key: string): Promise<void> {
    const s = read();
    if (!s.pending) return;
    const client = makeClient(key);
    const b = await client.retrieve(s.pending.batchId);
    if (b.processing_status !== 'ended') return;

    const tree = categoryTree(db());
    const answers = new Map<string, NonNullable<ReturnType<typeof resolveAnswer>>>();
    let discarded = 0;
    let inTok = 0;
    let outTok = 0;
    for await (const r of await client.results(s.pending.batchId)) {
      if (r.result.type !== 'succeeded') {
        discarded++;
        continue;
      }
      const msg = r.result.message;
      inTok += msg.usage.input_tokens;
      outTok += msg.usage.output_tokens;
      const text = msg.content.find((c) => c.type === 'text');
      const a = text && text.type === 'text' ? resolveAnswer(tree, text.text) : null;
      if (a) answers.set(r.custom_id, a);
      else discarded++;
    }
    const cost = (inTok * AI_BATCH_PRICE.inputPerMTok + outTok * AI_BATCH_PRICE.outputPerMTok) / 1e6;
    const { applied, asked } = apply(s.pending.batchId, s.threshold, answers);
    const m = month();
    write(AI_ACTOR, {
      pending: null,
      lastError: null,
      lastRun: { at: new Date().toISOString(), sent: s.pending.count, applied, asked, discarded },
      costs: { ...s.costs, [m]: round((s.costs[m] ?? 0) + cost) },
    });
    log.info({ event: 'ai', step: 'collect', applied, asked, discarded }, 'lote de categorização aplicado');
  }

  function apply(
    batchId: string,
    threshold: AiThreshold,
    answers: Map<string, NonNullable<ReturnType<typeof resolveAnswer>>>,
  ): { applied: number; asked: number } {
    if (!answers.size) return { applied: 0, asked: 0 };
    const d = db();
    const groups = candidateGroups(d);
    const reps = d
      .select({ id: t.id, merchantId: t.merchantId, descriptionRaw: t.descriptionRaw })
      .from(t)
      .where(inArray(t.id, [...answers.keys()]))
      .all();
    const limit = threshold === 'always' ? Infinity : Number(threshold);
    let applied = 0;
    let asked = 0;
    withActor(d, AI_ACTOR, (tx) => {
      for (const rep of reps) {
        const a = answers.get(rep.id)!;
        // O grupo de agora (pode ter ganhado lançamentos novos ou perdido os que você já categorizou).
        const group = groups.get(groupKey(rep));
        if (!group?.length) continue;
        const auto = a.confidence >= limit;
        const ids: string[] = [];
        for (const c of group) {
          const sid = ulid();
          ids.push(sid);
          tx.insert(cs)
            .values({
              id: sid,
              transactionId: c.id,
              source: 'ai',
              categoryId: a.categoryId,
              confidence: a.confidence,
              model: AI_MODEL,
              requestBatchId: batchId,
              status: auto ? 'auto_applied' : 'pending',
              decidedAt: auto ? new Date().toISOString() : null,
            })
            .run();
          if (auto) {
            applied += tx
              .update(t)
              .set({
                categoryId: a.categoryId,
                categoryStatus: 'suggested',
                categorySource: 'ai',
                categoryConfidence: a.confidence,
                version: sql`${t.version} + 1`,
                updatedAt: NOW,
              })
              .where(and(eq(t.id, c.id), isNull(t.categoryId)))
              .run().changes;
          }
        }
        if (auto) continue;
        asked++;
        const head = group[0]!;
        const detail: AiReviewDetail = {
          categoryId: a.categoryId,
          categoryName: a.name,
          confidence: a.confidence,
          suggestionIds: ids,
          count: group.length,
        };
        tx.insert(q)
          .values({
            id: ulid(),
            transactionId: head.id,
            reason: 'ai_category_suggestion',
            detailJson: JSON.stringify(detail),
          })
          .run();
        tx.update(t)
          .set({ reviewStatus: 'pending', version: sql`${t.version} + 1`, updatedAt: NOW })
          .where(and(eq(t.id, head.id), ne(t.reviewStatus, 'pending')))
          .run();
      }
    });
    return { applied, asked };
  }

  /** Busca o pendente; sem pendente, manda um novo (se `force` ou se já é hora). */
  async function cycle(force: boolean): Promise<void> {
    const s = read();
    const key = apiKey();
    if (!s.enabled || !key) return;
    try {
      if (s.pending) await collect(key);
      else {
        const due = !s.lastSubmitAt || Date.now() - Date.parse(s.lastSubmitAt) >= SUBMIT_EVERY_MS;
        if (force || (due && brHour() < 6)) await submit(key);
      }
    } catch (e) {
      const msg = friendlyError(e);
      log.warn(
        { event: 'ai', err: e instanceof Error ? e.constructor.name : 'unknown' },
        'falha na categorização por IA',
      );
      write(AI_ACTOR, { lastError: msg });
      if (force) throw new HttpError(502, msg);
    }
  }

  // -------------------------------------------------------------------------------------------------------
  // Rotas

  const opts = { preHandler: auth };
  app.get('/api/ai', opts, async () => status());
  app.patch('/api/ai', opts, async (req) => {
    const v = aiSettingsBody.parse(req.body);
    if (v.enabled && !apiKey()) throw new HttpError(422, 'cadastre a chave da API primeiro');
    write('user', v);
    return status();
  });
  app.put('/api/ai/key', opts, async (req) => {
    const { apiKey: k } = aiKeyBody.parse(req.body);
    setKey(k);
    write('user', { lastError: null });
    return status();
  });
  app.delete('/api/ai/key', opts, async () => {
    setKey(null);
    write('user', { enabled: false });
    return status();
  });
  /** "Rodar agora": manda o lote (ou, se já há um, busca o resultado). */
  app.post('/api/ai/run', opts, async () => {
    const s = read();
    if (!s.enabled || !apiKey()) throw new HttpError(422, 'ligue a categorização por IA primeiro');
    await serial(() => cycle(true));
    return status();
  });
  app.post<{ Params: { id: string } }>('/api/reviews/:id/ai-category', opts, async (req) =>
    decide(db(), req.params.id, req.body),
  );

  return {
    tick: () =>
      serial(async () => {
        if (getDb()) await cycle(false);
      }).catch(() => undefined),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Decisão na revisão

export function decide(db: Db, reviewId: string, body: unknown): { changed: number } {
  const v = aiDecisionBody.parse(body);
  const r = db.select().from(q).where(eq(q.id, reviewId)).get();
  if (!r || r.reason !== 'ai_category_suggestion') throw notFound('item de revisão');
  if (r.version !== v.version) throw conflict();
  if (r.status !== 'open') throw new HttpError(409, 'item já foi revisado');
  const detail = JSON.parse(r.detailJson ?? '{}') as AiReviewDetail;
  if (v.accept) {
    const cat = db
      .select({ d: categories.deletedAt })
      .from(categories)
      .where(eq(categories.id, detail.categoryId))
      .get();
    if (!cat || cat.d) throw new HttpError(422, 'a categoria sugerida foi excluída');
  }
  let changed = 0;
  withActor(db, 'user', (tx) => {
    const sugs = detail.suggestionIds?.length
      ? tx
          .select({ id: cs.id, transactionId: cs.transactionId })
          .from(cs)
          .where(and(inArray(cs.id, detail.suggestionIds), eq(cs.status, 'pending')))
          .all()
      : [];
    for (const sg of sugs) {
      tx.update(cs)
        .set({
          status: v.accept ? 'accepted' : 'rejected',
          decidedAt: new Date().toISOString(),
          version: sql`${cs.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(cs.id, sg.id))
        .run();
      if (!v.accept) continue;
      // Aceita = escolhida por você: entra no histórico do estabelecimento.
      changed += tx
        .update(t)
        .set({
          categoryId: detail.categoryId,
          categoryStatus: 'confirmed',
          categorySource: 'user',
          categoryConfidence: null,
          version: sql`${t.version} + 1`,
          updatedAt: NOW,
        })
        .where(and(eq(t.id, sg.transactionId), isNull(t.categoryId), isNull(t.deletedAt)))
        .run().changes;
    }
    const res = tx
      .update(q)
      .set({
        status: 'resolved',
        resolutionJson: JSON.stringify({ by: 'user', accepted: v.accept, changed }),
        version: sql`${q.version} + 1`,
        updatedAt: NOW,
      })
      .where(and(eq(q.id, reviewId), eq(q.version, v.version)))
      .run();
    if (res.changes !== 1) throw conflict();
    if (!r.transactionId) return;
    const stillOpen = tx
      .select({ id: q.id })
      .from(q)
      .where(and(eq(q.transactionId, r.transactionId), eq(q.status, 'open')))
      .get();
    if (!stillOpen)
      tx.update(t)
        .set({ reviewStatus: 'reviewed', version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(and(eq(t.id, r.transactionId), eq(t.reviewStatus, 'pending')))
        .run();
  });
  return { changed };
}
