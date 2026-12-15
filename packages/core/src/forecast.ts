/**
 * Previsão de faturas (documento interno 2.7): parcelas já compradas mais uma estimativa dos demais gastos.
 * A estimativa é a média dos "demais gastos" (fatura sem parcelas) das últimas faturas fechadas; na fatura
 * aberta, o que já foi lançado conta e a estimativa só completa o que falta.
 */
import { cents, type Cents } from './money';

/** Quantas faturas fechadas entram na média. */
export const FORECAST_HISTORY = 3;

/** Média arredondada das últimas `FORECAST_HISTORY` faturas (mais recente por último); nada = 0. */
export function estimateOther(history: readonly number[]): Cents {
  const last = history.slice(-FORECAST_HISTORY);
  if (!last.length) return cents(0);
  return cents(Math.round(last.reduce((a, b) => a + b, 0) / last.length));
}

export interface OpenStatementInput {
  /** Já lançado na fatura (sem pagamentos). */
  postedCents: number;
  /** Parte do lançado que é parcela. */
  postedInstallmentsCents: number;
  /** Parcelas projetadas para esta fatura que ainda não apareceram. */
  pendingInstallmentsCents: number;
  /** Estimativa dos demais gastos de uma fatura inteira. */
  otherEstimateCents: number;
}

export interface OpenStatementForecast {
  forecastCents: Cents;
  /** Parcelas (lançadas + projetadas). */
  installmentsCents: Cents;
  /** Quanto da estimativa ainda falta até o fechamento. */
  estimateRemainingCents: Cents;
}

export function forecastOpenStatement(i: OpenStatementInput): OpenStatementForecast {
  const postedOther = i.postedCents - i.postedInstallmentsCents;
  const remaining = Math.max(0, i.otherEstimateCents - postedOther);
  return {
    forecastCents: cents(i.postedCents + i.pendingInstallmentsCents + remaining),
    installmentsCents: cents(i.postedInstallmentsCents + i.pendingInstallmentsCents),
    estimateRemainingCents: cents(remaining),
  };
}

/** Meses de `from` a `to`, inclusive ("YYYY-MM"). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    if (out.length > 600) throw new RangeError('período longo demais');
  }
  return out;
}
