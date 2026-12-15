/**
 * Metas: limites de despesa (total ou por categorias) e alvo de receita, por ciclo alinhado ao fechamento
 * das faturas. Um ajuste por ciclo; sugestões no fechamento para aceitar ou recusar.
 */
import { z } from 'zod';

export const GOAL_KINDS = ['spending_total', 'income', 'category'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export const GOAL_KIND_LABELS: Record<GoalKind, string> = {
  spending_total: 'Despesa total',
  income: 'Receita',
  category: 'Categoria',
};

/**
 * Situação no ciclo vigente. Despesa: `ok` no ritmo; `attention` acima do ritmo; `critical` perto do limite
 * cedo demais (ou projeção bem acima); `over` passou do limite. Receita: `met` atingiu; `ok` ainda não.
 */
export type GoalState = 'ok' | 'attention' | 'critical' | 'over' | 'met';

export interface GoalCycle {
  /** `YYYY-MM`: o mês em que o ciclo fecha. */
  month: string;
  from: string;
  to: string;
  days: number;
  /** Dias já corridos, contando hoje (no ciclo vigente). */
  elapsed: number;
}

export interface GoalHistoryPoint {
  month: string;
  actualCents: number;
  /** Alvo naquele ciclo; `null` quando a meta ainda não existia. */
  targetCents: number | null;
  met: boolean | null;
}

export interface GoalItem {
  id: string;
  kind: GoalKind;
  name: string;
  categoryIds: string[];
  /** Valor de cada ciclo (base); o vigente pode ter sido ajustado. */
  amountCents: number;
  targetCents: number;
  actualCents: number;
  /** Projeção para o fim do ciclo no ritmo atual. */
  projectedCents: number;
  state: GoalState;
  /** O ciclo vigente já foi ajustado (só um ajuste por ciclo). */
  adjusted: boolean;
  /** Alvo antes do ajuste deste ciclo. */
  originalCents: number | null;
  /** Ciclos fechados mais recentes (até 6), do mais antigo ao mais novo. */
  history: GoalHistoryPoint[];
  version: number;
}

export interface GoalSuggestion {
  id: string;
  /** Ciclo fechado que originou a sugestão. */
  month: string;
  kind: 'new_goal' | 'change_target';
  goalId: string | null;
  goalKind: GoalKind;
  categoryIds: string[];
  amountCents: number;
  title: string;
  detail: string | null;
  source: 'heuristic' | 'ai';
}

/** Gasto e receita de um ciclo fechado, para a referência da meta nova. */
export interface GoalRecentCycle {
  month: string;
  spendingCents: number;
  incomeCents: number;
  /** Despesa por categoria (id da categoria do lançamento; subcategoria quando houver). */
  byCategory: Record<string, number>;
}

export interface GoalsOverview {
  closingDay: number;
  /** Fechamento mais comum entre os cartões (o padrão, quando você não escolheu). */
  closingDaySuggested: number;
  closingDayCustom: boolean;
  cycle: GoalCycle;
  goals: GoalItem[];
  suggestions: GoalSuggestion[];
  /** Resultado do último ciclo fechado com metas. */
  lastClosed: { month: string; met: number; total: number } | null;
  recent: GoalRecentCycle[];
  archived: { id: string; name: string; kind: GoalKind; version: number }[];
}

const amount = z.number().int().min(100, 'informe um valor').max(100_000_000_00);

export const goalCreate = z
  .object({
    kind: z.enum(GOAL_KINDS),
    name: z.string().trim().max(80).optional(),
    categoryIds: z.array(z.string().min(1).max(40)).max(40).optional(),
    amountCents: amount,
  })
  .refine((v) => v.kind !== 'category' || (v.categoryIds?.length ?? 0) > 0, {
    message: 'escolha ao menos uma categoria',
    path: ['categoryIds'],
  });
export type GoalCreate = z.input<typeof goalCreate>;

export const goalPatch = z.object({
  version: z.number().int().min(1),
  /** `adjust`: muda só o alvo do ciclo vigente (uma vez por ciclo). `archive`/`restore`: tira ou volta. */
  action: z.enum(['adjust', 'archive', 'restore']).optional(),
  /** Com `adjust`, o alvo do ciclo vigente; sem ação, o valor base (vale do próximo ciclo em diante). */
  amountCents: amount.optional(),
  name: z.string().trim().min(1).max(80).optional(),
  categoryIds: z.array(z.string().min(1).max(40)).min(1).max(40).optional(),
});
export type GoalPatch = z.input<typeof goalPatch>;

export const goalSettingsBody = z.object({
  /** Dia de fechamento do ciclo (1–31; acima do último dia do mês vale o último). `null` volta ao sugerido. */
  closingDay: z.number().int().min(1).max(31).nullable(),
});
export type GoalSettingsBody = z.input<typeof goalSettingsBody>;

export const goalSuggestionDecision = z.object({ action: z.enum(['accept', 'reject']) });
export type GoalSuggestionDecision = z.input<typeof goalSuggestionDecision>;
