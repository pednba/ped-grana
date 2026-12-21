import {
  DASHBOARD_PERSON_LABELS,
  NO_CATEGORY,
  SPENDING_BY_PERSON,
  STATEMENT_STATUS_LABELS,
  type Dashboard,
  type DashboardCard,
  type DashboardForecast,
  type DashboardForecastMonth,
  type DashboardPerson,
  type DashboardStatementSplit,
  type GoalItem,
} from '@ped/shared';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { GoalHint, goalsForHome } from '@/components/GoalHint';
import { PullToRefresh } from '@/components/PullToRefresh';
import { Segmented } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';
import { brl, dayMonth } from '@/lib/format';
import { categoryIds, dashboardQs, periodFrom, type HomeFilters } from '@/lib/home-filters';
import { addMonths, currentMonth, monthShort } from '@/lib/months';
import { useDashboard } from '@/lib/queries';
import { balanceSourceHint } from './AccountStatement';
import { CaptureQueueAlert } from './Devices';
import { useGoals } from './Goals';
import { InstallmentsSheet } from './Installments';
import { InvestmentsSheet, investmentYieldLine, useInvestmentYield } from './Investments';
import type { TxFilters } from './tx-common';

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
const shortMonth = (ym: string) => monthShort(ym).slice(0, 3);

/**
 * Início (documento interno 2.9): destaque de despesas, Receitas e Saldo em contas, Evolução mensal,
 * Futuras faturas e Despesas por categoria, tudo pelos filtros da barra.
 */
export function Home({
  filters,
  onFilters,
  onOpenBills,
  onOpenAccount = () => {},
  onOpenTransactions = () => {},
  onOpenGoals = () => {},
}: {
  filters: HomeFilters;
  onFilters: (f: HomeFilters) => void;
  onOpenBills: () => void;
  onOpenAccount?: (accountId: string) => void;
  /** Abre Transações com estes filtros (ex.: tocar em Receitas). */
  onOpenTransactions?: (preset: Partial<TxFilters>) => void;
  onOpenGoals?: () => void;
}) {
  // Janela da Evolução mensal (12 meses até evoEnd): só anda pelas setas ou quando o período filtrado sai dela.
  const [evoEnd, setEvoEnd] = useState(filters.month);
  const [seen, setSeen] = useState(`${periodFrom(filters)}:${filters.month}`);
  const from = periodFrom(filters);
  if (seen !== `${from}:${filters.month}`) {
    setSeen(`${from}:${filters.month}`);
    if (filters.month > evoEnd) setEvoEnd(filters.month);
    else if (from < addMonths(evoEnd, -11)) setEvoEnd(addMonths(from, 11));
  }
  const end = evoEnd;
  const qs = dashboardQs(filters) + (end !== filters.month ? `&evolutionTo=${end}` : '');
  const q = useDashboard(qs);
  const goals = goalsForHome(useGoals().data, filters);
  if (q.isError)
    return (
      <PullToRefresh>
        <p className="p-6 text-center text-sm text-muted">{t('Não foi possível carregar o Início.')}</p>
      </PullToRefresh>
    );
  if (!q.data) return <p className="p-6 text-center text-sm text-muted">{t('Carregando…')}</p>;
  const d = q.data;
  /** Período todo depois do mês atual: só a previsão (sem lançamentos reais para mostrar). */
  const allFuture = d.from > currentMonth();
  const empty =
    !allFuture && !d.spending.totalCents && !d.incomeCents && !d.cards.length && !d.balances.length;

  return (
    <PullToRefresh>
      <div className={cn('flex flex-col gap-3', q.isFetching && 'opacity-80')}>
        <CaptureQueueAlert />
        {d.forecast && d.forecast.months.length > 0 && <Forecast f={d.forecast} />}
        {!allFuture && (
          <Highlight
            d={d}
            filters={filters}
            goal={
              Object.keys(filters.categories).length
                ? undefined
                : goals.find((g) => g.kind === 'spending_total')
            }
            onOpenGoals={onOpenGoals}
            onOpen={() => onOpenTransactions(categoryPreset(filters, d, categoryIds(filters)))}
          />
        )}
        {empty && (
          <p className="px-1 text-sm text-muted">
            {t('Nada por aqui ainda. Importe uma fatura (Excel do Itaú) ou um extrato (OFX) na aba Faturas.')}
          </p>
        )}
        {!allFuture && (
          <Kpis
            d={d}
            onOpenAccount={onOpenAccount}
            onOpenIncome={() => onOpenTransactions(incomePreset(filters, d))}
            incomeGoal={goals.find((g) => g.kind === 'income')}
          />
        )}
        <Evolution
          d={d}
          filters={filters}
          onFilters={onFilters}
          canForward={end < (filters.month > currentMonth() ? filters.month : currentMonth())}
          onShift={(n) => setEvoEnd(addMonths(end, n))}
        />
        <FutureBills d={d} person={filters.person} onOpenBills={onOpenBills} />
        {!allFuture && (
          <ByCategory
            d={d}
            filtered={Object.keys(filters.categories).length > 0}
            onPick={(id) => onFilters({ ...filters, categories: { [id ?? NO_CATEGORY]: [] } })}
            filterIds={categoryIds(filters)}
            onOpen={(ids) => onOpenTransactions(categoryPreset(filters, d, ids))}
            goals={goals.filter((g) => g.kind === 'category' && g.categoryIds.length === 1)}
          />
        )}
        {d.byOrigin.length > 1 && (
          <Card>
            <SectionTitle>{t('Por conta e cartão')}</SectionTitle>
            <BarList
              items={d.byOrigin.map((o) => ({ key: `${o.kind}:${o.id}`, name: o.name, cents: o.cents }))}
            />
          </Card>
        )}
      </div>
    </PullToRefresh>
  );
}

/** Meses futuros: despesas e receitas estimadas, com a origem de cada parte. */
function Forecast({ f }: { f: DashboardForecast }) {
  const sum = (pick: (m: DashboardForecastMonth) => number) => f.months.reduce((a, m) => a + pick(m), 0);
  const total = sum((m) => m.totalCents);
  const income = sum((m) => m.incomeCents);
  const first = f.months[0]!.month;
  const last = f.months.at(-1)!.month;
  const label = first === last ? monthShort(first) : `${monthShort(first)}–${monthShort(last)}`;
  return (
    <Card className="gap-2">
      <SectionTitle right={t('estimativa')}>{t('Previsão · {period}', { period: label })}</SectionTitle>
      <div className="flex flex-col">
        <span className="text-xs text-muted">{t('Despesas previstas')}</span>
        <span className="num font-display text-2xl font-extrabold">{brl(total)}</span>
      </div>
      <div className="flex flex-col gap-1">
        <Line label={t('Parcelas já compradas (cartões)')} cents={sum((m) => m.installmentsCents)} />
        <Line label={t('Demais gastos nos cartões')} cents={sum((m) => m.cardOtherCents)} />
        <Line label={t('Recorrentes nas contas')} cents={sum((m) => m.recurringCents)} />
        <Line
          label={t('Demais gastos nas contas (média de 3 meses)')}
          cents={sum((m) => m.accountOtherCents)}
        />
      </div>
      <div className="flex flex-col gap-1 border-t border-line pt-2">
        <div className="flex justify-between gap-2 text-sm">
          <span className="text-muted">{t('Receitas previstas (média de 3 meses)')}</span>
          <span className="num font-semibold text-rec">{brl(income)}</span>
        </div>
        <div className="flex justify-between gap-2 text-sm">
          <span className="font-semibold">{t('Sobra prevista')}</span>
          <span className={cn('num font-display font-extrabold', income - total < 0 && 'text-desp')}>
            {brl(income - total)}
          </span>
        </div>
      </div>
      {f.recurring.length > 0 && (
        <details className="text-sm">
          <summary className="min-h-9 cursor-pointer py-1 text-xs font-semibold text-muted">
            {t('Recorrentes previstas ({n})', { n: f.recurring.length })}
          </summary>
          <ul className="flex flex-col">
            {f.recurring.map((r) => (
              <li key={r.id} className="flex justify-between gap-2 border-b border-line py-1 last:border-0">
                <span className="flex flex-col">
                  <span>{r.name}</span>
                  <span className="text-[11px] text-muted">
                    {r.dates.map((x) => dayMonth(x)).join(', ')}
                    {r.where && ` · ${r.where}`}
                  </span>
                </span>
                <span className="num">{brl(r.cents)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <span className="text-[11px] text-muted">
        {t(
          'Parcelas são certas; o resto vem das recorrências ativas e das médias recentes. Os lançamentos reais substituem a previsão quando o mês chegar.',
        )}
      </span>
    </Card>
  );
}

function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <h2 className="font-display text-[15px] font-bold">{children}</h2>
      {right && <span className="text-xs text-muted">{right}</span>}
    </div>
  );
}

function Highlight({
  d,
  filters,
  onOpen,
  goal,
  onOpenGoals,
}: {
  d: Dashboard;
  filters: HomeFilters;
  onOpen: () => void;
  goal?: GoalItem;
  onOpenGoals: () => void;
}) {
  const s = d.spending;
  const parts = [
    { label: t('Cartões'), cents: s.cardCents, color: 'bg-pers' },
    { label: t('Dependente'), cents: s.dependentCents, color: 'bg-dep' },
    { label: t('Direto da conta'), cents: s.accountCents, color: 'bg-acct' },
  ].filter((p) => p.cents > 0);
  const single = d.from === d.to;
  const prev = d.previousSpendingCents;
  // Total ou mês anterior negativo (entradas abatendo mais que as saídas): a porcentagem não diz nada.
  const delta = prev > 0 && s.totalCents >= 0 ? Math.round(((s.totalCents - prev) / prev) * 100) : null;
  return (
    <Card>
      <button
        className="flex flex-col items-start gap-1 text-left"
        aria-label={t('Despesas {value}: ver lançamentos', { value: brl(s.totalCents) })}
        onClick={onOpen}
      >
        <span className="flex w-full items-center justify-between text-xs text-muted">
          <span>
            {single ? t('Despesas do mês') : t('Despesas do período')} ·{' '}
            {DASHBOARD_PERSON_LABELS[filters.person]}
            {filters.view === 'statement' && ` · ${t('por fatura')}`}
          </span>
          <ChevronRight size={14} />
        </span>
        <span className="num font-display text-[32px] leading-none font-extrabold text-desp">
          {brl(s.totalCents)}
        </span>
      </button>
      {delta !== null && (
        <span className="text-xs text-muted">
          <span className={cn('font-semibold', delta > 0 ? 'text-desp' : 'text-rec')}>
            {delta > 0 ? '▲' : delta < 0 ? '▼' : '='} {Math.abs(delta)}%
          </span>{' '}
          {single
            ? t('vs mês anterior ({value})', { value: brl(prev) })
            : t('vs período anterior ({value})', { value: brl(prev) })}
        </span>
      )}
      {goal && <GoalHint g={goal} onOpen={onOpenGoals} />}
      {s.totalCents > 0 && (
        <>
          <div
            className="flex h-2.5 overflow-hidden rounded-full bg-chip"
            role="img"
            aria-label={parts.map((p) => `${p.label} ${brl(p.cents)}`).join(', ')}
          >
            {parts.map((p) => (
              <div key={p.label} className={p.color} style={{ width: `${pct(p.cents, s.totalCents)}%` }} />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {parts.map((p) => (
              <span key={p.label} className="flex items-center gap-1.5">
                <span className={cn('size-2 rounded-full', p.color)} />
                {p.label} <span className="num font-semibold">{brl(p.cents)}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

/** Origens do Início: sem filtro de origem e com conta fora do Início, lista as contas que contam e os cartões. */
function homeOrigins(f: HomeFilters, d: Dashboard): Pick<TxFilters, 'accountIds' | 'cardIds'> {
  const hidden = d.balances.some((b) => !b.counted);
  const anyOrigin = !f.accountIds.length && !f.cardIds.length;
  return anyOrigin && hidden
    ? {
        accountIds: d.balances.filter((b) => b.counted).map((b) => b.accountId),
        cardIds: d.cards.map((c) => c.cardId),
      }
    : { accountIds: f.accountIds, cardIds: f.cardIds };
}

/**
 * Lançamentos que compõem o card de Receitas: entradas com tratamento receita, no mês do Início, pelas
 * mesmas origens.
 */
export function incomePreset(f: HomeFilters, d: Dashboard): Partial<TxFilters> {
  return {
    month: f.span === 1 ? f.month : null,
    direction: 'credit',
    treatments: ['income'],
    categoryIds: [],
    ...homeOrigins(f, d),
  };
}

/**
 * Lançamentos de uma categoria do gráfico (ou do total do filtro), compondo o mesmo valor: mesmo mês e
 * mesmas origens do Início, os tratamentos que o gráfico soma (sem transferências etc.) e os estornos, que
 * abatem; do maior valor para o menor. A categoria inclui as subcategorias.
 */
export function categoryPreset(f: HomeFilters, d: Dashboard, ids: string[]): Partial<TxFilters> {
  return {
    month: f.span === 1 ? f.month : null,
    treatments: [...SPENDING_BY_PERSON[f.person]],
    sort: 'amount_desc',
    categoryIds: ids,
    ...homeOrigins(f, d),
  };
}

function Kpis({
  d,
  onOpenAccount,
  onOpenIncome,
  incomeGoal,
}: {
  d: Dashboard;
  onOpenAccount: (accountId: string) => void;
  onOpenIncome: () => void;
  incomeGoal?: GoalItem;
}) {
  const [open, setOpen] = useState(false);
  const [investments, setInvestments] = useState(false);
  const yieldData = useInvestmentYield().data;
  const yieldLine = investmentYieldLine(yieldData);
  const main = d.balances.filter((b) => b.counted && !b.investment);
  const invest = d.balances.filter((b) => b.counted && b.investment);
  // "Exibir no Início" desmarcado: aparece só aqui, sem entrar em nenhuma soma.
  const outside = d.balances.filter((b) => !b.counted);
  // Só contas de investimento no filtro: elas viram o saldo principal.
  const onlyInvest = !main.length && invest.length > 0;
  const shown = onlyInvest ? invest : main;
  const unknown = shown.filter((b) => b.balanceCents == null).length;
  const row = (b: Dashboard['balances'][number]) => (
    <button
      key={b.accountId}
      onClick={() => onOpenAccount(b.accountId)}
      aria-label={t('{name}: abrir conta', { name: b.name })}
      className="flex min-h-11 w-full items-center justify-between gap-2 border-b border-line text-left last:border-0"
    >
      <span className="flex flex-col">
        <span className="text-sm">
          {b.name}
          {b.institution && !normalize(b.name).includes(normalize(b.institution)) && (
            <span className="text-muted"> · {b.institution}</span>
          )}
        </span>
        <span
          aria-hidden="true"
          className="mt-0.5 h-0.5 w-8 rounded-full"
          style={{ backgroundColor: bankColor(b.institution ?? b.name) }}
        />
        <span className="text-[11px] text-muted">
          {b.balanceCents == null
            ? t('Importe um extrato OFX ou informe o saldo inicial')
            : b.asOfDate && t('em {date}', { date: dayMonth(b.asOfDate) }) + balanceSourceHint(b)}
        </span>
      </span>
      <span className="flex items-center gap-1">
        <span className={cn('num text-sm font-semibold', (b.balanceCents ?? 0) < 0 && 'text-desp')}>
          {b.balanceCents == null ? '—' : brl(b.balanceCents)}
        </span>
        <ChevronRight size={14} className="text-muted" />
      </span>
    </button>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2.5">
        <button
          className="flex flex-col items-start gap-0 rounded-2xl border border-line bg-panel px-3 py-2 text-left"
          aria-label={t('Receitas {value}: ver lançamentos', { value: brl(d.incomeCents) })}
          onClick={onOpenIncome}
        >
          <span className="flex w-full items-center justify-between text-[11px] text-muted">
            {t('Receitas')} <ChevronRight size={12} />
          </span>
          <span className="num font-display text-base font-extrabold text-rec">{brl(d.incomeCents)}</span>
          {incomeGoal && <GoalHint g={incomeGoal} compact />}
        </button>
        <button
          className="flex flex-col items-start gap-0 rounded-2xl border border-line bg-panel px-3 py-2 text-left disabled:cursor-default"
          onClick={() => setOpen(!open)}
          disabled={!d.balances.length}
          aria-expanded={d.balances.length ? open : undefined}
        >
          <span className="flex w-full items-center justify-between gap-1 text-[11px] text-muted">
            <span className="truncate">
              {onlyInvest ? t('Investimentos') : t('Saldo em contas')}
              {!d.balances.length
                ? ` · ${t('só cartões no filtro')}`
                : unknown > 0 && ` · ${t('{n} sem saldo', { n: unknown })}`}
            </span>
            {d.balances.length > 0 && (open ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
          </span>
          <span className="num font-display text-base font-extrabold">
            {!d.balances.length ? '—' : brl(onlyInvest ? d.investmentTotalCents : d.balanceTotalCents)}
          </span>
        </button>
      </div>
      {yieldLine && (
        <button
          onClick={() => setInvestments(true)}
          className="flex min-h-11 items-center justify-between gap-2 rounded-2xl border border-line bg-panel px-3 text-left text-xs"
        >
          <span className="text-muted">{t('Investimentos rendem')}</span>
          <span className="flex items-center gap-1">
            <span
              className={cn(
                'num font-semibold',
                (yieldData?.month?.yieldCents ?? 0) < 0 ? 'text-desp' : 'text-rec',
              )}
            >
              {yieldLine}
            </span>
            <ChevronRight size={14} className="text-muted" />
          </span>
        </button>
      )}
      {investments && <InvestmentsSheet onClose={() => setInvestments(false)} />}
      {open && (
        <Card className="gap-0 py-1.5">
          {shown.map(row)}
          {!onlyInvest && invest.length > 0 && (
            <>
              <div className="mt-2 flex items-center justify-between border-b border-line pb-1 text-xs text-muted">
                <span className="font-semibold">{t('Investimentos')}</span>
                <span className="num font-semibold">{brl(d.investmentTotalCents)}</span>
              </div>
              {invest.map(row)}
            </>
          )}
          {outside.length > 0 && (
            <>
              <div className="mt-2 flex items-center justify-between border-b border-line pb-1 text-xs text-muted">
                <span className="font-semibold">{t('Fora do Início')}</span>
                <span>{t('não entram nos totais')}</span>
              </div>
              {outside.map(row)}
            </>
          )}
          {(invest.length > 0 || outside.length > 0) && d.balances.length > 1 && (
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-1.5 text-sm">
              <span className="flex flex-col">
                <span className="font-semibold">{t('Patrimônio total')}</span>
                <span className="text-[11px] text-muted">
                  {outside.length
                    ? t('todas as contas, inclusive as fora do Início')
                    : t('contas + investimentos')}
                </span>
              </span>
              <span className="num font-display font-extrabold">
                {brl(d.balances.reduce((sum, b) => sum + (b.balanceCents ?? 0), 0))}
              </span>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

function Evolution({
  d,
  filters,
  onFilters,
  canForward,
  onShift,
}: {
  d: Dashboard;
  filters: HomeFilters;
  onFilters: (f: HomeFilters) => void;
  canForward: boolean;
  onShift: (months: number) => void;
}) {
  const months = d.evolution;
  const withData = months.filter((m) => m.spendingCents > 0 && !m.estimated);
  const max = Math.max(...months.map((m) => m.spendingCents));
  const avg = withData.length
    ? Math.round(withData.reduce((a, m) => a + m.spendingCents, 0) / withData.length)
    : 0;
  const last = months.at(-1)!;
  const before = months.at(-2);
  const delta =
    before && before.spendingCents > 0 && last.spendingCents >= 0
      ? Math.round(((last.spendingCents - before.spendingCents) / before.spendingCents) * 100)
      : null;
  const inPeriod = (m: string) => m >= d.from && m <= d.to;
  return (
    <Card>
      <SectionTitle right={t('média {value}', { value: brl(avg) })}>{t('Evolução mensal')}</SectionTitle>
      <div className="flex items-center gap-0.5">
        <button
          aria-label={t('Meses anteriores')}
          onClick={() => onShift(-1)}
          className="grid h-28 w-5 shrink-0 place-items-center rounded text-muted hover:bg-chip hover:text-fg"
        >
          <ChevronLeft className="size-4" />
        </button>
        <div className="flex h-28 flex-1 items-end gap-1" role="group" aria-label={t('Despesas por mês')}>
          {months.map((m) => (
            <button
              key={m.month}
              aria-label={t(
                m.estimated ? '{month}: {value} previsto. Ver este mês' : '{month}: {value}. Ver este mês',
                {
                  month: monthShort(m.month),
                  value: brl(m.spendingCents),
                },
              )}
              aria-pressed={filters.span === 1 && filters.month === m.month}
              title={`${monthShort(m.month)}: ${brl(m.spendingCents)}`}
              onClick={() => onFilters({ ...filters, month: m.month, span: 1 })}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1"
            >
              <div
                className={cn(
                  'w-full rounded-t-[4px]',
                  m.estimated
                    ? cn(
                        'border border-dashed border-brand',
                        inPeriod(m.month) ? 'bg-brand/40' : 'bg-brand/10',
                      )
                    : inPeriod(m.month)
                      ? 'bg-brand'
                      : 'bg-brand/35',
                )}
                style={{ height: `${max ? Math.max(2, (m.spendingCents / max) * 100) : 0}%` }}
              />
              <span className="text-[9px] text-muted">{shortMonth(m.month)}</span>
            </button>
          ))}
        </div>
        <button
          aria-label={t('Meses seguintes')}
          disabled={!canForward}
          onClick={() => onShift(1)}
          className="grid h-28 w-5 shrink-0 place-items-center rounded text-muted hover:bg-chip hover:text-fg disabled:opacity-30"
        >
          <ChevronRight className="size-4" />
        </button>
      </div>
      <span className="text-xs text-muted">
        {monthShort(last.month)}: <b className="num text-fg">{brl(last.spendingCents)}</b>
        {delta !== null && (
          <>
            {' '}
            ·{' '}
            <span className={cn('font-semibold', delta > 0 ? 'text-desp' : 'text-rec')}>
              {delta > 0 ? '+' : ''}
              {delta}%
            </span>{' '}
            {t('vs {month}', { month: monthShort(before!.month) })}
          </>
        )}
        {Object.keys(filters.categories).length > 0 && ` · ${t('só as categorias do filtro')}`}
      </span>
    </Card>
  );
}

function FutureBills({
  d,
  person,
  onOpenBills,
}: {
  d: Dashboard;
  person: DashboardPerson;
  onOpenBills: () => void;
}) {
  const [plans, setPlans] = useState(false);
  /** Só as parcelas já compradas, sem a estimativa dos demais gastos. */
  const [onlyInst, setOnlyInst] = useState(false);
  const total = (m: { installmentsCents: number; otherCents: number }) =>
    m.installmentsCents + (onlyInst ? 0 : m.otherCents);
  if (!d.cards.length) return null;
  const max = Math.max(1, ...d.future.map(total));
  const sixMonths = d.future.reduce((a, m) => a + total(m), 0);
  const debt = d.future.reduce((a, m) => a + m.installmentsCents, 0) + d.futureInstallmentsAfterCents;
  const lastMonth = d.future.at(-1)?.month;
  return (
    <Card>
      <SectionTitle right={`${t('previsão')} · ${DASHBOARD_PERSON_LABELS[person]}`}>
        {t('Futuras faturas')}
      </SectionTitle>
      <Segmented
        label={t('Barras')}
        value={onlyInst ? 'inst' : 'all'}
        options={[
          ['all', t('Com estimativa')],
          ['inst', t('Só parcelas')],
        ]}
        onChange={(v) => setOnlyInst(v === 'inst')}
      />
      <div className="flex h-32 items-end gap-2" role="list" aria-label={t('Previsão das próximas faturas')}>
        {d.future.map((m) => (
          <div
            key={m.month}
            role="listitem"
            aria-label={t('{month}: {value}, parcelas {installments}', {
              month: monthShort(m.month),
              value: brl(total(m)),
              installments: brl(m.installmentsCents),
            })}
            className="flex h-full flex-1 flex-col items-center justify-end gap-1"
          >
            <span className="num text-[9px] text-muted">{brl(total(m)).replace('R$ ', '')}</span>
            <div className="flex w-full flex-col justify-end" style={{ height: `${(total(m) / max) * 78}%` }}>
              {!onlyInst && (
                <div
                  className="w-full rounded-t-[4px] bg-rec"
                  style={{ height: `${total(m) ? (m.otherCents / total(m)) * 100 : 0}%` }}
                />
              )}
              <div
                className={cn('w-full bg-gold', (onlyInst || !m.otherCents) && 'rounded-t-[4px]')}
                style={{ height: `${total(m) ? (m.installmentsCents / total(m)) * 100 : 0}%` }}
              />
            </div>
            <span className="text-[10px] text-muted">{shortMonth(m.month)}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        {!onlyInst && <Line label={t('Total previsto nestes 6 meses')} cents={sixMonths} strong />}
        <Line label={t('Dívida em parcelas já compradas')} cents={debt} strong />
        {d.futureInstallmentsAfterCents > 0 && lastMonth && (
          <span className="text-[11px] text-muted">
            {t('Inclui {value} de parcelas depois de {month}.', {
              value: brl(d.futureInstallmentsAfterCents),
              month: monthShort(lastMonth),
            })}
          </span>
        )}
      </div>
      <div className="flex gap-3 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-gold" /> {t('Parcelas já compradas')}
        </span>
        {!onlyInst && (
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-rec" /> {t('Demais gastos (estimativa)')}
          </span>
        )}
      </div>
      <div className="-mx-3.5 flex flex-col border-t border-line">
        {d.cards.map((c) => (
          <CardRow key={c.cardId} c={c} person={person} onOpenBills={onOpenBills} />
        ))}
      </div>
      <Button variant="secondary" onClick={() => setPlans(true)}>
        {t('Compras parceladas')}
      </Button>
      {plans && <InstallmentsSheet onClose={() => setPlans(false)} />}
    </Card>
  );
}

function Line({ label, cents, strong }: { label: string; cents: number; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <span className={cn('num', strong && 'font-semibold')}>{brl(cents)}</span>
    </div>
  );
}

/** Parte da previsão (ou da fatura) que cabe à pessoa do filtro do Início. */
const forPerson = (s: DashboardStatementSplit, p: DashboardPerson) =>
  p === 'holder' ? s.holderCents : p === 'dependent' ? s.dependentCents : s.holderCents + s.dependentCents;

/**
 * Linha recolhida por cartão: previsão da aberta (da pessoa do filtro) e vencimento; aberta, a composição
 * e a última fatura.
 */
function CardRow({
  c,
  person,
  onOpenBills,
}: {
  c: DashboardCard;
  person: DashboardPerson;
  onOpenBills: () => void;
}) {
  const [open, setOpen] = useState(false);
  const o = c.open;
  const last = c.lastClosed;
  return (
    <div className="border-b border-line px-3.5 last:border-0">
      <button
        className="flex min-h-12 w-full items-center justify-between gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">
            {c.name} •{c.last4}
          </span>
          <span className="text-[11px] text-muted">
            {o
              ? t('Fatura de {month}', { month: monthShort(o.referenceMonth) }) +
                (o.dueDate ? ` · ${t('vence {date}', { date: dayMonth(o.dueDate) })}` : '')
              : t('Sem fatura aberta')}
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          {o && (
            <span
              className="num text-sm font-bold"
              aria-label={`${t('Previsão')} · ${DASHBOARD_PERSON_LABELS[person]}: ${brl(forPerson(o.forecast, person))}`}
            >
              {brl(forPerson(o.forecast, person))}
            </span>
          )}
          {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-1 pb-3">
          {o && (
            <>
              <Line label={t('Já lançado na fatura aberta')} cents={o.postedCents} />
              <Line label={t('Parcelas incluídas')} cents={o.installmentsCents} />
              <Line label={t('Estimativa até o fechamento')} cents={o.estimateRemainingCents} />
              <Line label={t('Previsão · titular')} cents={o.forecast.holderCents} strong />
              {o.forecast.dependentCents > 0 && (
                <Line label={t('Previsão · dependente')} cents={o.forecast.dependentCents} strong />
              )}
              {o.forecast.othersCents > 0 && (
                <Line label={t('De terceiros (fora da sua conta)')} cents={o.forecast.othersCents} />
              )}
              {o.closingDate && (
                <span className="text-[11px] text-muted">
                  {t('Fecha em {date}', { date: dayMonth(o.closingDate) })}
                </span>
              )}
            </>
          )}
          {last && (
            <div className="mt-1.5 flex flex-col gap-1 border-t border-line pt-1.5">
              <span className="text-xs font-semibold">
                {t('Última fatura')} · {monthShort(last.referenceMonth)} ·{' '}
                {STATEMENT_STATUS_LABELS[last.status as keyof typeof STATEMENT_STATUS_LABELS] ?? last.status}
              </span>
              <Line label={t('Total')} cents={last.totalCents} strong />
              <Line label={t('Titular')} cents={last.holderCents} />
              {last.dependentCents > 0 && <Line label={t('Dependente')} cents={last.dependentCents} />}
              {last.othersCents > 0 && <Line label={t('De terceiros')} cents={last.othersCents} />}
              {last.chargesCents > 0 && <Line label={t('Encargos')} cents={last.chargesCents} />}
            </div>
          )}
          <Button variant="ghost" className="min-h-9 self-start px-0 text-sm" onClick={onOpenBills}>
            {t('Ver faturas')}
          </Button>
        </div>
      )}
    </div>
  );
}

function BarList({
  items,
  onPick,
  pickLabel,
}: {
  items: { key: string; name: string; cents: number; extra?: ReactNode }[];
  onPick?: (key: string) => void;
  /** Rótulo acessível de cada linha tocável (em português, com {name}; traduzido aqui). */
  pickLabel?: string;
}) {
  const sum = items.reduce((a, i) => a + Math.max(0, i.cents), 0);
  const max = Math.max(1, ...items.map((i) => i.cents));
  return (
    <ul className="flex flex-col gap-2">
      {items.map((i) => {
        const body = (
          <>
            <span className="flex justify-between gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{i.name}</span>
                {i.extra}
              </span>
              <span className="num shrink-0">
                {brl(i.cents)} <span className="text-xs text-muted">{pct(i.cents, sum)}%</span>
              </span>
            </span>
            <span className="block h-1.5 overflow-hidden rounded-full bg-chip">
              <span
                className="block h-full rounded-full bg-brand"
                style={{ width: `${Math.max(0, (i.cents / max) * 100)}%` }}
              />
            </span>
          </>
        );
        return (
          <li key={i.key}>
            {onPick ? (
              <button
                className="flex w-full flex-col gap-1 text-left"
                onClick={() => onPick(i.key)}
                aria-label={t(pickLabel ?? 'Filtrar por {name}', { name: i.name })}
              >
                {body}
              </button>
            ) : (
              <div className="flex flex-col gap-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Despesas por categoria. Sem filtro, tocar numa categoria abre as subcategorias (filtro do Início); já
 * filtrado, mostra o total da categoria e cada linha (ou o total) abre a aba Transações com aquela categoria.
 */
function ByCategory({
  d,
  filtered,
  onPick,
  onOpen,
  filterIds,
  goals,
}: {
  d: Dashboard;
  filtered: boolean;
  /** Metas de uma categoria só: indicador na linha da categoria. */
  goals: GoalItem[];
  /** Categorias do filtro do Início (o total abre todas, com as subcategorias). */
  filterIds: string[];
  onPick: (id: string | null) => void;
  onOpen: (categoryIds: string[]) => void;
}) {
  if (!d.byCategory.length) return null;
  const total = d.byCategory.reduce((a, c) => a + c.cents, 0);
  return (
    <Card>
      <SectionTitle right={filtered ? t('toque para ver os lançamentos') : t('toque para filtrar')}>
        {t('Despesas por categoria')}
      </SectionTitle>
      {filtered && (
        <button
          className="flex items-baseline justify-between gap-2 rounded-lg border-b border-line pb-2 text-left"
          aria-label={t('Ver os lançamentos do total: {value}', { value: brl(total) })}
          onClick={() => onOpen(filterIds)}
        >
          <span className="text-sm font-semibold">{t('Total')}</span>
          <span className="num font-display text-[15px] font-bold">{brl(total)}</span>
        </button>
      )}
      <BarList
        items={d.byCategory.map((c) => {
          const g = goals.find((x) => x.categoryIds[0] === c.id);
          return {
            key: c.id ?? NO_CATEGORY,
            name: c.name,
            cents: c.cents,
            extra: g && <GoalHint g={g} compact />,
          };
        })}
        onPick={(key) => (filtered ? onOpen([key]) : onPick(key === NO_CATEGORY ? null : key))}
        pickLabel={filtered ? 'Ver os lançamentos de {name}' : 'Filtrar por {name}'}
      />
    </Card>
  );
}

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Cor do banco, discreta (sublinhado da conta no saldo): laranja do Itaú, roxo do Nubank. */
function bankColor(name: string): string {
  const n = normalize(name);
  if (n.includes('itau')) return '#EC7000';
  if (n.includes('nubank') || /\bnu\b/.test(n)) return '#820AD1';
  return 'transparent';
}
