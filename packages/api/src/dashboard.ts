/**
 * Início (documento interno 2.9, marco 1.6): um resumo só, calculado com os mesmos tratamentos do core.
 * Transferências e pagamento de fatura nunca contam como despesa. Os lançamentos são carregados uma vez e
 * agregados em memória (volume pessoal: centenas por mês).
 */
import {
  addDays,
  addMonths,
  addMonthsToDate,
  estimateOther,
  forecastOpenStatement,
  monthOf,
  monthsBetween,
  projectInstallments,
  signed,
  systemTreatment,
  today as todayOf,
  cents,
  type Treatment,
} from '@ped/core';
import { schema, type Db } from '@ped/db';
import {
  NO_CATEGORY,
  compareAccounts,
  dashboardQuery,
  type Dashboard,
  type DashboardBalance,
  type DashboardCard,
  type DashboardFutureMonth,
  type DashboardForecast,
  type DashboardForecastMonth,
  SPENDING_BY_PERSON,
  type InstallmentPlan,
  type InstallmentPlans,
  installmentsQuery,
  OTHERS_TREATMENTS,
} from '@ped/shared';
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';

const {
  transactions: t,
  statements,
  cards,
  accounts,
  categories,
  accountBalances,
  importBatches,
  installmentGroups,
  institutions,
} = schema;

/** Até quantos meses depois do atual o Início mostra a previsão. */
export const FORECAST_MONTHS = 12;

const CHARGE_KINDS = new Set(['interest', 'fee']);
/** Quantas faturas fechadas recentes entram no alerta de encargos. */
const CHARGE_ALERT_STATEMENTS = 3;
const CLOSED = new Set(['closed', 'paid', 'partially_paid']);

interface Row {
  /** Ainda fora de qualquer extrato (capturado ou manual, sem conciliar). */
  pending: number;
  id: string;
  kind: string;
  direction: 'debit' | 'credit';
  amountCents: number;
  treatment: Treatment;
  competenceDate: string;
  postingDate: string | null;
  cardId: string | null;
  accountId: string | null;
  statementId: string | null;
  categoryId: string | null;
  installmentGroupId: string | null;
  installmentNumber: number | null;
  recurrenceId: string | null;
}

const eff = (r: Pick<Row, 'kind' | 'treatment'>): Treatment => systemTreatment(r.kind) ?? r.treatment;
/** De terceiro ou reembolsável: não é seu, fica fora dos números por padrão. */
const isOthers = (r: Pick<Row, 'kind' | 'treatment'>) =>
  (OTHERS_TREATMENTS as readonly Treatment[]).includes(eff(r));
const isInstallment = (r: Row) => r.installmentGroupId !== null || r.kind.startsWith('installment');
const endOf = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

export function buildDashboard(db: Db, raw: unknown, todayDate = todayOf()): Dashboard {
  const q = dashboardQuery.parse(raw);
  const spendT: readonly Treatment[] = SPENDING_BY_PERSON[q.person];
  const accountF = new Set(q.accountIds ?? []);
  const cardF = new Set(q.cardIds ?? []);
  const anyOrigin = !accountF.size && !cardF.size;

  // Cadastros
  const cats = db
    .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
    .from(categories)
    .all();
  const catById = new Map(cats.map((c) => [c.id, c]));
  const allCards = db
    .select({ id: cards.id, name: cards.name, last4: cards.last4Main, status: cards.status })
    .from(cards)
    .where(isNull(cards.deletedAt))
    .all();
  const allAccounts = db
    .select({
      id: accounts.id,
      name: accounts.name,
      active: accounts.active,
      kind: accounts.kind,
      showOnHome: accounts.showOnHome,
      openingBalanceCents: accounts.openingBalanceCents,
      openingBalanceDate: accounts.openingBalanceDate,
      institution: institutions.name,
    })
    .from(accounts)
    .leftJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(isNull(accounts.deletedAt))
    .all();
  const stmts = db.select().from(statements).all();
  /** Contas de investimento: aplicações, resgates e rendimentos não são receita nem despesa do mês. */
  const investAcc = new Set(allAccounts.filter((a) => a.kind === 'investment').map((a) => a.id));
  const effOf = (r: Row): Treatment =>
    r.accountId !== null && investAcc.has(r.accountId) && eff(r) !== 'transfer' ? 'investment' : eff(r);
  const stmtById = new Map(stmts.map((s) => [s.id, s]));

  // Filtro de categoria (com subcategorias)
  let catOk: (id: string | null) => boolean = () => true;
  const catFilter = q.categoryIds ?? [];
  if (catFilter.length) {
    const none = catFilter.includes(NO_CATEGORY);
    const ids = new Set(catFilter.filter((c) => c !== NO_CATEGORY));
    for (const c of cats) if (c.parentId && ids.has(c.parentId)) ids.add(c.id);
    catOk = (id) => (id === null ? none : ids.has(id));
  }
  /** Contas fora do Início: só entram quando escolhidas explicitamente no filtro. */
  const hiddenAcc = new Set(allAccounts.filter((a) => !a.showOnHome).map((a) => a.id));
  const originOk = (r: Pick<Row, 'accountId' | 'cardId'>) =>
    (anyOrigin && (r.accountId === null || !hiddenAcc.has(r.accountId))) ||
    (r.accountId !== null && accountF.has(r.accountId)) ||
    (r.cardId !== null && cardF.has(r.cardId));

  const rows: Row[] = db
    .select({
      id: t.id,
      kind: t.kind,
      direction: t.direction,
      amountCents: t.amountCents,
      treatment: t.treatment,
      competenceDate: t.competenceDate,
      postingDate: t.postingDate,
      cardId: t.cardId,
      accountId: t.accountId,
      statementId: t.statementId,
      categoryId: t.categoryId,
      installmentGroupId: t.installmentGroupId,
      installmentNumber: t.installmentNumber,
      recurrenceId: t.recurrenceId,
      pending: sql<number>`(${t.importBatchId} IS NULL AND ${t.reconciliationStatus} <> 'matched')`,
    })
    .from(t)
    .where(isNull(t.deletedAt))
    .all();

  const monthKey = (r: Row) =>
    q.view === 'statement' && r.statementId
      ? (stmtById.get(r.statementId)?.referenceMonth ?? monthOf(r.competenceDate))
      : monthOf(r.competenceDate);
  /** Despesa do lançamento pelo filtro de pessoa; 0 se não é despesa. */
  const spend = (r: Row) => (spendT.includes(effOf(r)) ? signed(r) : 0);
  const inScope = rows.filter((r) => originOk(r) && catOk(r.categoryId));

  // Destaque, período anterior, evolução
  const period = new Set(monthsBetween(q.from, q.to));
  const span = period.size;
  const prev = new Set(monthsBetween(addMonths(q.from, -span), addMonths(q.from, -1)));
  const evoEnd = q.evolutionTo ?? q.to;
  const evoMonths = monthsBetween(addMonths(evoEnd, -11), evoEnd);
  const evo = new Map(evoMonths.map((m) => [m, 0]));
  const spending = { totalCents: 0, cardCents: 0, dependentCents: 0, accountCents: 0 };
  let previousSpendingCents = 0;
  const byCat = new Map<string | null, number>();
  const byOrigin = new Map<string, number>();
  for (const r of inScope) {
    const v = spend(r);
    if (!v) continue;
    const m = monthKey(r);
    if (evo.has(m)) evo.set(m, evo.get(m)! + v);
    if (prev.has(m)) previousSpendingCents += v;
    if (!period.has(m)) continue;
    spending.totalCents += v;
    if (effOf(r) === 'dependent') spending.dependentCents += v;
    else if (r.cardId) spending.cardCents += v;
    else spending.accountCents += v;
    const c = r.categoryId ? catById.get(r.categoryId) : undefined;
    const key = c ? (catFilter.length ? c.id : (c.parentId ?? c.id)) : null;
    byCat.set(key, (byCat.get(key) ?? 0) + v);
    const ok = r.cardId ? `card:${r.cardId}` : r.accountId ? `account:${r.accountId}` : null;
    if (ok) byOrigin.set(ok, (byOrigin.get(ok) ?? 0) + v);
  }

  // Receitas: origens filtradas, sem categoria
  let incomeCents = 0;
  for (const r of rows)
    if (originOk(r) && effOf(r) === 'income' && period.has(monthKey(r))) incomeCents -= signed(r);

  // Saldos
  const balanceAccounts = allAccounts.filter((a) =>
    accountF.size ? accountF.has(a.id) : anyOrigin ? a.active : false,
  );
  const balanceEnd = endOf(q.to) < todayDate ? endOf(q.to) : todayDate;
  const snapshot = (accountId: string, before: boolean) =>
    db
      .select({
        id: accountBalances.id,
        date: accountBalances.asOfDate,
        cents: accountBalances.balanceCents,
        batch: accountBalances.sourceImportBatchId,
      })
      .from(accountBalances)
      .leftJoin(importBatches, eq(importBatches.id, accountBalances.sourceImportBatchId))
      .where(
        and(
          eq(accountBalances.accountId, accountId),
          before
            ? sql`${accountBalances.asOfDate} <= ${balanceEnd}`
            : sql`${accountBalances.asOfDate} > ${balanceEnd}`,
          or(isNull(accountBalances.sourceImportBatchId), eq(importBatches.status, 'committed')),
        ),
      )
      .orderBy(
        before ? desc(accountBalances.asOfDate) : asc(accountBalances.asOfDate),
        desc(accountBalances.id),
      )
      .get();
  const balances: DashboardBalance[] = balanceAccounts.map((a) => {
    const out = (
      balanceCents: number | null,
      asOfDate: string | null,
      source: DashboardBalance['source'],
      adjustment: { id: string; date: string } | null = null,
    ): DashboardBalance => ({
      accountId: a.id,
      name: a.name,
      institution: a.institution ?? null,
      investment: a.kind === 'investment',
      counted: accountF.size > 0 || a.showOnHome,
      balanceCents,
      asOfDate,
      source,
      adjustment,
    });
    const snap = snapshot(a.id, true);
    const base = snap
      ? {
          date: snap.date,
          cents: snap.cents,
          source: snap.batch ? ('statement' as const) : ('adjustment' as const),
          adjustment: snap.batch ? null : { id: snap.id, date: snap.date },
        }
      : a.openingBalanceCents !== null && a.openingBalanceDate && a.openingBalanceDate <= balanceEnd
        ? {
            date: a.openingBalanceDate,
            cents: a.openingBalanceCents,
            source: 'opening' as const,
            adjustment: null,
          }
        : null;
    if (!base) {
      // Só há saldo depois do fim do período (ex.: extrato de hoje olhando o mês passado): volta no tempo
      // desfazendo os lançamentos entre o fim do período e a data desse saldo.
      const later = snapshot(a.id, false);
      if (later) {
        let bal = later.cents;
        for (const r of rows) {
          const d = r.postingDate ?? r.competenceDate;
          if (r.accountId === a.id && d > balanceEnd && d <= later.date) bal += signed(r);
        }
        return out(bal, balanceEnd, later.batch ? 'statement' : 'adjustment');
      }
      // Sem extrato nem saldo informado: soma os lançamentos da conta (transferências inclusive) desde o início.
      let bal = 0;
      let last: string | null = null;
      for (const r of rows) {
        const d = r.postingDate ?? r.competenceDate;
        if (r.accountId !== a.id || d > balanceEnd) continue;
        bal -= signed(r);
        if (!last || d > last) last = d;
      }
      return last ? out(bal, last, 'movements') : out(null, null, null);
    }
    let bal = base.cents;
    let last = base.date;
    for (const r of rows) {
      const d = r.postingDate ?? r.competenceDate;
      // No dia do saldo do extrato, o que ainda não está em extrato nenhum (Pix capturado depois do
      // download) não está nesse saldo: soma também.
      const sameDayPending = base.source === 'statement' && d === base.date && !!r.pending;
      if (r.accountId !== a.id || (d <= base.date && !sameDayPending) || d > balanceEnd) continue;
      bal -= signed(r);
      if (d > last) last = d;
    }
    return out(bal, last, base.source, base.adjustment);
  });
  const kindOf = new Map(balanceAccounts.map((a) => [a.id, a.kind]));
  balances.sort((a, b) =>
    compareAccounts(
      { ...a, kind: kindOf.get(a.accountId) ?? '' },
      { ...b, kind: kindOf.get(b.accountId) ?? '' },
    ),
  );

  // Cartões: última fatura fechada e previsão da aberta
  const scopeCards = allCards.filter((c) =>
    cardF.size ? cardF.has(c.id) : anyOrigin && c.status !== 'cancelled',
  );
  const byStmt = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.statementId) continue;
    const g = byStmt.get(r.statementId);
    if (g) g.push(r);
    else byStmt.set(r.statementId, [r]);
  }
  const charge = (r: Row) => (r.kind === 'card_payment' ? 0 : signed(r));

  // Projeções de parcelas (grupos ativos), pela fatura da última parcela vista.
  const groups = db.select().from(installmentGroups).where(eq(installmentGroups.status, 'active')).all();
  const lastOf = new Map<string, Row>();
  for (const r of rows) {
    if (!r.installmentGroupId || r.installmentNumber === null) continue;
    const cur = lastOf.get(r.installmentGroupId);
    if (!cur || (cur.installmentNumber ?? 0) < r.installmentNumber) lastOf.set(r.installmentGroupId, r);
  }
  const projections: { cardId: string; month: string; cents: number; row: Row }[] = [];
  for (const g of groups) {
    const r = lastOf.get(g.id);
    const st = r?.statementId ? stmtById.get(r.statementId) : undefined;
    if (!r || !st) continue;
    for (const p of projectInstallments({
      purchaseDate: g.purchaseDate,
      installmentAmount: cents(g.installmentAmountCents),
      total: g.installmentTotal,
      knownNumber: r.installmentNumber!,
      knownStatementMonth: st.referenceMonth,
    })) {
      projections.push({ cardId: g.cardId, month: p.statementMonth, cents: p.amount, row: r });
    }
  }

  const currentMonth = monthOf(todayDate);
  // Começa na fatura aberta mais antiga dos cartões (ou na seguinte à última fechada); sem faturas, no mês atual.
  const futureStart = (() => {
    const opens = scopeCards
      .map((c) => {
        const own = stmts.filter((s) => s.cardId === c.id);
        const open = own
          .filter((s) => s.status === 'open')
          .map((s) => s.referenceMonth)
          .sort()[0];
        const lastClosed = own
          .filter((s) => CLOSED.has(s.status))
          .map((s) => s.referenceMonth)
          .sort()
          .at(-1);
        return open ?? (lastClosed ? addMonths(lastClosed, 1) : null);
      })
      .filter((m): m is string => m !== null)
      .sort();
    return opens[0] ?? currentMonth;
  })();
  /** Até 12 meses depois do atual: o Início deixa ir até lá, com a previsão. */
  const horizon = addMonths(currentMonth, FORECAST_MONTHS);
  const wanted = [q.to, evoEnd, addMonths(futureStart, 5)].sort().at(-1)!;
  const futureMonths = monthsBetween(futureStart, wanted < horizon ? wanted : horizon);
  if (futureMonths.length < 6)
    futureMonths.push(...monthsBetween(futureStart, addMonths(futureStart, 5)).slice(futureMonths.length));
  const future = new Map<string, DashboardFutureMonth>(
    futureMonths.map((m) => [m, { month: m, installmentsCents: 0, otherCents: 0 }]),
  );

  /** Parcelas já compradas que caem depois da janela de 6 meses (entram no total da dívida). */
  let installmentsAfterCents = 0;
  const alerts: Dashboard['alerts'] = {
    charges: [],
    mismatches: stmts.filter((s) => s.integrity === 'mismatch').length,
  };

  const cardOut: DashboardCard[] = scopeCards.map((c) => {
    const own = stmts
      .filter((s) => s.cardId === c.id)
      .sort((a, b) => a.referenceMonth.localeCompare(b.referenceMonth));
    const closed = own.filter((s) => CLOSED.has(s.status));
    const lastClosedS = closed.at(-1);
    const split = (list: Row[], pick: (r: Row) => number = charge) => {
      let total = 0;
      let dep = 0;
      let others = 0;
      for (const r of list) {
        const v = pick(r);
        total += v;
        if (eff(r) === 'dependent') dep += v;
        else if (isOthers(r)) others += v;
      }
      return {
        totalCents: total,
        holderCents: total - dep - others,
        dependentCents: dep,
        othersCents: others,
      };
    };
    let lastClosed: DashboardCard['lastClosed'] = null;
    if (lastClosedS) {
      const list = byStmt.get(lastClosedS.id) ?? [];
      const s = split(list);
      const chargesCents = list.filter((r) => CHARGE_KINDS.has(r.kind)).reduce((a, r) => a + signed(r), 0);
      lastClosed = {
        ...s,
        totalCents: lastClosedS.bankTotalCents ?? s.totalCents,
        holderCents: (lastClosedS.bankTotalCents ?? s.totalCents) - s.dependentCents - s.othersCents,
        statementId: lastClosedS.id,
        referenceMonth: lastClosedS.referenceMonth,
        dueDate: lastClosedS.dueDate,
        status: lastClosedS.status,
        paidCents: lastClosedS.paidCents,
        chargesCents,
      };
    }
    for (const s of closed.slice(-CHARGE_ALERT_STATEMENTS)) {
      const cents = (byStmt.get(s.id) ?? [])
        .filter((r) => CHARGE_KINDS.has(r.kind))
        .reduce((a, r) => a + signed(r), 0);
      if (cents > 0)
        alerts.charges.push({ cardId: c.id, cardName: c.name, referenceMonth: s.referenceMonth, cents });
    }

    // Histórico dos "demais gastos" (sem parcelas) por fatura fechada: geral, dependente e o do filtro.
    const hist = (pick: (r: Row) => number) =>
      closed.map((s) =>
        (byStmt.get(s.id) ?? []).filter((r) => !isInstallment(r)).reduce((a, r) => a + pick(r), 0),
      );
    const depOnly = (r: Row) => (eff(r) === 'dependent' ? charge(r) : 0);
    const othersOnly = (r: Row) => (isOthers(r) ? charge(r) : 0);
    const filtered = (r: Row) => (originOk(r) && catOk(r.categoryId) ? spend(r) : 0);

    const openS = own.filter((s) => s.status === 'open').at(-1);
    const openMonth =
      openS?.referenceMonth ?? (lastClosedS ? addMonths(lastClosedS.referenceMonth, 1) : null);
    let open: DashboardCard['open'] = null;
    if (openMonth) {
      const posted = openS ? (byStmt.get(openS.id) ?? []) : [];
      const pend = projections.filter((p) => p.cardId === c.id && p.month === openMonth);
      const sumInst = (list: Row[], pick: (r: Row) => number) =>
        list.filter(isInstallment).reduce((a, r) => a + pick(r), 0);
      const all = forecastOpenStatement({
        postedCents: posted.reduce((a, r) => a + charge(r), 0),
        postedInstallmentsCents: sumInst(posted, charge),
        pendingInstallmentsCents: pend.reduce((a, p) => a + p.cents, 0),
        otherEstimateCents: estimateOther(hist(charge)),
      });
      const dep = forecastOpenStatement({
        postedCents: posted.reduce((a, r) => a + depOnly(r), 0),
        postedInstallmentsCents: sumInst(posted, depOnly),
        pendingInstallmentsCents: pend
          .filter((p) => eff(p.row) === 'dependent')
          .reduce((a, p) => a + p.cents, 0),
        otherEstimateCents: estimateOther(hist(depOnly)),
      });
      const oth = forecastOpenStatement({
        postedCents: posted.reduce((a, r) => a + othersOnly(r), 0),
        postedInstallmentsCents: sumInst(posted, othersOnly),
        pendingInstallmentsCents: pend.filter((p) => isOthers(p.row)).reduce((a, p) => a + p.cents, 0),
        otherEstimateCents: estimateOther(hist(othersOnly)),
      });
      open = {
        statementId: openS?.id ?? null,
        referenceMonth: openMonth,
        closingDate: openS?.closingDate ?? null,
        dueDate: openS?.dueDate ?? null,
        postedCents: posted.reduce((a, r) => a + charge(r), 0),
        installmentsCents: all.installmentsCents,
        estimateRemainingCents: all.estimateRemainingCents,
        forecast: {
          totalCents: all.forecastCents,
          holderCents: all.forecastCents - dep.forecastCents - oth.forecastCents,
          dependentCents: dep.forecastCents,
          othersCents: oth.forecastCents,
        },
      };
    }

    // Futuras faturas, com os filtros de categoria e pessoa.
    const estF = estimateOther(hist(filtered));
    const lastFuture = addMonths(futureStart, 5);
    installmentsAfterCents += projections
      .filter(
        (p) =>
          p.cardId === c.id && p.month > lastFuture && catOk(p.row.categoryId) && spendT.includes(eff(p.row)),
      )
      .reduce((a, p) => a + p.cents, 0);
    for (const m of futureMonths) {
      const f = future.get(m)!;
      const projF = projections
        .filter(
          (p) => p.cardId === c.id && p.month === m && catOk(p.row.categoryId) && spendT.includes(eff(p.row)),
        )
        .reduce((a, p) => a + p.cents, 0);
      f.installmentsCents += projF;
      if (openMonth && m < openMonth) continue;
      if (m === openMonth && openS) {
        const posted = byStmt.get(openS.id) ?? [];
        const instP = posted.filter(isInstallment).reduce((a, r) => a + filtered(r), 0);
        const otherP = posted.filter((r) => !isInstallment(r)).reduce((a, r) => a + filtered(r), 0);
        f.installmentsCents += instP;
        f.otherCents += Math.max(otherP, estF);
      } else {
        f.otherCents += estF;
      }
    }

    return { cardId: c.id, name: c.name, last4: c.last4, lastClosed, open };
  });

  const accName = new Map(allAccounts.map((a) => [a.id, a.name]));
  // Previsão dos meses futuros (do período e da evolução): cartões pela fatura do mês, recorrentes das contas
  // pelas datas previstas, e médias dos últimos 3 meses para os demais gastos das contas e as receitas.
  const forecastMonths = [...new Set([...period, ...evoMonths])]
    .filter((m) => m > currentMonth && m <= horizon)
    .sort();
  const forecastBy = new Map<string, DashboardForecastMonth>();
  let forecastOut: DashboardForecast | null = null;
  if (forecastMonths.length) {
    const base = monthsBetween(addMonths(currentMonth, -3), addMonths(currentMonth, -1));
    const avgOf = (pick: (r: Row) => number) => {
      const by = new Map(base.map((m) => [m, 0]));
      for (const r of rows) {
        const m = monthOf(r.competenceDate);
        if (by.has(m)) by.set(m, by.get(m)! + pick(r));
      }
      const withData = [...by.values()].filter((v) => v !== 0);
      return withData.length ? Math.round(withData.reduce((a, v) => a + v, 0) / withData.length) : 0;
    };
    const accountOther = avgOf((r) =>
      originOk(r) && catOk(r.categoryId) && !r.cardId && r.accountId && !r.recurrenceId ? spend(r) : 0,
    );
    const incomeAvg = avgOf((r) => (originOk(r) && effOf(r) === 'income' ? -signed(r) : 0));
    // Recorrentes ativas das contas no filtro; categoria e pessoa pela última cobrança ligada.
    const lastTx = new Map<string, Row>();
    for (const r of rows)
      if (r.recurrenceId) {
        const cur = lastTx.get(r.recurrenceId);
        if (!cur || cur.competenceDate < r.competenceDate) lastTx.set(r.recurrenceId, r);
      }
    const recs = db
      .select()
      .from(schema.recurrences)
      .where(eq(schema.recurrences.status, 'active'))
      .all()
      .filter((x) => {
        if (x.direction !== 'debit' || x.cardId || !x.accountId || !x.nextDate) return false;
        if (!originOk({ accountId: x.accountId, cardId: null })) return false;
        const last = lastTx.get(x.id);
        return last ? catOk(last.categoryId) && spendT.includes(effOf(last)) : !catFilter.length;
      });
    const STEP = { weekly: { days: 7 }, monthly: { months: 1 }, yearly: { months: 12 } } as const;
    const datesIn = (x: (typeof recs)[number], m: string) => {
      const out: string[] = [];
      let d = x.nextDate!;
      for (let i = 0; i < 600 && d <= `${m}-31`; i++) {
        if (d.startsWith(m)) out.push(d);
        const step = STEP[x.cadence];
        d = 'days' in step ? addDays(d, step.days) : addMonthsToDate(x.nextDate!, step.months * (i + 1));
      }
      return out;
    };
    const recurring = new Map<string, DashboardForecast['recurring'][number]>();
    for (const m of forecastMonths) {
      let recurringCents = 0;
      for (const x of recs) {
        const dates = datesIn(x, m);
        if (!dates.length) continue;
        recurringCents += dates.length * x.amountCents;
        if (!period.has(m)) continue;
        const item = recurring.get(x.id) ?? {
          id: x.id,
          name: x.name,
          where: accName.get(x.accountId!) ?? null,
          dates: [],
          cents: 0,
        };
        item.dates.push(...dates);
        item.cents += dates.length * x.amountCents;
        recurring.set(x.id, item);
      }
      const card = future.get(m);
      const f: DashboardForecastMonth = {
        month: m,
        installmentsCents: card?.installmentsCents ?? 0,
        cardOtherCents: card?.otherCents ?? 0,
        recurringCents,
        accountOtherCents: accountOther,
        totalCents: 0,
        incomeCents: incomeAvg,
      };
      f.totalCents = f.installmentsCents + f.cardOtherCents + f.recurringCents + f.accountOtherCents;
      forecastBy.set(m, f);
    }
    const inPeriod = forecastMonths.filter((m) => period.has(m));
    // Só há card de previsão quando o período tem mês futuro; a evolução usa forecastBy mesmo assim.
    if (inPeriod.length)
      forecastOut = {
        months: inPeriod.map((m) => forecastBy.get(m)!),
        recurring: [...recurring.values()].sort((a, b) => b.cents - a.cents),
      };
  }

  const nameOfCat = (id: string | null) => (id === null ? 'Sem categoria' : (catById.get(id)?.name ?? '—'));
  const cardName = new Map(allCards.map((c) => [c.id, `${c.name} •${c.last4}`]));

  return {
    from: q.from,
    to: q.to,
    spending,
    previousSpendingCents,
    incomeCents,
    balances,
    balanceTotalCents: balances.reduce(
      (a, b) => a + (b.counted && !b.investment ? (b.balanceCents ?? 0) : 0),
      0,
    ),
    investmentTotalCents: balances.reduce(
      (a, b) => a + (b.counted && b.investment ? (b.balanceCents ?? 0) : 0),
      0,
    ),
    evolution: evoMonths.map((m) => {
      const f = forecastBy.get(m);
      return f
        ? { month: m, spendingCents: f.totalCents, estimated: true }
        : { month: m, spendingCents: evo.get(m)! };
    }),
    forecast: forecastOut,
    byCategory: [...byCat]
      .filter(([, v]) => v !== 0)
      .map(([id, v]) => ({ id, name: nameOfCat(id), cents: v }))
      .sort((a, b) => b.cents - a.cents),
    byOrigin: [...byOrigin]
      .filter(([, v]) => v !== 0)
      .map(([k, v]) => {
        const [kind, id] = k.split(':') as ['card' | 'account', string];
        return { kind, id, name: (kind === 'card' ? cardName : accName).get(id) ?? '—', cents: v };
      })
      .sort((a, b) => b.cents - a.cents),
    cards: cardOut,
    future: [...future.values()].slice(0, 6),
    futureInstallmentsAfterCents: installmentsAfterCents,
    alerts,
  };
}

/** Compras parceladas em curso: a última parcela lançada numa fatura e as que ainda faltam. */
export function listInstallmentPlans(db: Db, raw: unknown): InstallmentPlans {
  const q = installmentsQuery.parse(raw);
  const cardF = new Set(q.cardIds ?? []);
  const cardName = new Map(
    db
      .select({ id: cards.id, name: cards.name })
      .from(cards)
      .all()
      .map((c) => [c.id, c.name]),
  );
  const catName = new Map(
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .all()
      .map((c) => [c.id, c.name]),
  );
  const stmtMonth = new Map(
    db
      .select({ id: statements.id, month: statements.referenceMonth })
      .from(statements)
      .all()
      .map((s) => [s.id, s.month]),
  );
  const rows = db
    .select({
      id: t.id,
      groupId: t.installmentGroupId,
      number: t.installmentNumber,
      statementId: t.statementId,
      categoryId: t.categoryId,
      kind: t.kind,
      treatment: t.treatment,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), sql`${t.installmentGroupId} is not null`))
    .all();
  const last = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (!r.groupId || r.number === null || !r.statementId) continue;
    const cur = last.get(r.groupId);
    if (!cur || (cur.number ?? 0) < r.number) last.set(r.groupId, r);
  }
  const items: InstallmentPlan[] = [];
  for (const g of db.select().from(installmentGroups).where(eq(installmentGroups.status, 'active')).all()) {
    if (cardF.size && !cardF.has(g.cardId)) continue;
    const r = last.get(g.id);
    const month = r?.statementId ? stmtMonth.get(r.statementId) : undefined;
    if (!r || !month || r.number === null) continue;
    const remaining = g.installmentTotal - r.number;
    if (remaining <= 0) continue;
    items.push({
      groupId: g.id,
      txId: r.id,
      cardId: g.cardId,
      cardName: cardName.get(g.cardId) ?? '',
      description: g.description,
      purchaseDate: g.purchaseDate,
      installmentCents: g.installmentAmountCents,
      totalCents: g.installmentAmountCents * g.installmentTotal,
      total: g.installmentTotal,
      lastNumber: r.number,
      remaining,
      remainingCents: remaining * g.installmentAmountCents,
      nextMonth: addMonths(month, 1),
      lastMonth: addMonths(month, remaining),
      categoryName: r.categoryId ? (catName.get(r.categoryId) ?? null) : null,
      dependent: eff({ kind: r.kind, treatment: r.treatment as Treatment }) === 'dependent',
    });
  }
  // Maior saldo a pagar primeiro.
  items.sort((a, b) => b.remainingCents - a.remainingCents || a.description.localeCompare(b.description));
  return { items, totalRemainingCents: items.reduce((a, i) => a + i.remainingCents, 0) };
}

export function registerDashboard(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  app.get('/api/dashboard', { preHandler: auth }, async (req) => buildDashboard(getDb(), req.query));
  app.get('/api/installments', { preHandler: auth }, async (req) => listInstallmentPlans(getDb(), req.query));
}
