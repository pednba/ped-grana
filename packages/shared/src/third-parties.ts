/**
 * Acerto com terceiros: para cada pessoa cadastrada como Terceiro, quanto ela gastou nas faturas, quanto
 * mandou de volta e o saldo. Pix recebidos ainda na revisão que parecem ser dela viram sugestão.
 */
import { z } from 'zod';

export interface ThirdPartyMonth {
  /** AAAA-MM: compras de cartão pelo mês da fatura; o resto pelo mês de competência. */
  month: string;
  spentCents: number;
  paidCents: number;
  /** Saldo acumulado ao fim do mês: positivo = a pessoa te deve. Antes do início do acerto, null. */
  balanceCents: number | null;
  /** Mês antes do início do acerto (`settleFrom`): aparece, mas não entra no saldo. */
  excluded: boolean;
}

export interface ThirdPartyInfo {
  personId: string;
  /** Versão da pessoa, para gravar o início do acerto. */
  version: number;
  name: string;
  /** AAAA-MM: o saldo soma deste mês em diante; null = desde o primeiro movimento. */
  settleFrom: string | null;
  /** Saldo total: positivo = a pessoa te deve; negativo = ela pagou a mais. */
  balanceCents: number;
  /** Meses com movimento, do mais recente para o mais antigo (até 24). */
  months: ThirdPartyMonth[];
  lastPayment: { date: string; amountCents: number } | null;
  /** Lançamentos dela que ainda contam como despesa sua (tratamento diferente de Terceiro). */
  notThirdPartyCount: number;
}

export interface ThirdPartySuggestion {
  reviewId: string;
  reviewVersion: number;
  transactionId: string;
  date: string;
  description: string;
  counterparty: string | null;
  amountCents: number;
  personId: string;
  personName: string;
  /** Por que parece ser dela, em texto para a tela. */
  why: string;
}

export interface ThirdPartySettlement {
  people: ThirdPartyInfo[];
  suggestions: ThirdPartySuggestion[];
}

export interface ThirdPartyItem {
  id: string;
  date: string;
  description: string;
  amountCents: number;
  direction: 'debit' | 'credit';
  /** Compra (ou estorno) no cartão, ou pagamento recebido em conta. */
  type: 'purchase' | 'refund' | 'payment';
  where: string | null;
}

export const thirdPartyItemsQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
