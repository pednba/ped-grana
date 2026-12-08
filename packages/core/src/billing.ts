/**
 * Ciclo de fatura (documento interno 2.4.2). A regra do cartão só serve para prever; datas reais vindas da
 * importação sempre substituem a previsão.
 *
 * Convenção: a fatura do mês M vence no dia `dueDay` de M (ou no próximo dia útil) e fecha
 * `closingDaysBeforeDue` dias antes do vencimento nominal. Uma compra entra na fatura M quando
 * fechamento(M−1) ≤ data < fechamento(M): quem compra no dia do fechamento já cai na fatura seguinte,
 * por isso o fechamento é o "melhor dia de compra".
 */
import {
  addDays,
  addMonths,
  daysInMonth,
  diffDays,
  makeDate,
  monthOf,
  nextBusinessDay,
  type LocalDate,
  type YearMonth,
} from './dates';

export interface CardCycleRule {
  /** Dia nominal de vencimento (1–31; limitado ao fim do mês). */
  dueDay: number;
  /** Dias entre o fechamento e o vencimento nominal (Itaú: em geral 7 a 10). */
  closingDaysBeforeDue: number;
}

/** Datas reais conhecidas de uma fatura (vindas da importação). */
export interface KnownStatement {
  referenceMonth: YearMonth;
  closingDate?: LocalDate | null;
  dueDate?: LocalDate | null;
}

export interface StatementDates {
  referenceMonth: YearMonth;
  closingDate: LocalDate;
  dueDate: LocalDate;
  /** true quando a data veio da regra e não de uma fatura importada. */
  closingPredicted: boolean;
  duePredicted: boolean;
}

export function validateRule(rule: CardCycleRule): void {
  if (!Number.isInteger(rule.dueDay) || rule.dueDay < 1 || rule.dueDay > 31) {
    throw new RangeError('dia de vencimento deve estar entre 1 e 31');
  }
  if (
    !Number.isInteger(rule.closingDaysBeforeDue) ||
    rule.closingDaysBeforeDue < 1 ||
    rule.closingDaysBeforeDue > 25
  ) {
    throw new RangeError('dias entre fechamento e vencimento devem estar entre 1 e 25');
  }
}

function nominalDue(month: YearMonth, rule: CardCycleRule): LocalDate {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return makeDate(y, m, Math.min(rule.dueDay, daysInMonth(y, m)));
}

export function statementDates(
  month: YearMonth,
  rule: CardCycleRule,
  known: readonly KnownStatement[] = [],
): StatementDates {
  const real = known.find((k) => k.referenceMonth === month);
  const nominal = nominalDue(month, rule);
  return {
    referenceMonth: month,
    closingDate: real?.closingDate ?? addDays(nominal, -rule.closingDaysBeforeDue),
    dueDate: real?.dueDate ?? nextBusinessDay(nominal),
    closingPredicted: !real?.closingDate,
    duePredicted: !real?.dueDate,
  };
}

export interface StatementAssignment {
  referenceMonth: YearMonth;
  /**
   * "Fatura provável" (2.4.2): a compra está perto de um fechamento ainda previsto e pode cair na fatura
   * vizinha. Some quando a fatura real é importada.
   */
  uncertain: boolean;
}

/** Em qual fatura uma compra deve entrar. `margin` = dias de incerteza em torno do fechamento previsto. */
export function statementForPurchase(
  date: LocalDate,
  rule: CardCycleRule,
  known: readonly KnownStatement[] = [],
  margin = 2,
): StatementAssignment {
  validateRule(rule);
  let month = addMonths(monthOf(date), -1);
  for (let i = 0; i < 4; i++, month = addMonths(month, 1)) {
    const cur = statementDates(month, rule, known);
    if (date < cur.closingDate) {
      const prev = statementDates(addMonths(month, -1), rule, known);
      const nearNext = cur.closingPredicted && diffDays(date, cur.closingDate) <= margin;
      const nearPrev = prev.closingPredicted && diffDays(prev.closingDate, date) < margin;
      return { referenceMonth: month, uncertain: nearNext || nearPrev };
    }
  }
  /* istanbul ignore next -- inalcançável com a regra validada */
  throw new Error('não foi possível determinar a fatura');
}

/**
 * Melhor dia de compra a partir de `from`: o próximo fechamento (inclusive hoje), que dá o maior prazo até
 * pagar. Retorna também o vencimento da fatura em que essa compra cai.
 */
export function bestPurchaseDay(
  from: LocalDate,
  rule: CardCycleRule,
  known: readonly KnownStatement[] = [],
): { date: LocalDate; dueDate: LocalDate; daysToPay: number } {
  validateRule(rule);
  let month = addMonths(monthOf(from), -1);
  for (;;) {
    const s = statementDates(month, rule, known);
    if (s.closingDate >= from) {
      const next = statementDates(addMonths(month, 1), rule, known);
      return { date: s.closingDate, dueDate: next.dueDate, daysToPay: diffDays(s.closingDate, next.dueDate) };
    }
    month = addMonths(month, 1);
  }
}
