/**
 * Tratamento orçamentário e indicadores (documento interno 2.3): definição única, usada pela API e testada.
 */
import { monthOf, type LocalDate, type YearMonth } from './dates';
import { cents, type Cents } from './money';

export const TREATMENTS = [
  'personal',
  'dependent',
  'third_party',
  'reimbursable',
  'transfer',
  'excluded',
  'investment',
  'income',
] as const;
export type Treatment = (typeof TREATMENTS)[number];

/** `kind` é ortogonal ao `treatment` (2.3, 2.4.4). */
export const KINDS = [
  'purchase',
  'installment',
  'installment_rounding',
  'refund',
  'partial_refund',
  'iof',
  'iof_refund',
  'fee',
  'interest',
  'annual_fee',
  'card_payment',
  'bill_payment',
  'pix_out',
  'pix_in',
  'pix_refund',
  'transfer_out',
  'transfer_in',
  'debit',
  'tariff',
  'tax',
  'salary',
  'investment_yield',
  'investment_contribution',
  'investment_redemption',
  'cashback',
  'credit_adjustment',
  'other',
] as const;
export type Kind = (typeof KINDS)[number];

export type Direction = 'debit' | 'credit';

/** Regra de sistema fixa (2.3): pagamento de fatura nunca é despesa. */
export function systemTreatment(kind: string): Treatment | null {
  return kind === 'card_payment' ? 'transfer' : null;
}

export interface LedgerTx {
  kind: string;
  direction: Direction;
  amountCents: number;
  treatment: Treatment;
  competenceDate: LocalDate;
  categoryId?: string | null;
}

/** Débito soma, crédito abate. */
export function signed(tx: Pick<LedgerTx, 'direction' | 'amountCents'>): number {
  if (!Number.isSafeInteger(tx.amountCents) || tx.amountCents < 0) {
    throw new RangeError('amount_cents deve ser inteiro ≥ 0; o sinal vem de direction');
  }
  return tx.direction === 'debit' ? tx.amountCents : -tx.amountCents;
}

export interface Indicators {
  /** Σ débitos − Σ estornos com treatment = personal. */
  personal: Cents;
  dependent: Cents;
  /** third_party + reimbursable + excluded */
  excluded: Cents;
  /** Parte de `excluded` que é "a receber". */
  receivable: Cents;
  /** Aportes − resgates. */
  investment: Cents;
  /** Créditos − débitos com treatment = income. */
  income: Cents;
  /** Movimento líquido de transferências (pagamento de fatura, entre contas); não é despesa. */
  transfer: Cents;
}

export function computeIndicators(txs: Iterable<LedgerTx>): Indicators {
  const acc: Record<Treatment, number> = {
    personal: 0,
    dependent: 0,
    third_party: 0,
    reimbursable: 0,
    transfer: 0,
    excluded: 0,
    investment: 0,
    income: 0,
  };
  for (const tx of txs) {
    const t = systemTreatment(tx.kind) ?? tx.treatment;
    acc[t] += signed(tx);
  }
  return {
    personal: cents(acc.personal),
    dependent: cents(acc.dependent),
    excluded: cents(acc.third_party + acc.reimbursable + acc.excluded),
    receivable: cents(acc.reimbursable),
    investment: cents(acc.investment),
    income: cents(-acc.income),
    transfer: cents(acc.transfer),
  };
}

/** Indicadores por mês de competência ("o que gastei em novembro"). */
export function indicatorsByMonth(txs: Iterable<LedgerTx>): Map<YearMonth, Indicators> {
  const groups = new Map<YearMonth, LedgerTx[]>();
  for (const tx of txs) {
    const m = monthOf(tx.competenceDate);
    const g = groups.get(m);
    if (g) g.push(tx);
    else groups.set(m, [tx]);
  }
  return new Map(
    [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([m, g]) => [m, computeIndicators(g)]),
  );
}

/** Despesa por categoria para os tratamentos pedidos (padrão: pessoal). Sem categoria = chave null. */
export function spendingByCategory(
  txs: Iterable<LedgerTx>,
  treatments: readonly Treatment[] = ['personal'],
): Map<string | null, Cents> {
  const out = new Map<string | null, number>();
  for (const tx of txs) {
    const t = systemTreatment(tx.kind) ?? tx.treatment;
    if (!treatments.includes(t)) continue;
    const k = tx.categoryId ?? null;
    out.set(k, (out.get(k) ?? 0) + signed(tx));
  }
  return new Map([...out].map(([k, v]) => [k, cents(v)]));
}

/**
 * Total da fatura (2.3): Σ de todos os lançamentos exceto pagamentos. Deve bater com o total impresso pelo
 * banco (2.4.4: 31/31 faturas reais conferem).
 */
export function statementTotal(txs: Iterable<Pick<LedgerTx, 'kind' | 'direction' | 'amountCents'>>): Cents {
  let total = 0;
  for (const tx of txs) if (tx.kind !== 'card_payment') total += signed(tx);
  return cents(total);
}

export function statementIntegrity(
  txs: Iterable<Pick<LedgerTx, 'kind' | 'direction' | 'amountCents'>>,
  bankTotalCents: number | null | undefined,
): { computed: Cents; integrity: 'ok' | 'mismatch' | 'unknown'; difference: Cents } {
  const computed = statementTotal(txs);
  if (bankTotalCents == null) return { computed, integrity: 'unknown', difference: cents(0) };
  const difference = cents(computed - bankTotalCents);
  return { computed, integrity: difference === 0 ? 'ok' : 'mismatch', difference };
}

export type RefundAttribution = 'original_competence' | 'refund_date';

/**
 * Competência de um estorno (2.4.4): vinculado e no modo padrão, abate no mês da compra original; senão,
 * no mês do próprio crédito.
 */
export function refundCompetence(
  refundDate: LocalDate,
  original: { competenceDate: LocalDate } | null | undefined,
  mode: RefundAttribution = 'original_competence',
): LocalDate {
  return mode === 'original_competence' && original ? original.competenceDate : refundDate;
}
