import { z } from 'zod';

// ---------------------------------------------------------------------------------------------------------
// Notificações do sino (documento interno 2.9): calculadas a partir da revisão, das faturas e das importações;
// a tabela `notifications` guarda só o estado de leitura.

export const NOTIFICATION_KINDS = ['review', 'late_fee', 'total_mismatch', 'stale_import', 'goal'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Para onde o toque leva. */
export type NotificationTarget =
  | { screen: 'review'; reason: string }
  | { screen: 'bills'; cardId: string | null }
  | { screen: 'accounts'; accountId: string | null }
  | { screen: 'goals' };

export interface NotificationItem {
  /** `kind:tabela:id`, estável entre consultas (é a chave do estado de leitura). */
  key: string;
  kind: NotificationKind;
  title: string;
  detail: string | null;
  /** Quando o assunto apareceu ou mudou pela última vez (ISO ou AAAA-MM-DD). */
  at: string;
  read: boolean;
  target: NotificationTarget;
}

export interface NotificationList {
  items: NotificationItem[];
  unread: number;
}

/** Sem `keys`, marca todas as atuais como lidas. */
export const notificationsReadBody = z.object({
  keys: z.array(z.string().min(3).max(120)).max(500).optional(),
});
export type NotificationsReadBody = z.input<typeof notificationsReadBody>;
