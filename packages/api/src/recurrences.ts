/**
 * Recorrências (documento interno 10, marco 4.2): assinaturas, mensalidades e contas fixas.
 *
 * Detecção: débitos não excluídos do mesmo estabelecimento (ou, sem ele, da mesma descrição normalizada),
 * agrupados por cartão/conta, fora parcelas, pagamento de fatura, transferências e investimentos. Uma série
 * é uma cadeia de cobranças com valores até 15% da mediana e intervalos semanais (6–8 dias), mensais (28–33)
 * ou anuais (360–370), com pelo menos 3 ocorrências (2 se anual) e a última ainda recente. A série vira uma
 * recorrência `suggested` com o valor típico (mediana das 3 últimas) e a próxima data prevista, e os
 * lançamentos ficam ligados por `transactions.recurrence_id`.
 *
 * Sincronização (`syncRecurrences`, na abertura do banco e depois de importações e capturas): cobranças novas
 * que caem na janela esperada entram nas recorrências sugeridas e ativas, atualizando a última e a próxima
 * data e o valor típico. O que você ignorou ou encerrou não é recriado nem recebe cobranças novas.
 */
import { addDays, addMonthsToDate, diffDays, systemTreatment, today as todayOf, ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  recurrenceCreate,
  recurrencePatch,
  type RecurrenceAlert,
  type RecurrenceCadence,
  type RecurrenceItem,
  type RecurrenceList,
} from '@ped/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { historyKey } from './categorize';
import { conflict, HttpError, notFound } from './errors';

const { transactions: t, recurrences: rec, merchants, cards, accounts } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
export const RECURRENCE_ACTOR = 'system:recurrence';

/** Diferença de valor tolerada em relação à mediana. */
export const AMOUNT_TOLERANCE = 0.15;
/** Cobrança nova com valor até 50% diferente ainda entra na recorrência (e acende o aviso de mudança). */
const LINK_TOLERANCE = 0.5;

interface CadenceSpec {
  /** Intervalo aceito entre duas cobranças, em dias. */
  min: number;
  max: number;
  /** Folga a mais para ligar cobranças novas a uma recorrência existente. */
  slack: number;
  /** Dias depois da próxima data até acender "não veio". */
  late: number;
  /** Ocorrências mínimas para sugerir. */
  minCount: number;
  /** A última cobrança precisa ser de até tantos dias atrás para sugerir. */
  recent: number;
  next: (d: string) => string;
  perMonth: number;
}
export const CADENCES: Record<RecurrenceCadence, CadenceSpec> = {
  weekly: {
    min: 6,
    max: 8,
    slack: 1,
    late: 3,
    minCount: 3,
    recent: 21,
    next: (d) => addDays(d, 7),
    perMonth: 52 / 12,
  },
  monthly: {
    min: 28,
    max: 33,
    slack: 3,
    late: 7,
    minCount: 3,
    recent: 70,
    next: (d) => addMonthsToDate(d, 1),
    perMonth: 1,
  },
  yearly: {
    min: 360,
    max: 370,
    slack: 10,
    late: 20,
    minCount: 2,
    recent: 400,
    next: (d) => addMonthsToDate(d, 12),
    perMonth: 1 / 12,
  },
};
/** Ordem de preferência quando mais de uma cadência serve. */
const CADENCE_ORDER: RecurrenceCadence[] = ['monthly', 'weekly', 'yearly'];

/** Lançamentos que nunca são cobrança recorrente. */
const SKIP_KINDS = new Set([
  'card_payment',
  'transfer_out',
  'transfer_in',
  'investment_contribution',
  'investment_redemption',
  'installment',
  'installment_rounding',
]);
const SKIP_TREATMENTS = new Set(['transfer', 'investment', 'income', 'excluded']);

interface Row {
  id: string;
  kind: string;
  treatment: string;
  amountCents: number;
  date: string;
  merchantId: string | null;
  descriptionRaw: string;
  cardId: string | null;
  accountId: string | null;
  installmentGroupId: string | null;
  recurrenceId: string | null;
}

const dateExpr = sql<string>`coalesce(${t.purchaseDate}, ${t.postingDate}, ${t.competenceDate})`;

function loadRows(db: Db): Row[] {
  return db
    .select({
      id: t.id,
      kind: t.kind,
      treatment: t.treatment,
      amountCents: t.amountCents,
      date: dateExpr,
      merchantId: t.merchantId,
      descriptionRaw: t.descriptionRaw,
      cardId: t.cardId,
      accountId: t.accountId,
      installmentGroupId: t.installmentGroupId,
      recurrenceId: t.recurrenceId,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), eq(t.direction, 'debit')))
    .all();
}

const eligible = (r: Row) =>
  !SKIP_KINDS.has(r.kind) &&
  !r.installmentGroupId &&
  !SKIP_TREATMENTS.has(systemTreatment(r.kind) ?? r.treatment) &&
  r.amountCents > 0;

/** Estabelecimento (ou descrição) + cartão/conta. */
const groupKey = (r: Pick<Row, 'merchantId' | 'descriptionRaw' | 'cardId' | 'accountId'>) => {
  const k = historyKey(r);
  return k ? `${k}|${r.cardId ?? ''}|${r.accountId ?? ''}` : null;
};

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}
const within = (v: number, ref: number, tol: number) => Math.abs(v - ref) <= ref * tol;
/** Valor típico: mediana das 3 últimas cobranças. */
const typical = (chain: Pick<Row, 'amountCents'>[]) => median(chain.slice(-3).map((r) => r.amountCents));

/**
 * Cadeia de cobranças terminando em `anchor`, voltando no tempo: a cada passo, a anterior mais próxima do
 * intervalo ideal e com valor até 15% da última aceita. Devolve em ordem de data.
 */
function chainFrom(anchor: Row, sorted: Row[], spec: CadenceSpec): Row[] {
  const chain = [anchor];
  const ideal = (spec.min + spec.max) / 2;
  let cur = anchor;
  for (;;) {
    let best: Row | null = null;
    for (const r of sorted) {
      if (r.date >= cur.date) break;
      const gap = diffDays(r.date, cur.date);
      if (gap < spec.min || gap > spec.max || !within(r.amountCents, cur.amountCents, AMOUNT_TOLERANCE))
        continue;
      if (!best || Math.abs(gap - ideal) < Math.abs(diffDays(best.date, cur.date) - ideal)) best = r;
    }
    if (!best) break;
    chain.unshift(best);
    cur = best;
  }
  // Todos até 15% da mediana: corta as mais antigas que fogem dela.
  while (chain.length > 1) {
    const m = median(chain.map((r) => r.amountCents));
    if (chain.every((r) => within(r.amountCents, m, AMOUNT_TOLERANCE))) break;
    chain.shift();
  }
  return chain;
}

/** A melhor série do grupo (a mais longa, começando pelas cobranças mais recentes), ou null. */
export function detectSeries(
  rows: Row[],
  todayDate: string,
): { cadence: RecurrenceCadence; chain: Row[] } | null {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  let best: { cadence: RecurrenceCadence; chain: Row[] } | null = null;
  for (const cadence of CADENCE_ORDER) {
    const spec = CADENCES[cadence];
    // Âncoras: as 6 cobranças mais recentes ainda dentro do prazo de "recente".
    const anchors = sorted.slice(-6).reverse();
    for (const anchor of anchors) {
      if (diffDays(anchor.date, todayDate) > spec.recent) break;
      const chain = chainFrom(anchor, sorted, spec);
      if (chain.length < spec.minCount) continue;
      if (!best || chain.length > best.chain.length) best = { cadence, chain };
      break;
    }
  }
  return best;
}

/** A cobrança cabe depois de `last` em até 3 períodos (uma ou duas falhas no meio). */
function fitsAfter(last: string, date: string, spec: CadenceSpec): boolean {
  const gap = diffDays(last, date);
  for (let k = 1; k <= 3; k++)
    if (gap >= k * spec.min - spec.slack && gap <= k * spec.max + spec.slack) return true;
  return false;
}

/**
 * Detecta séries novas e liga as cobranças novas às recorrências existentes. Devolve quantas recorrências
 * foram criadas e quantos lançamentos foram ligados.
 */
export function syncRecurrences(db: Db, todayDate = todayOf()): { created: number; linked: number } {
  const all = loadRows(db);
  const existing = db.select().from(rec).all();
  const linkedTo = new Map<string, Row[]>();
  for (const r of all) {
    if (!r.recurrenceId) continue;
    const list = linkedTo.get(r.recurrenceId);
    if (list) list.push(r);
    else linkedTo.set(r.recurrenceId, [r]);
  }
  const groups = new Map<string, Row[]>();
  for (const r of all) {
    if (r.recurrenceId || !eligible(r)) continue;
    const k = groupKey(r);
    if (!k) continue;
    const list = groups.get(k);
    if (list) list.push(r);
    else groups.set(k, [r]);
  }

  let created = 0;
  let linked = 0;
  withActor(db, RECURRENCE_ACTOR, (tx) => {
    const link = (ids: string[], recurrenceId: string) => {
      for (let i = 0; i < ids.length; i += 500)
        linked += tx
          .update(t)
          .set({ recurrenceId, version: sql`${t.version} + 1`, updatedAt: NOW })
          .where(and(inArray(t.id, ids.slice(i, i + 500)), isNull(t.recurrenceId)))
          .run().changes;
    };
    const taken = new Set<string>();

    // 1. Recorrências existentes: a chave sai do estabelecimento/cartão/conta dela e do último lançamento.
    for (const r of existing) {
      const mine = (linkedTo.get(r.id) ?? []).sort((a, b) => a.date.localeCompare(b.date));
      const ref = mine.at(-1);
      const key = ref
        ? groupKey(ref)
        : r.merchantId
          ? `m:${r.merchantId}|${r.cardId ?? ''}|${r.accountId ?? ''}`
          : null;
      if (!key) continue;
      taken.add(key);
      if (r.status !== 'suggested' && r.status !== 'active') continue;
      const spec = CADENCES[r.cadence];
      const fresh = (groups.get(key) ?? []).sort((a, b) => a.date.localeCompare(b.date));
      const chain = [...mine];
      let last = ref?.date ?? r.lastDate;
      let amount = r.amountCents;
      const add: string[] = [];
      for (;;) {
        if (!last) break;
        const lastD = last;
        const cands = fresh.filter(
          (x) => x.date > lastD && !add.includes(x.id) && fitsAfter(lastD, x.date, spec),
        );
        if (!cands.length) break;
        // A primeira janela que aparece; dentro dela, o valor mais perto do típico.
        const first = cands[0]!.date;
        const win = cands.filter((x) => diffDays(first, x.date) <= spec.slack * 2);
        const pick = win.reduce((a, b) =>
          Math.abs(b.amountCents - amount) < Math.abs(a.amountCents - amount) ? b : a,
        );
        if (!within(pick.amountCents, amount, LINK_TOLERANCE)) break;
        add.push(pick.id);
        chain.push(pick);
        last = pick.date;
        amount = typical(chain);
      }
      if (add.length) link(add, r.id);
      const lastDate = chain.length ? chain.at(-1)!.date : r.lastDate;
      const values = {
        lastDate,
        nextDate: lastDate ? spec.next(lastDate) : r.nextDate,
        amountCents: chain.length ? typical(chain) : r.amountCents,
      };
      if (
        values.lastDate !== r.lastDate ||
        values.nextDate !== r.nextDate ||
        values.amountCents !== r.amountCents
      )
        tx.update(rec)
          .set({ ...values, updatedAt: NOW })
          .where(eq(rec.id, r.id))
          .run();
    }

    // 2. Séries novas nos grupos sem recorrência (inclusive as que você ignorou: essas ficam como estão).
    for (const [key, rows] of groups) {
      if (taken.has(key)) continue;
      const found = detectSeries(rows, todayDate);
      if (!found) continue;
      const { cadence, chain } = found;
      const head = chain.at(-1)!;
      const id = ulid();
      const merchantName = head.merchantId
        ? tx.select({ name: merchants.name }).from(merchants).where(eq(merchants.id, head.merchantId)).get()
            ?.name
        : undefined;
      tx.insert(rec)
        .values({
          id,
          name: (merchantName ?? head.descriptionRaw).trim().slice(0, 120),
          merchantId: head.merchantId,
          cardId: head.cardId,
          accountId: head.accountId,
          direction: 'debit',
          cadence,
          amountCents: typical(chain),
          lastDate: head.date,
          nextDate: CADENCES[cadence].next(head.date),
          status: 'suggested',
          source: 'detected',
        })
        .run();
      created++;
      link(
        chain.map((r) => r.id),
        id,
      );
    }
  });
  return { created, linked };
}

// ---------------------------------------------------------------------------------------------------------
// Leitura

export function listRecurrences(db: Db, todayDate = todayOf()): RecurrenceList {
  const rows = db
    .select({
      r: rec,
      merchantName: merchants.name,
      cardName: cards.name,
      accountName: accounts.name,
    })
    .from(rec)
    .leftJoin(merchants, eq(merchants.id, rec.merchantId))
    .leftJoin(cards, eq(cards.id, rec.cardId))
    .leftJoin(accounts, eq(accounts.id, rec.accountId))
    .all();
  const stats = new Map<string, { count: number; lastDate: string; lastAmount: number }>();
  for (const x of db
    .select({ recurrenceId: t.recurrenceId, amountCents: t.amountCents, date: dateExpr, id: t.id })
    .from(t)
    .where(and(isNull(t.deletedAt), sql`${t.recurrenceId} IS NOT NULL`))
    .all()) {
    const cur = stats.get(x.recurrenceId!);
    if (!cur) stats.set(x.recurrenceId!, { count: 1, lastDate: x.date, lastAmount: x.amountCents });
    else {
      cur.count++;
      if (x.date > cur.lastDate) Object.assign(cur, { lastDate: x.date, lastAmount: x.amountCents });
    }
  }
  const ORDER = { suggested: 0, active: 1, ended: 2, ignored: 3 };
  const items: RecurrenceItem[] = rows.map(({ r, merchantName, cardName, accountName }) => {
    const s = stats.get(r.id);
    const spec = CADENCES[r.cadence];
    const lastAmountCents = s?.lastAmount ?? null;
    const alerts: RecurrenceAlert[] = [];
    if (r.status === 'active' && r.nextDate && diffDays(r.nextDate, todayDate) > spec.late)
      alerts.push('late');
    if (
      (r.status === 'active' || r.status === 'suggested') &&
      lastAmountCents !== null &&
      !within(lastAmountCents, r.amountCents, AMOUNT_TOLERANCE)
    )
      alerts.push('changed');
    return {
      id: r.id,
      name: r.name,
      merchantName,
      cardId: r.cardId,
      accountId: r.accountId,
      where: cardName ?? accountName ?? null,
      cadence: r.cadence,
      amountCents: r.amountCents,
      lastAmountCents,
      lastDate: r.lastDate,
      nextDate: r.nextDate,
      status: r.status,
      source: r.source,
      occurrences: s?.count ?? 0,
      alerts,
      monthlyCents: Math.round(r.amountCents * spec.perMonth),
      version: r.version,
    };
  });
  items.sort(
    (a, b) =>
      ORDER[a.status] - ORDER[b.status] ||
      (a.nextDate ?? '9999').localeCompare(b.nextDate ?? '9999') ||
      a.name.localeCompare(b.name, 'pt-BR'),
  );
  return {
    items,
    monthlyActiveCents: items.filter((i) => i.status === 'active').reduce((a, i) => a + i.monthlyCents, 0),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Escrita

const STATUS_OF = { confirm: 'active', ignore: 'ignored', end: 'ended', reactivate: 'active' } as const;

export function updateRecurrence(db: Db, id: string, body: unknown): { ok: true } {
  const v = recurrencePatch.parse(body);
  const r = db.select().from(rec).where(eq(rec.id, id)).get();
  if (!r) throw notFound('recorrência');
  if (r.version !== v.version) throw conflict();
  const values: Partial<typeof rec.$inferInsert> = {};
  if (v.name !== undefined) values.name = v.name;
  if (v.cadence !== undefined && v.cadence !== r.cadence) {
    values.cadence = v.cadence;
    if (r.lastDate) values.nextDate = CADENCES[v.cadence].next(r.lastDate);
  }
  if (v.action) values.status = STATUS_OF[v.action];
  withActor(db, 'user', (tx) => {
    const res = tx
      .update(rec)
      .set({ ...values, version: sql`${rec.version} + 1`, updatedAt: NOW })
      .where(and(eq(rec.id, id), eq(rec.version, v.version)))
      .run();
    // Ignorada continua ligada aos lançamentos (é por eles que não volta a ser sugerida); o selo
    // "recorrente" da lista só aparece nas ativas e encerradas.
    if (res.changes !== 1) throw conflict();
  });
  if (v.action === 'reactivate' || v.action === 'confirm') syncRecurrences(db);
  return { ok: true };
}

/**
 * Marca como recorrente a partir de um lançamento: liga a ele e às cobranças anteriores do mesmo
 * estabelecimento e cartão/conta com valor até 15% do dele. Se já existe recorrência para esse
 * estabelecimento (mesmo ignorada ou encerrada), ela é reativada.
 */
export function createRecurrence(db: Db, body: unknown): { id: string } {
  const v = recurrenceCreate.parse(body);
  const all = loadRows(db);
  const self = all.find((r) => r.id === v.transactionId);
  if (!self) throw notFound('débito');
  const key = groupKey(self);
  if (!key) throw new HttpError(422, 'o lançamento não tem descrição para reconhecer as próximas cobranças');
  const spec = CADENCES[v.cadence];
  const linkedKey = new Map<string, string>();
  for (const r of all) if (r.recurrenceId) linkedKey.set(r.recurrenceId, groupKey(r) ?? '');
  const existing = db
    .select()
    .from(rec)
    .all()
    .find(
      (r) =>
        r.id === self.recurrenceId ||
        linkedKey.get(r.id) === key ||
        (!linkedKey.has(r.id) &&
          r.merchantId !== null &&
          `m:${r.merchantId}|${r.cardId ?? ''}|${r.accountId ?? ''}` === key),
    );
  const same = all.filter(
    (r) =>
      groupKey(r) === key &&
      r.date <= self.date &&
      (!r.recurrenceId || r.recurrenceId === existing?.id) &&
      within(r.amountCents, self.amountCents, AMOUNT_TOLERANCE),
  );
  const chain = same.sort((a, b) => a.date.localeCompare(b.date));
  const lastDate = chain.at(-1)!.date;
  const id = existing?.id ?? ulid();
  const merchantName = self.merchantId
    ? db.select({ name: merchants.name }).from(merchants).where(eq(merchants.id, self.merchantId)).get()?.name
    : undefined;
  withActor(db, 'user', (tx) => {
    const values = {
      cadence: v.cadence,
      amountCents: typical(chain),
      lastDate: existing?.lastDate && existing.lastDate > lastDate ? existing.lastDate : lastDate,
      status: 'active' as const,
    };
    if (existing)
      tx.update(rec)
        .set({
          ...values,
          ...(v.name ? { name: v.name } : {}),
          nextDate: spec.next(values.lastDate),
          version: sql`${rec.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(rec.id, id))
        .run();
    else
      tx.insert(rec)
        .values({
          id,
          ...values,
          name: (v.name ?? merchantName ?? self.descriptionRaw).trim().slice(0, 120),
          merchantId: self.merchantId,
          cardId: self.cardId,
          accountId: self.accountId,
          direction: 'debit',
          nextDate: spec.next(values.lastDate),
          source: 'user',
        })
        .run();
    const ids = chain.filter((r) => r.recurrenceId !== id).map((r) => r.id);
    for (let i = 0; i < ids.length; i += 500)
      tx.update(t)
        .set({ recurrenceId: id, version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(inArray(t.id, ids.slice(i, i + 500)))
        .run();
  });
  syncRecurrences(db);
  return { id };
}

export function registerRecurrences(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  app.get('/api/recurrences', { preHandler: auth }, async () => listRecurrences(getDb()));
  app.post('/api/recurrences', { preHandler: auth }, async (req) => createRecurrence(getDb(), req.body));
  app.patch<{ Params: { id: string } }>('/api/recurrences/:id', { preHandler: auth }, async (req) =>
    updateRecurrence(getDb(), req.params.id, req.body),
  );
}
