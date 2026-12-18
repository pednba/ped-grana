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
  AI_PRICE,
  aiDecisionBody,
  aiKeyBody,
  aiSettingsBody,
  type AiHabits,
  type AiPayload,
  type AiReviewDetail,
  type AiRun,
  type AiStatus,
  type AiThreshold,
} from '@ped/shared';
import { and, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import {
  answerQuestion,
  habitGroups,
  profileText,
  questionsPrompt,
  questionsSchema,
  parseQuestions,
  readHabits,
  removeProfileEntry,
  addProfileNote,
  skipQuestion,
  writeHabits,
} from './ai-habits';
import { applyHistory } from './categorize';
import { conflict, HttpError, notFound } from './errors';
import { closeClassifiedPix } from './transfer-pairing';
import { placesByDay } from './timeline';

const { transactions: t, categories, categorySuggestions: cs, reviewQueue: q, settings, secrets } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const SETTINGS_KEY = 'ai';
const SECRET_KEY = 'ai.api_key';
export const AI_ACTOR = 'ai';
/** Estabelecimentos por lote. */
const MAX_GROUPS = 1000;
/** Intervalo mínimo entre dois lotes automáticos. */
/** Intervalo mínimo entre dois lotes: lançamento novo vai para a IA em minutos, sem um lote por captura. */
const SUBMIT_EVERY_MS = 30 * 60_000;
/** Tratamentos que não são gasto do dia a dia: ficam fora da categorização. */
// Terceiro: o gasto não é seu (cartão de outra pessoa), não pede categoria à IA.
const SKIP_TREATMENTS = new Set<Treatment>(['transfer', 'excluded', 'investment', 'income', 'third_party']);

/** O pedaço do SDK que usamos; injetável nos testes. */
export type AiBatches = Pick<Anthropic['messages']['batches'], 'create' | 'retrieve' | 'results'>;
export type AiClientFactory = (apiKey: string) => AiBatches;
export const defaultAiClient: AiClientFactory = (apiKey) => new Anthropic({ apiKey }).messages.batches;
/** Chamada direta (fora do lote), usada nas perguntas sobre hábitos. */
export type AiMessages = Pick<Anthropic['messages'], 'create'>;
export type AiAskFactory = (apiKey: string) => AiMessages;
export const defaultAiAsk: AiAskFactory = (apiKey) => new Anthropic({ apiKey }).messages;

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

/**
 * O Itaú cola o dia no nome do Pix ("VANZI DIS24 11", "PADARIA 03/11"). Sem tirar, cada dia vira um
 * estabelecimento diferente. Só tira quando o dia e o mês batem com a data do lançamento (até 4 dias antes,
 * para fim de semana e feriado), para não cortar um número que é parte do nome.
 */
export function withoutBankDate(description: string, date: string | null): string {
  const m = /(\d{2})[ /](\d{2})\s*$/.exec(description);
  if (!m || !date) return description;
  const at = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  for (let back = -1; back <= 4; back++) {
    const d = new Date(at.getTime() - back * 86_400_000).toISOString();
    if (d.slice(8, 10) === m[1] && d.slice(5, 7) === m[2]) return description.slice(0, m.index).trim();
  }
  return description;
}

interface Candidate {
  id: string;
  merchantId: string | null;
  descriptionRaw: string;
  amountCents: number;
  /** Dia da compra (ou do lançamento). */
  date: string;
}
const nameOf = (c: Pick<Candidate, 'descriptionRaw' | 'date'>) =>
  normalizeForAi(withoutBankDate(c.descriptionRaw, c.date));
const groupKey = (c: Pick<Candidate, 'merchantId' | 'descriptionRaw' | 'date'>) =>
  // Com a data no nome, o cadastro de estabelecimento é um por dia: vale o nome sem a data.
  c.merchantId && withoutBankDate(c.descriptionRaw, c.date) === c.descriptionRaw
    ? `m:${c.merchantId}`
    : `d:${nameOf(c)}`;

/** Uma sugestão recusada pode ser perguntada de novo (com o contexto novo) uma vez; depois, não. */
const MAX_REJECTIONS = 2;

/** Gastos sem categoria, agrupados por estabelecimento; o primeiro de cada grupo é o mais recente. */
function candidateGroups(db: Db): Map<string, Candidate[]> {
  const asked = new Set<string>();
  const rejections = new Map<string, number>();
  for (const r of db
    .select({ id: cs.transactionId, status: cs.status })
    .from(cs)
    .where(and(eq(cs.source, 'ai'), inArray(cs.status, ['pending', 'rejected'])))
    .all()) {
    if (r.status === 'pending') asked.add(r.id);
    else {
      const n = (rejections.get(r.id) ?? 0) + 1;
      rejections.set(r.id, n);
      if (n >= MAX_REJECTIONS) asked.add(r.id);
    }
  }
  const rows = db
    .select({
      id: t.id,
      kind: t.kind,
      treatment: t.treatment,
      merchantId: t.merchantId,
      descriptionRaw: t.descriptionRaw,
      amountCents: t.amountCents,
      date: sql<string>`coalesce(${t.purchaseDate}, ${t.competenceDate})`,
      role: schema.people.role,
    })
    .from(t)
    .leftJoin(schema.people, eq(schema.people.id, t.personId))
    .where(and(isNull(t.deletedAt), isNull(t.categoryId), eq(t.direction, 'debit')))
    .orderBy(desc(t.competenceDate), desc(t.id))
    .all();
  const groups = new Map<string, Candidate[]>();
  for (const r of rows) {
    const treatment = systemTreatment(r.kind) ?? (r.treatment as Treatment);
    if (SKIP_TREATMENTS.has(treatment) || r.role === 'third_party' || asked.has(r.id)) continue;
    if (!normalizeForAi(r.descriptionRaw)) continue;
    const k = groupKey(r);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  return groups;
}

/** Contexto do lote: o que você já decidiu, para a IA seguir o seu jeito. */
export interface AiContext {
  examples: Example[];
  /** Peso de cada palavra (raras valem mais). */
  idf: Map<string, number>;
  /** Categorias recusadas por lançamento (nome "Pai › Sub"). */
  rejected: Map<string, { ids: Set<string>; names: string[] }>;
  /** Lugares da Linha do tempo por dia (só com a opção ligada). */
  places?: Map<string, string[]>;
  /** Todos os dias em que cada gasto apareceu (inclusive os já categorizados). */
  days?: Map<string, Set<string>>;
}
interface Example {
  descricao: string;
  categoria: string;
  /** A IA tinha sugerido outra coisa e você corrigiu. */
  corrigido: boolean;
  words: Set<string>;
}
/** Quantos exemplos parecidos vão em cada pedido. */
const MAX_EXAMPLES = 12;
/** Palavras que não dizem nada do estabelecimento. */
const STOP = new Set(
  'PIX PAG PAGTO PAGAMENTO COMPRA COMPRAS CARTAO DEBITO CREDITO TRANSF TRANSFERENCIA ENVIADO ENVIADA RECEBIDO LTDA EIRELI COM BR SAO PAULO PARC PARCELA DE DA DO DOS DAS EM E'.split(
    ' ',
  ),
);
const wordsOf = (descricao: string) =>
  new Set(descricao.split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)));

/** "Pai › Sub" de cada categoria. */
function categoryNames(db: Db): Map<string, string> {
  const rows = db
    .select({ id: categories.id, parentId: categories.parentId, name: categories.name })
    .from(categories)
    .all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Map(
    rows.map((r) => {
      const p = r.parentId ? byId.get(r.parentId) : undefined;
      return [r.id, p ? `${p.name} › ${r.name}` : r.name];
    }),
  );
}

function daysByKey(db: Db): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of db
    .select({
      merchantId: t.merchantId,
      descriptionRaw: t.descriptionRaw,
      date: sql<string>`coalesce(${t.purchaseDate}, ${t.competenceDate})`,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), eq(t.direction, 'debit')))
    .all()) {
    const k = groupKey(r);
    const days = out.get(k) ?? new Set<string>();
    days.add(r.date.slice(0, 10));
    out.set(k, days);
  }
  return out;
}

/**
 * Cruza os dias do gasto com a Linha do tempo: em quantos deles a pessoa esteve em cada lugar. Um lugar que
 * se repete nos dias do gasto é o provável.
 */
function placesAcrossDays(group: Candidate[], ctx?: AiContext): AiPayload['lugares'] {
  if (!ctx?.places?.size) return undefined;
  const count = new Map<string, number>();
  let dias = 0;
  for (const day of ctx.days?.get(groupKey(group[0]!)) ?? []) {
    const here = ctx.places.get(day);
    if (!here?.length) continue;
    dias++;
    for (const p of here) count.set(p, (count.get(p) ?? 0) + 1);
  }
  if (!dias) return undefined;
  const onde = [...count]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([lugar, n]) => ({ lugar, dias: n }));
  return { diasComRegistro: dias, onde };
}

/**
 * Monta o contexto: os gastos que você categorizou (por você ou por regra sua), um por descrição, com a
 * categoria mais usada; os que você corrigiu depois da IA ganham destaque. E as categorias que você já
 * recusou em cada lançamento, para a IA não repetir.
 */
export function aiContext(db: Db): AiContext {
  const names = categoryNames(db);
  const aiSaid = new Map<string, string>();
  const rejected = new Map<string, { ids: Set<string>; names: string[] }>();
  for (const r of db
    .select({ tx: cs.transactionId, categoryId: cs.categoryId, status: cs.status })
    .from(cs)
    .where(and(eq(cs.source, 'ai'), inArray(cs.status, ['auto_applied', 'rejected'])))
    .all()) {
    if (!r.categoryId) continue;
    aiSaid.set(r.tx, r.categoryId);
    if (r.status !== 'rejected') continue;
    const e = rejected.get(r.tx) ?? { ids: new Set<string>(), names: [] };
    if (!e.ids.has(r.categoryId)) {
      e.ids.add(r.categoryId);
      const n = names.get(r.categoryId);
      if (n) e.names.push(n);
    }
    rejected.set(r.tx, e);
  }
  const rows = db
    .select({ id: t.id, descriptionRaw: t.descriptionRaw, categoryId: t.categoryId })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        eq(t.direction, 'debit'),
        inArray(t.categorySource, ['user', 'rule']),
        sql`${t.categoryId} IS NOT NULL`,
      ),
    )
    .orderBy(desc(t.competenceDate))
    .all();
  // Por descrição: a categoria mais usada; corrigido se alguma vez a IA disse outra coisa.
  const by = new Map<string, { counts: Map<string, number>; corrigido: boolean }>();
  for (const r of rows) {
    const d = normalizeForAi(r.descriptionRaw);
    const name = r.categoryId ? names.get(r.categoryId) : undefined;
    if (!d || !name) continue;
    const e = by.get(d) ?? { counts: new Map<string, number>(), corrigido: false };
    e.counts.set(name, (e.counts.get(name) ?? 0) + 1);
    const said = aiSaid.get(r.id);
    if (said && said !== r.categoryId) e.corrigido = true;
    by.set(d, e);
  }
  const examples: Example[] = [];
  const df = new Map<string, number>();
  for (const [descricao, e] of by) {
    const categoria = [...e.counts].sort((a, b) => b[1] - a[1])[0]![0];
    const words = wordsOf(descricao);
    for (const w of words) df.set(w, (df.get(w) ?? 0) + 1);
    examples.push({ descricao, categoria, corrigido: e.corrigido, words });
  }
  const idf = new Map([...df].map(([w, n]) => [w, Math.log(1 + examples.length / n)]));
  const places = placesByDay(db);
  return { examples, idf, rejected, places, days: places.size ? daysByKey(db) : new Map() };
}

/** Os exemplos mais parecidos com a descrição (palavras em comum, as raras pesando mais). */
export function similarExamples(ctx: AiContext, descricao: string, k = MAX_EXAMPLES) {
  const words = wordsOf(descricao);
  if (!words.size) return [];
  const scored: { e: Example; score: number }[] = [];
  for (const e of ctx.examples) {
    if (e.descricao === descricao) {
      scored.push({ e, score: Infinity });
      continue;
    }
    let score = 0;
    for (const w of words) if (e.words.has(w)) score += ctx.idf.get(w) ?? 0;
    // Prefixo comum (ex.: "DROGASIL" e "DROGASIL1234"): metade do peso.
    if (!score)
      for (const w of words)
        if (w.length >= 5)
          for (const x of e.words) if (x.startsWith(w) || w.startsWith(x)) score += (ctx.idf.get(x) ?? 0) / 2;
    if (score > 0) scored.push({ e, score: score * (e.corrigido ? 1.5 : 1) });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ e }) => ({
      descricao: e.descricao,
      categoria: e.categoria,
      ...(e.corrigido && { corrigido: true }),
    }));
}

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const weekdayOf = (date: string) => WEEKDAYS[new Date(`${date.slice(0, 10)}T12:00:00Z`).getUTCDay()]!;

/**
 * O pedido de um estabelecimento: a descrição e o valor de um dos gastos, e, quando o grupo tem mais de um,
 * quantas vezes, a faixa de valores e em que dias da semana (para hábitos como "feira às terças").
 */
const payloadOf = (group: Candidate[], ctx?: AiContext): AiPayload => {
  const c = group[0]!;
  const descricao = nameOf(c);
  const exemplos = ctx ? similarExamples(ctx, descricao) : [];
  const recusadas = ctx?.rejected.get(c.id)?.names ?? [];
  const days = new Map<string, number>();
  for (const x of group) if (x.date) days.set(weekdayOf(x.date), (days.get(weekdayOf(x.date)) ?? 0) + 1);
  const dias = Object.fromEntries([...days].sort((a, b) => b[1] - a[1]));
  const amounts = group.map((x) => x.amountCents);
  const lugares = placesAcrossDays(group, ctx);
  return {
    descricao,
    valor: -c.amountCents / 100,
    ...(group.length > 1 && {
      vezes: group.length,
      faixa: [-Math.max(...amounts) / 100, -Math.min(...amounts) / 100] as [number, number],
    }),
    ...(days.size && { dias }),
    ...(exemplos.length && { exemplos }),
    ...(recusadas.length && { recusadas }),
    ...(lugares && { lugares }),
  };
};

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

const categoryList = (tree: CatTree) =>
  tree.parents
    .map((p) => `- ${p.name}${p.subs.length ? `: ${p.subs.map((s) => s.name).join(', ')}` : ''}`)
    .join('\n');

function systemPrompt(tree: CatTree, profile = ''): string {
  const list = categoryList(tree);
  return [
    'Você categoriza gastos pessoais de uma pessoa no Brasil, lançados em cartão de crédito ou conta corrente.',
    'Cada pedido traz a descrição como aparece na fatura ou no extrato (sem acentos, com números longos trocados por #) e o valor em reais (negativo é gasto).',
    'Escolha a categoria e a subcategoria mais prováveis da lista abaixo. Use o nome exatamente como está na lista. Se nenhuma subcategoria servir, deixe a subcategoria vazia.',
    'Em "confidence", dê um número de 0 a 1: perto de 1 só quando o estabelecimento é inequívoco; nomes genéricos, siglas ou transferências para pessoas pedem confiança baixa.',
    'O pedido pode trazer "exemplos": gastos parecidos que a própria pessoa já categorizou. Eles mostram o jeito dela de organizar e valem mais que o seu palpite: mesmo estabelecimento (ou claramente a mesma rede) → mesma categoria, com confiança alta; estabelecimento do mesmo tipo → siga a escolha dela. "corrigido" marca um exemplo em que uma sugestão anterior estava errada e ela corrigiu: dê atenção especial. Exemplo só parecido no nome, de outro tipo de negócio, não conta.',
    'O pedido pode trazer "lugares", da Linha do tempo do Google: olhando todos os dias em que este mesmo gasto apareceu, "diasComRegistro" é em quantos há registro e "onde" diz em quantos deles a pessoa esteve parada em cada lugar (tipo do lugar entre parênteses). Não há o horário do gasto, então o que vale é a repetição: um lugar presente em quase todos os dias, e compatível com a descrição e o valor, é o provável. Um único dia, ou um lugar que aparece uma vez entre vários, diz pouco.',
    'O pedido pode trazer "recusadas": categorias que a pessoa já recusou para este gasto. Nunca responda uma delas.',
    'Quando o mesmo estabelecimento aparece mais de uma vez, o pedido traz "vezes", "faixa" (do maior ao menor gasto) e "dias" (em que dias da semana, com quantas vezes). Use isso junto com o que a pessoa contou sobre ela: hábitos como "gastos pequenos às terças são da feira" valem quando o dia e o valor batem.',
    '',
    'Categorias (categoria: subcategorias):',
    list,
    ...(profile ? ['', profile] : []),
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
  const c = resolveCategory(tree, parsed.category, parsed.subcategory);
  return c && { ...c, confidence: parsed.confidence };
}

/** Categoria e subcategoria pelo nome (sem diferença de acento ou maiúscula); fora da lista, null. */
function resolveCategory(tree: CatTree, category: string, subcategory: string) {
  const same = (a: string, b: string) => foldText(a) === foldText(b);
  const parent = tree.parents.find((p) => same(p.name, category));
  if (!parent) return null;
  const sub = subcategory ? parent.subs.find((s) => same(s.name, subcategory)) : undefined;
  return sub
    ? { categoryId: sub.id, name: `${parent.name} › ${sub.name}` }
    : { categoryId: parent.id, name: parent.name };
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

// ---------------------------------------------------------------------------------------------------------
// Serviço

export interface AiService {
  /** Chamado a cada 10 min: busca o lote pendente ou, havendo lançamento sem categoria, manda um novo. */
  tick(): Promise<void>;
}

export function registerAi(
  app: FastifyInstance,
  getDb: () => Db | null,
  auth: preHandlerHookHandler,
  makeClient: AiClientFactory = defaultAiClient,
  makeAsk: AiAskFactory = defaultAiAsk,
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
      openSuggestions:
        db()
          .select({ n: sql<number>`count(*)` })
          .from(q)
          .where(and(eq(q.reason, 'ai_category_suggestion'), eq(q.status, 'open')))
          .get()?.n ?? 0,
      preview: (() => {
        const ctx = groups.length ? aiContext(db()) : undefined;
        return groups.slice(0, 3).map((g) => payloadOf(g, ctx));
      })(),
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
    const ctx = aiContext(db());
    // A parte fixa (instruções e categorias) fica em cache entre os pedidos do lote.
    const system = [
      {
        type: 'text' as const,
        text: systemPrompt(tree, profileText(db())),
        cache_control: { type: 'ephemeral' as const },
      },
    ];
    const format = { type: 'json_schema' as const, schema: outputSchema(tree) };
    const batch = await makeClient(key).create({
      requests: groups.map((g) => ({
        custom_id: g[0]!.id,
        params: {
          model: AI_MODEL,
          max_tokens: 2048,
          system,
          messages: [{ role: 'user' as const, content: JSON.stringify(payloadOf(g, ctx)) }],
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

  const rejectedFor = (txId: string) =>
    new Set(
      db()
        .select({ id: cs.categoryId })
        .from(cs)
        .where(and(eq(cs.transactionId, txId), eq(cs.source, 'ai'), eq(cs.status, 'rejected')))
        .all()
        .map((r) => r.id),
    );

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
    const repeats: { txId: string; categoryId: string; confidence: number }[] = [];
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
      // Repetiu uma categoria que você já recusou neste gasto: descarta e conta como mais uma recusa
      // (depois de duas, o gasto não volta a ser perguntado).
      if (a && rejectedFor(r.custom_id).has(a.categoryId)) {
        repeats.push({ txId: r.custom_id, categoryId: a.categoryId, confidence: a.confidence });
        discarded++;
      } else if (a) answers.set(r.custom_id, a);
      else discarded++;
    }
    const cost = (inTok * AI_BATCH_PRICE.inputPerMTok + outTok * AI_BATCH_PRICE.outputPerMTok) / 1e6;
    if (repeats.length)
      withActor(db(), AI_ACTOR, (tx) => {
        for (const x of repeats)
          tx.insert(cs)
            .values({
              id: ulid(),
              transactionId: x.txId,
              source: 'ai',
              categoryId: x.categoryId,
              confidence: x.confidence,
              model: AI_MODEL,
              requestBatchId: s.pending!.batchId,
              status: 'rejected',
              decidedAt: new Date().toISOString(),
            })
            .run();
      });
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
      .select({
        id: t.id,
        merchantId: t.merchantId,
        descriptionRaw: t.descriptionRaw,
        date: sql<string>`coalesce(${t.purchaseDate}, ${t.competenceDate})`,
      })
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
        if (force) await submit(key);
        else if (due) {
          // Sem candidato não há o que mandar nem o que gravar (não apaga o "último lote" da tela).
          applyHistory(db());
          if (candidateGroups(db()).size) await submit(key);
        }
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
  // Perguntas sobre hábitos (chamada direta, preço normal; leva em geral menos de 1 minuto)

  /** Geração que passou disso é considerada perdida (ex.: o servidor reiniciou no meio). */
  const STALE_MS = 10 * 60_000;
  const generating = (h: AiHabits) =>
    !!h.generatingSince && Date.now() - Date.parse(h.generatingSince) < STALE_MS;
  /** Mostra só as perguntas que ainda valem: some a que você resolveu por outro caminho depois (aceitou a
   * sugestão, categorizou, marcou como terceiro). */
  const habits = (): AiHabits => {
    const h = readHabits(db());
    let questions = h.questions;
    if (questions.length) {
      const open = new Set(habitGroups(db(), normalizeForAi, Infinity).map((g) => g.descricao));
      questions = questions.filter((q) => q.descricoes.some((d) => open.has(d)));
    }
    return { ...h, questions, generatingSince: generating(h) ? h.generatingSince : null };
  };

  async function generateHabits(key: string): Promise<void> {
    const groups = habitGroups(db(), normalizeForAi);
    if (!groups.length) {
      writeHabits(db(), AI_ACTOR, {
        questions: [],
        generatingSince: null,
        lastError: null,
        nothingToAsk: true,
      });
      return;
    }
    const tree = categoryTree(db());
    const msg = await makeAsk(key).create({
      model: AI_MODEL,
      max_tokens: 16000,
      system: questionsPrompt(categoryList(tree), readHabits(db()).profile),
      messages: [{ role: 'user', content: JSON.stringify(groups.map(({ raws: _raws, ...g }) => g)) }],
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: questionsSchema(tree.parents.map((p) => p.name)) },
      },
    });
    const text = msg.content.find((c) => c.type === 'text');
    const questions =
      text && text.type === 'text'
        ? parseQuestions(text.text, groups, (c, sub) => resolveCategory(tree, c, sub))
        : [];
    const cost =
      (msg.usage.input_tokens * AI_PRICE.inputPerMTok + msg.usage.output_tokens * AI_PRICE.outputPerMTok) /
      1e6;
    const s = read();
    const m = month();
    write(AI_ACTOR, { costs: { ...s.costs, [m]: round((s.costs[m] ?? 0) + cost) } });
    writeHabits(db(), AI_ACTOR, {
      questions,
      generatingSince: null,
      nothingToAsk: false,
      lastError: questions.length ? null : 'A IA não trouxe perguntas desta vez. Tente de novo.',
    });
    log.info({ event: 'ai', step: 'habits', questions: questions.length }, 'perguntas sobre hábitos geradas');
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
  /** Refazer as sugestões pendentes: descarta as que esperam na Revisão e manda tudo de novo num lote. */
  app.post('/api/ai/redo', opts, async () => {
    const s = read();
    if (!s.enabled || !apiKey()) throw new HttpError(422, 'ligue a categorização por IA primeiro');
    if (s.pending) throw new HttpError(409, 'espere o lote em andamento terminar');
    redoPendingAi(db());
    await serial(() => cycle(true));
    return status();
  });
  app.get('/api/ai/habits', opts, async () => habits());
  app.post('/api/ai/habits/generate', opts, async () => {
    const key = apiKey();
    if (!key) throw new HttpError(422, 'cadastre a chave da API primeiro');
    if (generating(readHabits(db()))) return habits();
    writeHabits(db(), 'user', {
      generatingSince: new Date().toISOString(),
      lastError: null,
      nothingToAsk: false,
    });
    void serial(() => generateHabits(key)).catch((e: unknown) => {
      log.warn(
        { event: 'ai', step: 'habits', err: e instanceof Error ? e.constructor.name : 'unknown' },
        'falha ao gerar perguntas sobre hábitos',
      );
      // Com o app bloqueado no meio, não há onde gravar o erro: a geração expira sozinha.
      if (getDb()) writeHabits(db(), AI_ACTOR, { generatingSince: null, lastError: friendlyError(e) });
    });
    return habits();
  });
  app.post<{ Params: { id: string } }>('/api/ai/habits/:id/answer', opts, async (req) => {
    const r = answerQuestion(db(), req.params.id, req.body);
    return { ...r, habits: habits() };
  });
  app.post<{ Params: { id: string } }>('/api/ai/habits/:id/skip', opts, async (req) => {
    skipQuestion(db(), req.params.id);
    return habits();
  });
  app.post('/api/ai/habits/profile', opts, async (req) => {
    addProfileNote(db(), req.body);
    return habits();
  });
  app.delete<{ Params: { id: string } }>('/api/ai/habits/profile/:id', opts, async (req) => {
    removeProfileEntry(db(), req.params.id);
    return habits();
  });
  app.post('/api/reviews/ai-category/accept-all', opts, async (req) => acceptAll(db(), req.body));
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

const acceptAllBody = z.object({ ids: z.array(z.string()).min(1).max(500) });

/**
 * "Aceitar todas": aceita as sugestões da lista, uma a uma como o botão de cada item (só preenche quem ainda
 * está sem categoria; nunca troca uma escolhida). Pula as de lançamento de terceiro e as que não valem mais
 * (categoria excluída, item já revisado).
 */
export function acceptAll(db: Db, body: unknown): { accepted: number; changed: number; skipped: number } {
  const { ids } = acceptAllBody.parse(body);
  const items = db
    .select({ id: q.id, version: q.version, txId: q.transactionId })
    .from(q)
    .where(and(inArray(q.id, ids), eq(q.reason, 'ai_category_suggestion'), eq(q.status, 'open')))
    .all();
  let accepted = 0;
  let changed = 0;
  for (const it of items) {
    const row =
      it.txId &&
      db
        .select({ tr: t.treatment, role: schema.people.role })
        .from(t)
        .leftJoin(schema.people, eq(schema.people.id, t.personId))
        .where(eq(t.id, it.txId))
        .get();
    const third = !!row && (row.tr === 'third_party' || row.role === 'third_party');
    if (third) continue;
    try {
      changed += decide(db, it.id, { version: it.version, accept: true }).changed;
      accepted++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  return { accepted, changed, skipped: ids.length - accepted };
}

/**
 * Sugestões de IA de lançamento de terceiro não pedem trabalho seu: as abertas são dispensadas pelo sistema
 * (rastreável na auditoria; a sugestão fica `rejected` e nada muda no lançamento). Roda ao listar a revisão,
 * então vale também para o lançamento que virou de terceiro depois da sugestão.
 */
export function dismissThirdPartyAi(db: Db): number {
  return dismissAiWhere(
    db,
    // Terceiro pelo tratamento ou pela pessoa (o adicional de quem é cadastrado como Terceiro).
    or(eq(t.treatment, 'third_party'), eq(schema.people.role, 'third_party'))!,
    'third_party',
  );
}

/**
 * Sugestão de categoria da IA para um lançamento que já tem categoria dada por regra ou por você: perdeu o
 * sentido. A sugestão é recusada e o item sai da revisão (auditado, ator `system`), sem mexer na categoria.
 */
/**
 * Descarta todas as sugestões da IA que esperam na Revisão, sem contar como recusa, para o próximo lote
 * refazê-las com as categorias de agora (depois de reorganizar categorias, por exemplo).
 */
export function redoPendingAi(db: Db): number {
  return dismissAiWhere(db, sql`1 = 1`, 'redo', 'superseded');
}
export function dismissClassifiedAi(db: Db): number {
  return dismissAiWhere(db, inArray(t.categorySource, ['rule', 'user']), 'classified');
}

/** Sugestão de categoria para o que virou transferência (pagamento de fatura, entre contas): não se aplica. */
export function dismissTransferAi(db: Db): number {
  return dismissAiWhere(db, eq(t.treatment, 'transfer'), 'transfer');
}

/**
 * Depois de uma gravação sua: descarta já as sugestões que perderam o sentido. Se ficasse para a próxima
 * listagem da Revisão, a versão do lançamento mudaria por baixo da folha aberta (conflito ao gravar de novo).
 */
export function settleAi(db: Db): void {
  dismissThirdPartyAi(db);
  dismissClassifiedAi(db);
  dismissTransferAi(db);
  closeClassifiedPix(db);
}

function dismissAiWhere(
  db: Db,
  cond: SQL,
  reason: string,
  suggestionStatus: 'rejected' | 'superseded' = 'rejected',
): number {
  const items = db
    .select({ id: q.id, txId: q.transactionId, detail: q.detailJson })
    .from(q)
    .innerJoin(t, eq(t.id, q.transactionId))
    .leftJoin(schema.people, eq(schema.people.id, t.personId))
    .where(and(eq(q.reason, 'ai_category_suggestion'), eq(q.status, 'open'), cond))
    .all();
  if (!items.length) return 0;
  withActor(db, 'system', (tx) => {
    for (const it of items) {
      const detail = JSON.parse(it.detail ?? '{}') as AiReviewDetail;
      if (detail.suggestionIds?.length)
        tx.update(cs)
          .set({
            status: suggestionStatus,
            decidedAt: new Date().toISOString(),
            version: sql`${cs.version} + 1`,
            updatedAt: NOW,
          })
          .where(and(inArray(cs.id, detail.suggestionIds), eq(cs.status, 'pending')))
          .run();
      tx.update(q)
        .set({
          status: 'dismissed',
          resolutionJson: JSON.stringify({ by: 'system', reason }),
          version: sql`${q.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(q.id, it.id))
        .run();
      const stillOpen = tx
        .select({ id: q.id })
        .from(q)
        .where(and(eq(q.transactionId, it.txId!), eq(q.status, 'open')))
        .get();
      if (!stillOpen)
        tx.update(t)
          .set({ reviewStatus: 'reviewed', version: sql`${t.version} + 1`, updatedAt: NOW })
          .where(and(eq(t.id, it.txId!), eq(t.reviewStatus, 'pending')))
          .run();
    }
  });
  return items.length;
}
