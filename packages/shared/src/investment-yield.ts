/**
 * Rendimento dos investimentos (#22): valor atual, quanto rendeu e a evolução separando aporte e rendimento.
 *
 * Rendimento = variação do valor − aportes + resgates. Só o total tem essa conta: aportes e resgates não são
 * ligados a uma aplicação, então por aplicação vai só a variação do valor.
 */

/** Um período (mês, 12 meses, desde o início da leitura) do total investido. */
export interface InvestmentPeriod {
  /** Dia da leitura em que o período começa (pode ser mais recente que o pedido, se o histórico é curto). */
  fromDate: string;
  startCents: number;
  endCents: number;
  /** Aportes menos resgates no período (lançamentos das contas de investimento e do Itaú marcados como aporte/resgate). */
  flowCents: number;
  /** Variação do valor menos o fluxo. */
  yieldCents: number;
  /** Rendimento sobre o valor inicial, em %; null quando o valor inicial é zero. */
  yieldPct: number | null;
  /** O histórico não alcança o início pedido (ex.: 12 meses com 2 meses de leitura). */
  shortHistory: boolean;
}

export interface InvestmentItemChange {
  /** Valor na leitura inicial do período; null se a aplicação é mais nova que o período. */
  startCents: number | null;
  changeCents: number;
  /** Variação sobre o valor inicial, em %; null sem valor inicial. */
  changePct: number | null;
}

export interface InvestmentItem {
  product: string;
  cents: number;
  accountId: string | null;
  month: InvestmentItemChange;
  year: InvestmentItemChange;
  since: InvestmentItemChange;
}

export interface InvestmentGroup {
  group: string;
  totalCents: number;
  items: InvestmentItem[];
}

export interface InvestmentSeriesPoint {
  /** AAAA-MM */
  month: string;
  totalCents: number;
  /** Quanto do total veio do que foi colocado (valor inicial + aportes − resgates). */
  contributedCents: number;
  /** Quanto veio de rendimento acumulado desde o primeiro ponto. */
  yieldCents: number;
}

export interface InvestmentYield {
  /** null: o robô ainda não leu nenhuma posição. */
  asOfDate: string | null;
  firstDate: string | null;
  totalCents: number;
  month: InvestmentPeriod | null;
  year: InvestmentPeriod | null;
  since: InvestmentPeriod | null;
  groups: InvestmentGroup[];
  series: InvestmentSeriesPoint[];
}
