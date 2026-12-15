/**
 * Competência e parcelas (documento interno 2.4.2 e 2.7). Projeções não são transações: são calculadas na
 * leitura e somem quando a linha real chega.
 */
import { addMonths, addMonthsToDate, monthOf, type LocalDate, type YearMonth } from './dates';
import { cents, type Cents } from './money';

/** Compra à vista = data da compra; parcela n = data da compra + (n − 1) meses. */
export function competenceDate(purchaseDate: LocalDate, installmentNumber = 1): LocalDate {
  if (!Number.isInteger(installmentNumber) || installmentNumber < 1) {
    throw new RangeError('número da parcela deve ser inteiro ≥ 1');
  }
  return addMonthsToDate(purchaseDate, installmentNumber - 1);
}

/** Reconhece "PARC 03/05", "03/05", "Parcela 3 de 5" no fim da descrição. */
export function parseInstallmentMarker(description: string): { number: number; total: number } | null {
  const m =
    /(?:parc(?:ela)?\.?\s*)?(\d{1,2})\s*(?:\/|\bde\b)\s*(\d{1,2})\s*$/i.exec(description.trim()) ?? null;
  if (!m) return null;
  const number = Number(m[1]);
  const total = Number(m[2]);
  if (number < 1 || total < 2 || number > total || total > 48) return null;
  return { number, total };
}

/** Divide um total em N parcelas; a diferença de centavos fica na primeira (padrão dos emissores). */
export function splitInstallments(total: Cents, count: number): Cents[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('quantidade de parcelas inválida');
  const base = Math.floor(total / count);
  const rest = total - base * count;
  return Array.from({ length: count }, (_, i) => cents(i === 0 ? base + rest : base));
}

export interface InstallmentGroupInput {
  purchaseDate: LocalDate;
  installmentAmount: Cents;
  total: number;
  /** Fatura em que caiu a parcela `knownNumber`. */
  knownNumber: number;
  knownStatementMonth: YearMonth;
  /** Grupo encerrado por estorno: não projeta mais nada. */
  cancelled?: boolean;
}

export interface ProjectedInstallment {
  number: number;
  statementMonth: YearMonth;
  competenceMonth: YearMonth;
  amount: Cents;
}

/** Parcelas futuras (knownNumber + 1 … total), uma por fatura seguinte. */
export function projectInstallments(g: InstallmentGroupInput): ProjectedInstallment[] {
  if (g.cancelled) return [];
  const out: ProjectedInstallment[] = [];
  for (let n = g.knownNumber + 1; n <= g.total; n++) {
    out.push({
      number: n,
      statementMonth: addMonths(g.knownStatementMonth, n - g.knownNumber),
      competenceMonth: monthOf(competenceDate(g.purchaseDate, n)),
      amount: g.installmentAmount,
    });
  }
  return out;
}
