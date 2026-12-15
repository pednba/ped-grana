/** Início (marco 1.6): filtros e o resumo devolvido por `GET /api/dashboard`. */
import { z } from 'zod';

const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'mês inválido (AAAA-MM)');
const csv = z
  .string()
  .max(2000)
  .transform((s) => s.split(',').filter(Boolean))
  .optional();

/** Titular (padrão) = tratamento pessoal; Dependente = dependente; Todos = os dois. */
export const DASHBOARD_PERSONS = ['holder', 'all', 'dependent'] as const;
export type DashboardPerson = (typeof DASHBOARD_PERSONS)[number];
/** Tratamentos que contam como gasto no Início, por pessoa (o drill-down da Home filtra os mesmos). */
export const SPENDING_BY_PERSON: Record<DashboardPerson, readonly ('personal' | 'dependent')[]> = {
  holder: ['personal'],
  dependent: ['dependent'],
  all: ['personal', 'dependent'],
};
export const DASHBOARD_PERSON_LABELS: Record<DashboardPerson, string> = {
  holder: 'Titular',
  all: 'Todos',
  dependent: 'Dependente',
};
/** Por mês de compra (competência) ou pelo mês da fatura. */
export const DASHBOARD_VIEWS = ['competence', 'statement'] as const;
export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export const dashboardQuery = z
  .object({
    from: ym,
    to: ym,
    accountIds: csv,
    cardIds: csv,
    /** Categorias (com as subcategorias); `none` = sem categoria. */
    categoryIds: csv,
    person: z.enum(DASHBOARD_PERSONS).default('holder'),
    view: z.enum(DASHBOARD_VIEWS).default('competence'),
    /** Último mês da Evolução mensal (12 meses); padrão = `to`. Independente do período filtrado. */
    evolutionTo: ym.optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'o início do período vem depois do fim', path: ['from'] });
export type DashboardQuery = z.input<typeof dashboardQuery>;

export interface DashboardSpending {
  totalCents: number;
  /** Cartões, tratamento pessoal. */
  cardCents: number;
  dependentCents: number;
  /** Débitos das contas (boletos, Pix enviados, tarifas), tratamento pessoal. */
  accountCents: number;
}

export interface DashboardBalance {
  accountId: string;
  name: string;
  /** Nome da instituição (Itaú, Nubank…), para identificar o banco na lista. */
  institution: string | null;
  /** Conta de investimento: fora do saldo principal, mostrada à parte ao expandir. */
  investment: boolean;
  /**
   * Entra nos totais do Início. Conta com "Exibir no Início" desmarcado fica só na lista do saldo expandido,
   * fora das somas, indicadores e gráficos (a menos que tenha sido escolhida no filtro).
   */
  counted: boolean;
  /** null = sem saldo conhecido (importe um extrato OFX ou informe o saldo inicial). */
  balanceCents: number | null;
  asOfDate: string | null;
  /**
   * De onde parte o saldo: extrato OFX, acerto manual, saldo inicial da conta ou, sem nenhum deles, a soma
   * dos lançamentos (transferências inclusive) desde o início.
   */
  source: 'statement' | 'adjustment' | 'opening' | 'movements' | null;
  /** Acerto manual em vigor (pode ser desfeito). */
  adjustment: { id: string; date: string } | null;
}

/** Acertar o saldo da conta: a partir do fim do dia `date`, o saldo passa a ser `balanceCents` (0 = zerar). */
export const balanceAdjustmentInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data inválida'),
  balanceCents: z.number().int().default(0),
});
export type BalanceAdjustmentInput = z.input<typeof balanceAdjustmentInput>;

export interface DashboardStatementSplit {
  totalCents: number;
  /** Só o que é do titular: total menos dependente e menos o que é de outros. */
  holderCents: number;
  dependentCents: number;
  /** De terceiros e reembolsáveis (não é seu). */
  othersCents: number;
}

export interface DashboardCard {
  cardId: string;
  name: string;
  last4: string;
  lastClosed:
    | (DashboardStatementSplit & {
        statementId: string;
        referenceMonth: string;
        dueDate: string | null;
        status: string;
        paidCents: number | null;
        /** Juros, multa e encargos lançados nesta fatura. */
        chargesCents: number;
      })
    | null;
  open: {
    statementId: string | null;
    referenceMonth: string;
    closingDate: string | null;
    dueDate: string | null;
    postedCents: number;
    /** Parcelas (lançadas + que ainda vão cair nesta fatura). */
    installmentsCents: number;
    /** Quanto a estimativa dos demais gastos ainda acrescenta até o fechamento. */
    estimateRemainingCents: number;
    forecast: DashboardStatementSplit;
  } | null;
}

export interface DashboardFutureMonth {
  /** Mês da fatura. */
  month: string;
  /** Parcelas já compradas (dourado). */
  installmentsCents: number;
  /** Demais gastos previstos: lançado + estimativa (verde). */
  otherCents: number;
}

/** Mês futuro estimado (Início em meses depois do atual). */
export interface DashboardForecastMonth {
  month: string;
  /** Cartões, pela fatura deste mês: parcelas já compradas. */
  installmentsCents: number;
  /** Cartões: demais gastos (lançado na fatura aberta ou média das últimas faturas). */
  cardOtherCents: number;
  /** Contas: cobranças recorrentes ativas previstas para o mês. */
  recurringCents: number;
  /** Contas: demais gastos, pela média dos últimos 3 meses (sem as recorrentes). */
  accountOtherCents: number;
  totalCents: number;
  /** Receitas pela média dos últimos 3 meses. */
  incomeCents: number;
}

export interface DashboardForecast {
  months: DashboardForecastMonth[];
  /** Recorrentes das contas que caem nos meses futuros do período. */
  recurring: { id: string; name: string; where: string | null; dates: string[]; cents: number }[];
}

export interface Dashboard {
  from: string;
  to: string;
  spending: DashboardSpending;
  /** Mesmo cálculo no período anterior de mesmo tamanho. */
  previousSpendingCents: number;
  /** Receitas das origens filtradas (sem filtro de categoria). */
  incomeCents: number;
  /** Contas no filtro; vazio quando só cartões estão filtrados. */
  balances: DashboardBalance[];
  /** Soma dos saldos conhecidos das contas que não são de investimento. */
  balanceTotalCents: number;
  /** Soma dos saldos conhecidos das contas de investimento. */
  investmentTotalCents: number;
  /** 12 meses terminando em `to`; `estimated` = mês futuro, com o valor da previsão. */
  evolution: { month: string; spendingCents: number; estimated?: boolean }[];
  /** Previsão dos meses depois do atual que estão no período ou na evolução; null se não há nenhum. */
  forecast: DashboardForecast | null;
  /** Por categoria (ou por subcategoria quando há filtro de categoria); null = sem categoria. */
  byCategory: { id: string | null; name: string; cents: number }[];
  /** Por origem: cada cartão e cada conta. */
  byOrigin: { kind: 'card' | 'account'; id: string; name: string; cents: number }[];
  cards: DashboardCard[];
  /** 6 meses de faturas a partir da fatura aberta. */
  future: DashboardFutureMonth[];
  /** Parcelas já compradas que caem depois desses 6 meses (para o total da dívida). */
  futureInstallmentsAfterCents: number;
  alerts: {
    /** Encargos nas últimas faturas fechadas (atraso, pagamento parcial). */
    charges: { cardId: string; cardName: string; referenceMonth: string; cents: number }[];
    /** Faturas cuja soma não confere com o total do banco. */
    mismatches: number;
  };
}

/** Compra parcelada ainda em curso (tela Futuras faturas). */
export interface InstallmentPlan {
  groupId: string;
  /** Última parcela já lançada: abre a edição do lançamento. */
  txId: string;
  cardId: string;
  cardName: string;
  description: string;
  purchaseDate: string;
  installmentCents: number;
  /** Valor total da compra (parcela × número de parcelas). */
  totalCents: number;
  total: number;
  /** Última parcela já lançada numa fatura. */
  lastNumber: number;
  /** Parcelas que ainda vão cair. */
  remaining: number;
  remainingCents: number;
  /** Mês da fatura da próxima parcela e da última. */
  nextMonth: string;
  lastMonth: string;
  categoryName: string | null;
  dependent: boolean;
}
export interface InstallmentPlans {
  items: InstallmentPlan[];
  totalRemainingCents: number;
}
export const installmentsQuery = z.object({ cardIds: csv });
