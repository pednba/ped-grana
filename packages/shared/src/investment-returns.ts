/** Histórico de rentabilidade do Itaú (#25), com o fechamento de cada mês conferido contra a leitura diária. */

export type ReturnCheck =
  /** Estimativa do app bate com o número oficial. */
  | 'ok'
  /** Estimativa difere do oficial além da tolerância. */
  | 'diff'
  /** Não há leituras diárias que cubram o mês. */
  | 'none'
  /** Mês corrente: o banco ainda não fechou. */
  | 'partial';

export interface InvestmentReturnMonth {
  /** AAAA-MM. */
  month: string;
  effectivePct: number | null;
  adjustedPct: number | null;
  cdiPct: number | null;
  dollarPct: number | null;
  ibovespaPct: number | null;
  inflationPct: number | null;
  savingsPct: number | null;
  /** Efetiva ÷ CDI, em %. */
  pctOfCdi: number | null;
  yieldCents: number | null;
  grossCents: number | null;
  netCents: number | null;
  /** AAAA-MM-DD até onde o banco calculou; só no mês corrente. */
  partialUntil: string | null;
  /** Rendimento estimado pelo app (variação da leitura diária − aportes e resgates). */
  estimatedYieldCents: number | null;
  /** Estimado − oficial. */
  diffCents: number | null;
  check: ReturnCheck;
}

export interface InvestmentReturns {
  months: InvestmentReturnMonth[];
}

export interface InvestmentReturnsImport {
  months: number;
  created: number;
  updated: number;
  partialUntil: string | null;
}
