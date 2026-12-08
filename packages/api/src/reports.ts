/**
 * Relatórios (documento interno 10, marco 4.4): categoria × mês, maiores estabelecimentos, por pessoa e
 * tratamento, média mensal e desvio do último mês.
 *
 * Mesmos critérios do Início (dashboard.ts) para baterem com ele: despesa = débito menos crédito dos
 * lançamentos não excluídos com tratamento pessoal ou dependente (pagamento de fatura é transferência;
 * movimentos de contas de investimento não contam); contas com "Exibir no Início" desmarcado ficam fora;
 * mês pela competência ou, na visão por fatura, pelo mês da fatura. Terceiro e reembolsável ficam fora da
 * despesa e aparecem à parte, em "terceiros".
 */
import { addMonths, monthOf, monthsBetween, signed, systemTreatment, type Treatment } from '@ped/core';
import { schema, type Db } from '@ped/db';
import {
  OTHERS_TREATMENTS,
  REPORT_MAX_MONTHS,
  REPORT_TOP_MERCHANTS,
  reportQuery,
  type Report,
  type ReportCategoryRow,
  type ReportPerson,
  type ReportTreatment,
} from '@ped/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { historyKey } from './categorize';

const { transactions: t, categories, accounts, statements, merchants, people } = schema;
/** Sem meses anteriores no período, a média usa os 3 meses antes dele. */
const FALLBACK_BASE = 3;

interface Row {
  kind: string;
  direction: 'debit' | 'credit';
  amountCents: number;
  treatment: Treatment;
  competenceDate: string;
  accountId: string | null;
  statementId: string | null;
  categoryId: string | null;
  personId: string | null;
  merchantId: string | null;
  merchantName: string | null;
  descriptionRaw: string;
}

export function buildReport(db: Db, raw: unknown): Report {
  const q = reportQuery.parse(raw);
  const from =
    q.from < addMonths(q.to, 1 - REPORT_MAX_MONTHS) ? addMonths(q.to, 1 - REPORT_MAX_MONTHS) : q.from;
  const months = monthsBetween(from, q.to);

  const cats = db
    .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
    .from(categories)
    .all();
  const catById = new Map(cats.map((c) => [c.id, c]));
  const accs = db
    .select({ id: accounts.id, kind: accounts.kind, showOnHome: accounts.showOnHome })
    .from(accounts)
    .where(isNull(accounts.deletedAt))
    .all();
  const investAcc = new Set(accs.filter((a) => a.kind === 'investment').map((a) => a.id));
  const hiddenAcc = new Set(accs.filter((a) => !a.showOnHome).map((a) => a.id));
  const stmtMonth = new Map(
    db
      .select({ id: statements.id, m: statements.referenceMonth })
      .from(statements)
      .all()
      .map((s) => [s.id, s.m]),
  );
  const personName = new Map(
    db
      .select({ id: people.id, name: people.name })
      .from(people)
      .all()
      .map((p) => [p.id, p.name]),
  );

  const rows: Row[] = db
    .select({
      kind: t.kind,
      direction: t.direction,
      amountCents: t.amountCents,
      treatment: t.treatment,
      competenceDate: t.competenceDate,
      accountId: t.accountId,
      statementId: t.statementId,
      categoryId: t.categoryId,
      personId: t.personId,
      merchantId: t.merchantId,
      merchantName: merchants.name,
      descriptionRaw: t.descriptionRaw,
    })
    .from(t)
    .leftJoin(merchants, eq(merchants.id, t.merchantId))
    .where(and(isNull(t.deletedAt), q.personId ? eq(t.personId, q.personId) : undefined))
    .all()
    .filter((r) => r.accountId === null || !hiddenAcc.has(r.accountId));

  const effOf = (r: Row): Treatment => {
    const e = systemTreatment(r.kind) ?? r.treatment;
    return r.accountId !== null && investAcc.has(r.accountId) && e !== 'transfer' ? 'investment' : e;
  };
  const groupOf = (e: Treatment): ReportTreatment | null =>
    e === 'personal'
      ? 'personal'
      : e === 'dependent'
        ? 'dependent'
        : (OTHERS_TREATMENTS as readonly Treatment[]).includes(e)
          ? 'others'
          : null;
  const monthKey = (r: Row) =>
    q.view === 'statement' && r.statementId
      ? (stmtMonth.get(r.statementId) ?? monthOf(r.competenceDate))
      : monthOf(r.competenceDate);
  const topCat = (id: string | null) => {
    const c = id ? catById.get(id) : undefined;
    return c ? (c.parentId ?? c.id) : null;
  };

  const period = new Set(months);
  /** categoria → mês → despesa (todos os meses, para a média). */
  const byCatMonth = new Map<string | null, Map<string, number>>();
  const monthTotal = new Map<string, number>();
  const merch = new Map<string, { name: string; count: number; totalCents: number; latest: string }>();
  const treat = new Map<ReportTreatment, { totalCents: number; count: number }>();
  const persons = new Map<string | null, ReportPerson>();
  let firstMonth: string | null = null;

  for (const r of rows) {
    const g = groupOf(effOf(r));
    if (!g) continue;
    const v = signed(r);
    const m = monthKey(r);
    if (g !== 'others') {
      if (!firstMonth || m < firstMonth) firstMonth = m;
      const cat = topCat(r.categoryId);
      const cm = byCatMonth.get(cat) ?? new Map<string, number>();
      cm.set(m, (cm.get(m) ?? 0) + v);
      byCatMonth.set(cat, cm);
      monthTotal.set(m, (monthTotal.get(m) ?? 0) + v);
    }
    if (!period.has(m)) continue;
    const tr = treat.get(g) ?? { totalCents: 0, count: 0 };
    tr.totalCents += v;
    tr.count++;
    treat.set(g, tr);
    const p = persons.get(r.personId) ?? {
      personId: r.personId,
      name: r.personId ? (personName.get(r.personId) ?? null) : null,
      personalCents: 0,
      dependentCents: 0,
      othersCents: 0,
    };
    p[`${g}Cents`] += v;
    persons.set(r.personId, p);
    if (g === 'others') continue;
    const key = historyKey(r);
    if (!key) continue;
    const mm = merch.get(key) ?? { name: '', count: 0, totalCents: 0, latest: '' };
    mm.totalCents += v;
    if (r.direction === 'debit') mm.count++;
    if (r.competenceDate >= mm.latest) {
      mm.latest = r.competenceDate;
      mm.name = r.merchantName ?? r.descriptionRaw.trim();
    }
    merch.set(key, mm);
  }

  // Meses da média: os anteriores ao último do período (ou os 3 antes dele), desde o primeiro gasto.
  const current = q.to;
  const baseAll =
    months.length > 1
      ? months.slice(0, -1)
      : monthsBetween(addMonths(current, -FALLBACK_BASE), addMonths(current, -1));
  const baseMonths = firstMonth ? baseAll.filter((m) => m >= firstMonth!) : [];
  const avg = (get: (m: string) => number) =>
    baseMonths.length ? Math.round(baseMonths.reduce((a, m) => a + get(m), 0) / baseMonths.length) : 0;
  const pct = (cur: number, average: number) => (average > 0 ? (cur - average) / average : null);

  const categoriesOut: ReportCategoryRow[] = [];
  for (const [catId, cm] of byCatMonth) {
    const cells = months.map((m) => cm.get(m) ?? 0);
    const totalCents = cells.reduce((a, b) => a + b, 0);
    const averageCents = avg((m) => cm.get(m) ?? 0);
    const currentCents = cm.get(current) ?? 0;
    if (!totalCents && !averageCents && !cells.some(Boolean)) continue;
    categoriesOut.push({
      categoryId: catId,
      name: catId ? (catById.get(catId)?.name ?? null) : null,
      months: cells,
      totalCents,
      averageCents,
      currentCents,
      deviationCents: currentCents - averageCents,
      deviationPct: pct(currentCents, averageCents),
    });
  }
  categoriesOut.sort(
    (a, b) => b.totalCents - a.totalCents || (a.name ?? '').localeCompare(b.name ?? '', 'pt-BR'),
  );

  const monthTotals = months.map((m) => monthTotal.get(m) ?? 0);
  const ORDER: ReportTreatment[] = ['personal', 'dependent', 'others'];
  return {
    from,
    to: q.to,
    months,
    categories: categoriesOut,
    monthTotals,
    totalCents: monthTotals.reduce((a, b) => a + b, 0),
    baseMonths,
    averageCents: avg((m) => monthTotal.get(m) ?? 0),
    currentCents: monthTotal.get(current) ?? 0,
    merchants: [...merch.entries()]
      .filter(([, m]) => m.totalCents > 0)
      .sort((a, b) => b[1].totalCents - a[1].totalCents || a[1].name.localeCompare(b[1].name, 'pt-BR'))
      .slice(0, REPORT_TOP_MERCHANTS)
      .map(([key, m]) => ({ key, name: m.name, count: m.count, totalCents: m.totalCents })),
    byTreatment: ORDER.map((tr) => ({ treatment: tr, ...(treat.get(tr) ?? { totalCents: 0, count: 0 }) })),
    byPerson: [...persons.values()].sort(
      (a, b) =>
        b.personalCents +
        b.dependentCents +
        b.othersCents -
        (a.personalCents + a.dependentCents + a.othersCents),
    ),
  };
}

export function registerReports(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  app.get('/api/reports', { preHandler: auth }, async (req) => buildReport(getDb(), req.query));
}
