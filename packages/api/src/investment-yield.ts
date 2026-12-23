/**
 * Rendimento dos investimentos (#22), a partir do histórico diário de `bank_positions` (uma leitura do robô por
 * dia) e dos aportes e resgates lançados.
 *
 * - Valor por aplicação e total vêm da leitura; o período começa na última leitura até o dia anterior ao início
 *   do período (fechamento do mês passado, mesmo dia do ano passado) ou, sem histórico tão antigo, na primeira.
 * - Fluxo (aporte − resgate): lançamentos não excluídos das contas de investimento (crédito entra, débito sai) e
 *   os do tipo aporte/resgate nas contas do mesmo banco (débito = aporte, crédito = resgate). Cada lançamento
 *   conta uma vez.
 * - Rendimento = variação do valor − fluxo. Por aplicação só há a variação (o fluxo não é por aplicação).
 * - Nada aqui é para log: nomes de aplicações e valores são dados do usuário.
 */
import { addMonths, addMonthsToDate, monthOf } from '@ped/core';
import { schema, type Db } from '@ped/db';
import type {
  InvestmentGroup,
  InvestmentItemChange,
  InvestmentPeriod,
  InvestmentSeriesPoint,
  InvestmentYield,
} from '@ped/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { itauInvestmentAccounts } from './investments';

const { bankPositions, transactions: t, accounts } = schema;
const SERIES_MONTHS = 12;

export interface Reading {
  date: string;
  totalCents: number;
  byProduct: Map<string, { group: string; cents: number }>;
}

/** Última leitura de cada dia, da mais antiga para a mais nova. */
export function readings(db: Db, institution: string): Reading[] {
  const rows = db
    .select()
    .from(bankPositions)
    .where(eq(bankPositions.institution, institution))
    .orderBy(asc(bankPositions.asOfDate), asc(bankPositions.id))
    .all();
  const byDate = new Map<string, Reading>();
  for (const r of rows) {
    const list = JSON.parse(r.payloadJson) as { group: string; product: string; cents: number }[];
    const byProduct = new Map<string, { group: string; cents: number }>();
    for (const p of list) {
      const prev = byProduct.get(p.product);
      byProduct.set(p.product, { group: p.group, cents: (prev?.cents ?? 0) + p.cents });
    }
    byDate.set(r.asOfDate, { date: r.asOfDate, totalCents: r.totalCents, byProduct });
  }
  return [...byDate.values()];
}

/** Última leitura com data estritamente anterior a `before`; senão a primeira. */
function startReading(all: Reading[], before: string): Reading {
  let found: Reading | undefined;
  for (const r of all) if (r.date < before) found = r;
  return found ?? all[0]!;
}

const dateExpr = sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`;

/** Aportes menos resgates, por lançamento (data, valor com sinal). */
export function flows(db: Db): { date: string; cents: number }[] {
  const inv = itauInvestmentAccounts(db);
  if (!inv.length) return [];
  const invIds = inv.map((a) => a.id);
  const instIds = [...new Set(inv.map((a) => a.institutionId))];
  const sameBank = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.institutionId, instIds))
    .all()
    .map((a) => a.id);
  const rows = db
    .select({
      date: dateExpr,
      direction: t.direction,
      cents: t.amountCents,
      kind: t.kind,
      accountId: t.accountId,
    })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        or(
          inArray(t.accountId, invIds),
          and(
            inArray(t.accountId, sameBank),
            inArray(t.kind, ['investment_contribution', 'investment_redemption']),
          ),
        ),
      ),
    )
    .all();
  const invSet = new Set(invIds);
  return rows.map((r) => {
    const inInvestment = r.accountId !== null && invSet.has(r.accountId);
    // Na conta de investimento, crédito é dinheiro que entrou. Na corrente, aporte é débito e resgate é crédito.
    const into = inInvestment ? r.direction === 'credit' : r.direction === 'debit';
    return { date: r.date, cents: into ? r.cents : -r.cents };
  });
}

/** Fluxo com data em (from, to]. */
export const flowBetween = (f: { date: string; cents: number }[], from: string, to: string) =>
  f.filter((x) => x.date > from && x.date <= to).reduce((s, x) => s + x.cents, 0);

function period(
  all: Reading[],
  f: { date: string; cents: number }[],
  last: Reading,
  before: string,
): InvestmentPeriod {
  const start = startReading(all, before);
  const flowCents = flowBetween(f, start.date, last.date);
  const yieldCents = last.totalCents - start.totalCents - flowCents;
  return {
    fromDate: start.date,
    startCents: start.totalCents,
    endCents: last.totalCents,
    flowCents,
    yieldCents,
    yieldPct: start.totalCents > 0 ? (yieldCents / start.totalCents) * 100 : null,
    shortHistory: start.date >= before,
  };
}

function change(start: Reading, last: Reading, product: string): InvestmentItemChange {
  const now = last.byProduct.get(product)!.cents;
  const was = start.byProduct.get(product)?.cents ?? null;
  return {
    startCents: was,
    changeCents: now - (was ?? 0),
    changePct: was ? ((now - was) / was) * 100 : null,
  };
}

function series(all: Reading[], f: { date: string; cents: number }[], currentMonth: string) {
  const out: InvestmentSeriesPoint[] = [];
  let prev: Reading | undefined;
  let yieldAcc = 0;
  let base: number | null = null;
  let flowAcc = 0;
  for (let i = SERIES_MONTHS - 1; i >= 0; i--) {
    const month = addMonths(currentMonth, -i);
    const inMonth = all.filter((r) => monthOf(r.date) === month);
    const end = inMonth[inMonth.length - 1];
    if (!end) continue;
    if (!prev) {
      // Primeiro ponto: parte do valor dele mesmo, sem rendimento ainda.
      const before = all.filter((r) => r.date < month + '-01');
      prev = before[before.length - 1] ?? inMonth[0]!;
      base = prev.totalCents;
    }
    const flow = flowBetween(f, prev.date, end.date);
    const yld = end.totalCents - prev.totalCents - flow;
    yieldAcc += yld;
    flowAcc += flow;
    out.push({
      month,
      totalCents: end.totalCents,
      contributedCents: (base ?? 0) + flowAcc,
      yieldCents: yieldAcc,
    });
    prev = end;
  }
  return out;
}

export function investmentYield(db: Db, institution = 'itau'): InvestmentYield {
  const all = readings(db, institution);
  const last = all[all.length - 1];
  if (!last) {
    return {
      asOfDate: null,
      firstDate: null,
      totalCents: 0,
      month: null,
      year: null,
      since: null,
      groups: [],
      series: [],
    };
  }
  const f = flows(db);
  const monthStart = `${monthOf(last.date)}-01`;
  const yearAgo = addMonthsToDate(last.date, -12);
  // "Desde o início": antes da primeira leitura não há nada; o início é a própria primeira.
  const first = all[0]!;
  const sinceBefore = '0000-00-00';
  const startMonth = startReading(all, monthStart);
  const startYear = startReading(all, yearAgo);
  const groups = new Map<string, InvestmentGroup>();
  const accountOf = new Map<string, string>();
  for (const a of itauInvestmentAccounts(db)) for (const p of a.products) accountOf.set(p, a.id);
  for (const [product, v] of last.byProduct) {
    const g = groups.get(v.group) ?? { group: v.group, totalCents: 0, items: [] };
    g.totalCents += v.cents;
    g.items.push({
      product,
      cents: v.cents,
      accountId: accountOf.get(product) ?? null,
      month: change(startMonth, last, product),
      year: change(startYear, last, product),
      since: change(first, last, product),
    });
    groups.set(v.group, g);
  }
  const sortedGroups = [...groups.values()].sort((a, b) => b.totalCents - a.totalCents);
  for (const g of sortedGroups) g.items.sort((a, b) => b.cents - a.cents);
  return {
    asOfDate: last.date,
    firstDate: first.date,
    totalCents: last.totalCents,
    month: period(all, f, last, monthStart),
    year: period(all, f, last, yearAgo),
    since: { ...period(all, f, last, sinceBefore), shortHistory: false },
    groups: sortedGroups,
    series: series(all, f, monthOf(last.date)),
  };
}

export function registerInvestmentYield(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  app.get('/api/investments/yield', { preHandler: auth }, async () => investmentYield(getDb()));
}
