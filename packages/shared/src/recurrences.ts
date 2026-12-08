/** Recorrências (Fase 4.2): cobranças que se repetem, detectadas no histórico ou marcadas por você. */
import { z } from 'zod';

export const RECURRENCE_CADENCES = ['weekly', 'monthly', 'yearly'] as const;
export type RecurrenceCadence = (typeof RECURRENCE_CADENCES)[number];
export const RECURRENCE_CADENCE_LABELS: Record<RecurrenceCadence, string> = {
  weekly: 'Semanal',
  monthly: 'Mensal',
  yearly: 'Anual',
};

export const RECURRENCE_STATUSES = ['suggested', 'active', 'ignored', 'ended'] as const;
export type RecurrenceStatus = (typeof RECURRENCE_STATUSES)[number];

/**
 * `late`: passou da próxima data (mais a tolerância da cadência) sem chegar cobrança nova.
 * `changed`: a última cobrança difere mais de 15% do valor típico.
 */
export type RecurrenceAlert = 'late' | 'changed';

export interface RecurrenceItem {
  id: string;
  name: string;
  merchantName: string | null;
  cardId: string | null;
  accountId: string | null;
  /** Nome do cartão ou da conta onde a cobrança cai. */
  where: string | null;
  cadence: RecurrenceCadence;
  /** Valor típico (mediana das últimas 3 cobranças). */
  amountCents: number;
  lastAmountCents: number | null;
  lastDate: string | null;
  nextDate: string | null;
  status: RecurrenceStatus;
  source: 'detected' | 'user';
  /** Lançamentos ligados. */
  occurrences: number;
  alerts: RecurrenceAlert[];
  /** Valor típico convertido para mês (semanal × 52/12, anual ÷ 12). */
  monthlyCents: number;
  version: number;
}

export interface RecurrenceList {
  items: RecurrenceItem[];
  /** Soma mensal estimada das ativas. */
  monthlyActiveCents: number;
}

export const RECURRENCE_ACTIONS = ['confirm', 'ignore', 'end', 'reactivate'] as const;

export const recurrencePatch = z.object({
  version: z.number().int().min(1),
  /** Confirmar (vira ativa), ignorar (não volta a ser sugerida), encerrar ou reativar. */
  action: z.enum(RECURRENCE_ACTIONS).optional(),
  name: z.string().trim().min(1, 'informe o nome').max(120).optional(),
  cadence: z.enum(RECURRENCE_CADENCES).optional(),
});
export type RecurrencePatch = z.input<typeof recurrencePatch>;

/** Marcar como recorrente a partir de um lançamento. */
export const recurrenceCreate = z.object({
  transactionId: z.string().min(1).max(40),
  cadence: z.enum(RECURRENCE_CADENCES).default('monthly'),
  name: z.string().trim().min(1).max(120).optional(),
});
export type RecurrenceCreate = z.input<typeof recurrenceCreate>;
