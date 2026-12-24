import { z } from 'zod';

/** Endereço padrão do Lead3T (o servidor pode apontar para outro com `PED_LEAD3T_URL`). */
export const LEAD3T_DEFAULT_URL = 'https://app.lead3t.com';

/** Código gerado no Lead3T, em Segurança › Apps conectados. Vale 15 minutos e uma conexão. */
export const lead3tConnectBody = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^L3T(-[A-Z0-9]{4}){3}$/, 'o código tem o formato L3T-XXXX-XXXX-XXXX'),
});

/** O que a pessoa escolheu enviar. Nada vai por padrão. */
export const lead3tChoiceBody = z.object({
  accountIds: z.array(z.string().min(1).max(64)).min(1, 'escolha pelo menos uma conta').max(100),
  /** Só créditos deste dia em diante (AAAA-MM-DD). */
  since: z.iso.date('data inválida'),
});
export type Lead3tChoice = z.infer<typeof lead3tChoiceBody>;

export const lead3tReleaseBody = z.object({ released: z.boolean() });

/** `self`: em nome do titular, nunca vai. `unknown`: o banco não diz quem pagou. `maybe_self`: nome cortado. */
export type Lead3tHold = 'self' | 'unknown' | 'maybe_self';

export interface Lead3tCredit {
  id: string;
  date: string;
  amountCents: number;
  /** Quem pagou, como o extrato mostra; null quando ele não diz. */
  payer: string | null;
  description: string;
  account: string;
  hold: Lead3tHold | null;
  /** Estava retido e a pessoa liberou. */
  released: boolean;
  sent: boolean;
}

export interface Lead3tPreview {
  go: Lead3tCredit[];
  stay: Lead3tCredit[];
  goCents: number;
  /** Rendimentos, resgates, estornos, cashback e salário: não são pagamento de alguém e também ficam. */
  others: number;
}

export interface Lead3tLogEntry {
  id: string;
  at: string;
  /** Créditos novos, corrigidos e retirados neste envio. */
  created: number;
  updated: number;
  removed: number;
  /** Primeiro envio desta conexão. */
  first: boolean;
  /** Desde quando o envio esperava na fila, se falhou antes. */
  queuedSince: string | null;
}

export interface Lead3tStatus {
  connected: boolean;
  /** Para onde vai: o nome que o Lead3T informou e o endereço sem `https://`. */
  destination: { name: string; host: string };
  choice: Lead3tChoice | null;
  /** Créditos retidos que a pessoa pode liberar. */
  waiting: number;
  /** Créditos e correções ainda não entregues. */
  pending: number;
  queuedSince: string | null;
  lastError: string | null;
  log: Lead3tLogEntry[];
}
