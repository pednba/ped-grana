/**
 * Conector Lead3T: envia para o Lead3T só os créditos que a pessoa escolheu, a cada importação.
 *
 * - **Conexão**: um código gerado no Lead3T (15 min, uso único) é trocado por uma chave que só envia. A chave
 *   fica em `secrets` (fora da auditoria e da exportação); a escolha fica em `settings`, que é auditada.
 * - **O que vai**: dia, valor, pagador e descrição de créditos das contas escolhidas, a partir do dia escolhido.
 *   Só o que veio do extrato do banco (importação): lançamento manual ou só avisado por notificação não vai.
 * - **O que nunca vai**: crédito em nome do titular ou marcado como transferência entre contas próprias. Não há
 *   como desligar esta regra, nem pela liberação.
 * - **O que espera**: crédito sem pagador no extrato, ou com um nome cortado que pode ser o do titular. A pessoa
 *   libera um a um.
 * - **Quando**: depois de importações e edições, com o cofre aberto. O que falha fica para a próxima tentativa
 *   (a cada 10 minutos, na próxima importação ou na próxima abertura). A fila é a diferença entre o que deveria
 *   estar lá e o que já foi entregue (`lead3t_items`), então nada se perde nem vai em dobro.
 * - Mudar as contas ou a data não retira o que já foi; excluir, desfazer a importação ou marcar como
 *   transferência própria retira.
 */
import { ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  LEAD3T_DEFAULT_URL,
  lead3tChoiceBody,
  lead3tConnectBody,
  lead3tReleaseBody,
  type Lead3tChoice,
  type Lead3tCredit,
  type Lead3tHold,
  type Lead3tPreview,
  type Lead3tStatus,
} from '@ped/shared';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { logDataEvent } from './backup';
import { HttpError, notFound } from './errors';
import { bankAmountSql } from './splits';
import { holderNames, isSelfCounterparty, isTruncatedSelf, nameKey } from './transfer-pairing';

const { transactions: t, accounts, transferLinks: l, lead3tItems: items, lead3tLog: log } = schema;
const K_KEY = 'lead3t_key';
const SETTING = 'lead3t';
const APP_ID = 'ped-grana';
const TIMEOUT_MS = 20_000;
/** Limite do Lead3T por envio. */
const BATCH = 500;
const RETRY_MS = 600_000;
const ACTOR = 'system';

/** Créditos que alguém mandou. Rendimento, resgate, estorno, cashback e salário não entram. */
const PAYMENT_KINDS = new Set(['pix_in', 'transfer_in', 'other']);
/** Rendimento que o extrato traz sem classificação própria ("REND PAGO APLIC AUT MAIS"). */
const YIELD = /^\s*(rend\b|rendimentos?\b|juros\b)/i;

interface Lead3tSettings {
  destinationName: string | null;
  /** Endereço da última conexão: outro destino recomeça o controle do que já foi. */
  destinationUrl: string | null;
  connectedAt: string | null;
  choice: Lead3tChoice | null;
  /** Ainda não houve envio nesta conexão. */
  first: boolean;
  queuedSince: string | null;
  lastError: string | null;
}
const EMPTY: Lead3tSettings = {
  destinationName: null,
  destinationUrl: null,
  connectedAt: null,
  choice: null,
  first: true,
  queuedSince: null,
  lastError: null,
};

interface Payload {
  id: string;
  dia: string;
  valor: number;
  /** Vazio quando o extrato não diz e a pessoa liberou: o Lead3T pergunta, nunca dá baixa sozinho. */
  pagador: string;
  descricao: string;
}

class Lead3tError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const connectReply = z.object({
  chave: z.string().regex(/^[\w-]{20,200}$/),
  destino: z.object({ nome: z.string().min(1).max(80) }),
  aceita: z.array(z.string()),
});

/** Documento, agência, conta e chaves não saem daqui: a descrição vai sem sequências longas de números. */
export function cleanDescription(text: string): string {
  return text
    .replace(/\b(ag[eê]ncia|ag|conta|c\/c|cc)\b\.?:?\s*[\d.-]+/gi, ' ')
    .replace(/[•*\d]{2,}[\d•*./-]*[•*\d]{2,}/g, (m) =>
      /[•*]/.test(m) || m.replace(/\D/g, '').length > 8 ? ' ' : m,
    )
    .replace(/\d{5,}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(\s-)+\s*$/, '')
    .trim()
    .slice(0, 200);
}

/** O crédito é do próprio titular? `null` = é de outra pessoa, com nome. */
export function holdOf(
  c: { counterparty: string | null; treatment: string; ownLink: 'suggested' | 'confirmed' | null },
  names: readonly string[],
): Lead3tHold | null {
  if (c.treatment === 'transfer' || c.ownLink === 'confirmed') return 'self';
  const key = c.counterparty ? nameKey(c.counterparty) : '';
  if (key && (isSelfCounterparty(c.counterparty, names) || names.some((n) => `${key} `.startsWith(`${n} `))))
    return 'self';
  if (!key) return 'unknown';
  if (isTruncatedSelf(c.counterparty, names) || names.some((n) => n.split(' ')[0] === key))
    return 'maybe_self';
  return null;
}

interface Fact extends Lead3tCredit {
  accountId: string;
  payload: Payload;
  /** O que o Lead3T tem hoje deste crédito. */
  delivered: string | null;
  resend: boolean;
}

/** Créditos vindos do extrato, das contas pedidas ou já enviados. Fora daqui, o crédito não vale mais. */
function readFacts(db: Db, scope: Lead3tChoice | null): { facts: Fact[]; others: number } {
  const names = holderNames(db);
  const date = sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`;
  const inScope = scope
    ? and(inArray(t.accountId, scope.accountIds), sql`${date} >= ${scope.since}`)
    : undefined;
  const rows = db
    .select({
      id: t.id,
      date,
      amountCents: sql<number>`${bankAmountSql}`,
      kind: t.kind,
      treatment: t.treatment,
      counterparty: t.counterparty,
      description: t.descriptionRaw,
      accountId: accounts.id,
      account: accounts.name,
      releasedAt: items.releasedAt,
      delivered: items.payloadJson,
      resend: items.resend,
      confirmed: sql<number>`exists (select 1 from ${l} where ${l.inTransactionId} = ${t.id} and ${l.status} = 'confirmed')`,
    })
    .from(t)
    .innerJoin(accounts, eq(accounts.id, t.accountId))
    .leftJoin(items, eq(items.transactionId, t.id))
    .where(
      and(
        eq(t.direction, 'credit'),
        eq(t.currency, 'BRL'),
        sql`${t.deletedAt} is null`,
        sql`${t.splitParentId} is null`,
        sql`${bankAmountSql} > 0`,
        // Confirmado pelo banco: alguma origem do lançamento veio de um arquivo importado e não desfeito.
        sql`exists (select 1 from transaction_sources s join raw_records r on r.id = s.raw_record_id
          join import_batches b on b.id = r.import_batch_id
          where s.transaction_id = ${t.id} and b.status = 'committed'
            and b.source in ('pdf', 'xlsx', 'ofx', 'csv', 'automation'))`,
        inScope ? or(inScope, isNotNull(items.payloadJson)) : isNotNull(items.payloadJson),
      ),
    )
    .orderBy(desc(date), desc(t.id))
    .all();
  const facts: Fact[] = [];
  let others = 0;
  for (const r of rows) {
    const payment = PAYMENT_KINDS.has(r.kind) && !(r.kind === 'other' && YIELD.test(r.description));
    if (!payment && r.treatment !== 'transfer') {
      others++;
      continue;
    }
    const hold = holdOf({ ...r, ownLink: r.confirmed ? 'confirmed' : null }, names);
    const payer = r.counterparty?.trim() || null;
    facts.push({
      id: r.id,
      date: r.date,
      amountCents: r.amountCents,
      payer,
      description: r.description,
      account: r.account,
      accountId: r.accountId,
      hold,
      released: !!r.releasedAt,
      sent: r.delivered !== null,
      delivered: r.delivered,
      resend: !!r.resend,
      payload: {
        id: r.id,
        dia: r.date,
        valor: r.amountCents,
        pagador: (payer ? cleanDescription(payer) : '').slice(0, 120),
        descricao: cleanDescription(r.description),
      },
    });
  }
  return { facts, others };
}

const goes = (f: Fact) => f.hold === null || (f.hold !== 'self' && f.released);
const within = (f: Fact, c: Lead3tChoice) => c.accountIds.includes(f.accountId) && f.date >= c.since;

interface Plan {
  send: { payload: Payload; isNew: boolean }[];
  remove: string[];
  waiting: number;
}

/** O que falta entregar: novos, mudados e os que deixaram de valer. */
export function planSync(db: Db, choice: Lead3tChoice): Plan {
  const { facts } = readFacts(db, choice);
  const valid = new Map(facts.map((f) => [f.id, f]));
  const plan: Plan = { send: [], remove: [], waiting: 0 };
  for (const f of facts) {
    if (!goes(f)) {
      // Já enviado e hoje sem pagador: continua lá. Só o que virou "em nome do titular" é retirado (abaixo).
      if (f.hold !== 'self' && !f.sent && within(f, choice)) plan.waiting++;
      continue;
    }
    if (!f.sent && !within(f, choice)) continue;
    if (f.delivered !== JSON.stringify(f.payload) || f.resend)
      plan.send.push({ payload: f.payload, isNew: !f.sent });
  }
  // Do mais antigo para o mais novo: as faturas são quitadas na ordem em que o dinheiro entrou.
  plan.send.reverse();
  for (const { id } of db
    .select({ id: items.transactionId })
    .from(items)
    .where(isNotNull(items.payloadJson))
    .all()) {
    const f = valid.get(id);
    if (!f || f.hold === 'self') plan.remove.push(id);
  }
  return plan;
}

export interface Lead3tSync {
  /** Confere e envia o que falta, em segundo plano. Não faz nada sem conexão ou com o cofre trancado. */
  kick(): void;
  stop(): void;
}

export function registerLead3t(
  app: FastifyInstance,
  getDb: () => Db | null,
  requireAuth: preHandlerHookHandler,
  dataDir: string,
  baseUrl: string = LEAD3T_DEFAULT_URL,
): Lead3tSync {
  const base = new URL(baseUrl).origin;
  let queue: Promise<unknown> = Promise.resolve();
  let queued = false;

  const db = () => {
    const d = getDb();
    if (!d) throw new HttpError(423, 'app bloqueado');
    return d;
  };
  const read = (d: Db): Lead3tSettings => {
    const row = d.select().from(schema.settings).where(eq(schema.settings.key, SETTING)).get();
    return { ...EMPTY, ...(row ? (JSON.parse(row.valueJson) as Partial<Lead3tSettings>) : {}) };
  };
  const write = (d: Db, actor: string, patch: Partial<Lead3tSettings>) => {
    const before = read(d);
    const valueJson = JSON.stringify({ ...before, ...patch });
    if (valueJson === JSON.stringify(before)) return;
    withActor(d, actor, (tx) =>
      tx
        .insert(schema.settings)
        .values({ key: SETTING, valueJson })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { valueJson, updatedAt: new Date().toISOString() },
        })
        .run(),
    );
  };
  const readKey = (d: Db) =>
    d.select().from(schema.secrets).where(eq(schema.secrets.key, K_KEY)).get()?.value ?? null;
  const dropKey = (d: Db) => d.delete(schema.secrets).where(eq(schema.secrets.key, K_KEY)).run();

  async function call(method: string, path: string, key: string | null, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${base}/api/conector/v1/${path}`, {
        method,
        // Nunca seguir um redirecionamento com a chave e os lançamentos.
        redirect: 'error',
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Lead3tError(0, 'sem resposta do Lead3T; o envio fica na fila');
    }
    const reply: unknown = await res.json().catch(() => null);
    if (res.ok) return reply;
    if (res.status === 401)
      throw new Lead3tError(401, 'o acesso foi revogado no Lead3T; conecte de novo com um código');
    if (res.status === 429)
      throw new Lead3tError(429, 'o Lead3T pediu para esperar; tente de novo em 15 minutos');
    throw new Lead3tError(res.status, `o Lead3T recusou o envio (${res.status})`);
  }

  async function deliver(d: Db): Promise<void> {
    const key = readKey(d);
    const { choice, first, queuedSince } = read(d);
    if (!key || !choice) return;
    const plan = planSync(d, choice);
    const total = { created: 0, updated: 0, removed: 0 };
    const work = [
      ...plan.remove.map((id) => ({ remove: id, send: null })),
      ...plan.send.map((send) => ({ remove: null, send })),
    ];
    try {
      for (let i = 0; i < work.length; i += BATCH) {
        const part = work.slice(i, i + BATCH);
        const creditos = part.flatMap((w) => (w.send ? [w.send] : []));
        const removidos = part.flatMap((w) => (w.remove ? [w.remove] : []));
        await call('POST', 'lancamentos', key, { creditos: creditos.map((c) => c.payload), removidos });
        // O banco pode ter sido trocado (backup restaurado, tudo apagado) durante a espera.
        if (getDb() !== d) return;
        const sentAt = new Date().toISOString();
        withActor(d, ACTOR, (tx) => {
          for (const { payload } of creditos) {
            const v = { payloadJson: JSON.stringify(payload), resend: false, sentAt };
            tx.insert(items)
              .values({ transactionId: payload.id, ...v })
              .onConflictDoUpdate({ target: items.transactionId, set: v })
              .run();
          }
          for (const id of removidos)
            tx.update(items)
              .set({ payloadJson: null, resend: false, sentAt })
              .where(eq(items.transactionId, id))
              .run();
        });
        total.created += creditos.filter((c) => c.isNew).length;
        total.updated += creditos.filter((c) => !c.isNew).length;
        total.removed += removidos.length;
      }
      if (work.length) {
        withActor(d, ACTOR, (tx) =>
          tx
            .insert(log)
            .values({ id: ulid(), ...total, first, queuedSince })
            .run(),
        );
        logDataEvent(dataDir, 'lead3t_sync', total);
      }
      write(d, ACTOR, { queuedSince: null, lastError: null, ...(work.length ? { first: false } : {}) });
    } catch (e) {
      if (!(e instanceof Lead3tError)) throw e;
      if (getDb() !== d) return;
      if (e.status === 401) dropKey(d);
      write(d, ACTOR, { lastError: e.message, queuedSince: queuedSince ?? new Date().toISOString() });
      app.log.warn({ event: 'lead3t_sync', status: e.status }, 'falha ao enviar ao Lead3T');
    }
  }

  /** Um passo de cada vez: envio, conexão e desconexão nunca se cruzam. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };
  const sync = () =>
    serial(async () => {
      const d = getDb();
      if (d) await deliver(d);
    });
  const kick = () => {
    if (queued || !getDb()) return;
    queued = true;
    void serial(async () => {
      queued = false;
      const d = getDb();
      if (d) await deliver(d);
    }).catch((e: unknown) =>
      app.log.error({ event: 'lead3t_sync', err: (e as Error).message }, 'falha no conector Lead3T'),
    );
  };
  const timer = setInterval(kick, RETRY_MS);
  timer.unref();

  const status = (): Lead3tStatus => {
    const d = db();
    const s = read(d);
    const connected = !!readKey(d);
    const plan = connected && s.choice ? planSync(d, s.choice) : null;
    return {
      connected,
      destination: { name: s.destinationName ?? 'Console Lead3T', host: new URL(base).host },
      choice: s.choice,
      waiting: plan?.waiting ?? 0,
      pending: plan ? plan.send.length + plan.remove.length : 0,
      queuedSince: s.queuedSince,
      lastError: s.lastError,
      log: d.select().from(log).orderBy(desc(log.at), desc(log.id)).limit(20).all(),
    };
  };

  const auth = { preHandler: requireAuth };
  app.get('/api/lead3t', auth, async () => status());

  app.post('/api/lead3t/connect', auth, async (req) => {
    const { code } = lead3tConnectBody.parse(req.body);
    await serial(async () => {
      const d = db();
      if (readKey(d)) throw new HttpError(409, 'o conector já está ligado; desconecte primeiro');
      let reply: z.infer<typeof connectReply>;
      try {
        reply = connectReply.parse(await call('POST', 'conexao', null, { codigo: code, app: APP_ID }));
      } catch (e) {
        if (e instanceof Lead3tError && e.status === 400)
          throw new HttpError(400, 'código errado, usado ou vencido; gere outro no Lead3T');
        if (e instanceof Lead3tError && e.status === 0)
          throw new HttpError(502, 'sem resposta do Lead3T; confira a internet e tente de novo');
        if (e instanceof Lead3tError) throw new HttpError(502, e.message);
        throw new HttpError(502, 'o Lead3T respondeu algo que o app não entendeu');
      }
      if (getDb() !== d) throw new HttpError(423, 'app bloqueado');
      const old = read(d);
      withActor(d, 'user', (tx) => {
        // Outro destino não tem nada do que já foi; o mesmo pode ser de outra pessoa: manda de novo (não duplica).
        if (old.destinationUrl !== base) tx.update(items).set({ payloadJson: null, resend: false }).run();
        else tx.update(items).set({ resend: true }).where(isNotNull(items.payloadJson)).run();
      });
      const updatedAt = new Date().toISOString();
      d.insert(schema.secrets)
        .values({ key: K_KEY, value: reply.chave })
        .onConflictDoUpdate({ target: schema.secrets.key, set: { value: reply.chave, updatedAt } })
        .run();
      write(d, 'user', {
        ...EMPTY,
        destinationName: reply.destino.nome,
        destinationUrl: base,
        connectedAt: updatedAt,
      });
      logDataEvent(dataDir, 'lead3t_connect');
    });
    return status();
  });

  /** Só leitura: mostra exatamente o que sairia com esta escolha. Nada é enviado. */
  app.post('/api/lead3t/preview', auth, async (req): Promise<Lead3tPreview> => {
    const choice = lead3tChoiceBody.parse(req.body);
    const { facts, others } = readFacts(db(), choice);
    const shown = facts.filter((f) => within(f, choice));
    const view = (f: Fact): Lead3tCredit => ({
      id: f.id,
      date: f.date,
      amountCents: f.amountCents,
      payer: f.payer,
      description: f.description,
      account: f.account,
      hold: f.hold,
      released: f.released,
      sent: f.sent,
    });
    const go = shown.filter(goes).map(view);
    return {
      go,
      stay: shown.filter((f) => !goes(f)).map(view),
      goCents: go.reduce((s, c) => s + c.amountCents, 0),
      others,
    };
  });

  app.put('/api/lead3t/choice', auth, async (req) => {
    const choice = lead3tChoiceBody.parse(req.body);
    const d = db();
    if (!readKey(d)) throw new HttpError(409, 'conecte com um código do Lead3T primeiro');
    const known = d.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, choice.accountIds));
    if (known.all().length !== new Set(choice.accountIds).size)
      throw new HttpError(404, 'conta não encontrada');
    write(d, 'user', { choice });
    await sync();
    return status();
  });

  app.put<{ Params: { id: string } }>('/api/lead3t/credits/:id/release', auth, async (req) => {
    const { released } = lead3tReleaseBody.parse(req.body);
    const d = db();
    const { id } = req.params;
    const row = d.select({ accountId: t.accountId }).from(t).where(eq(t.id, id)).get();
    const fact = row?.accountId
      ? readFacts(d, { accountIds: [row.accountId], since: '0000-01-01' }).facts.find((f) => f.id === id)
      : undefined;
    if (!fact) throw notFound('crédito');
    if (fact.hold === 'self') throw new HttpError(409, 'crédito em nome do titular nunca é enviado');
    if (!released && fact.sent) throw new HttpError(409, 'este crédito já foi enviado');
    const releasedAt = released ? new Date().toISOString() : null;
    withActor(d, 'user', (tx) =>
      tx
        .insert(items)
        .values({ transactionId: id, releasedAt })
        .onConflictDoUpdate({ target: items.transactionId, set: { releasedAt } })
        .run(),
    );
    return { ok: true };
  });

  app.post('/api/lead3t/sync', auth, async () => {
    await sync();
    return status();
  });

  app.delete('/api/lead3t', auth, async () => {
    const revoked = await serial(async () => {
      const d = db();
      const key = readKey(d);
      if (!key) return true;
      const gone = await call('DELETE', 'conexao', key).then(
        () => true,
        (e: unknown) => e instanceof Lead3tError && e.status === 401,
      );
      if (getDb() !== d) return gone;
      dropKey(d);
      write(d, 'user', { connectedAt: null, choice: null, queuedSince: null, lastError: null });
      logDataEvent(dataDir, 'lead3t_disconnect', { revoked: gone });
      return gone;
    });
    // Sem internet a chave some daqui do mesmo jeito; a tela avisa para revogar também no Lead3T.
    return { ok: true, revoked };
  });

  return { kick, stop: () => clearInterval(timer) };
}
