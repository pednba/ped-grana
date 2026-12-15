/**
 * Contratos do marco 1.5d: transferências entre contas próprias (documento interno 2.6) e as 4 decisões do
 * Pix recebido.
 */
import { z } from 'zod';

const id = z.string().min(1).max(40);
const version = z.number().int().min(1);

/** Uma perna de transferência, como a UI mostra. */
export interface TransferLegInfo {
  id: string;
  date: string;
  description: string;
  amountCents: number;
  direction: 'debit' | 'credit';
  /** Conta corrente ou cartão (pagamento de fatura). */
  where: string;
  kind: string;
  version: number;
}

export interface TransferLinkInfo {
  id: string;
  status: 'suggested' | 'confirmed';
  matchedBy: 'rule' | 'amount_date' | 'user';
  version: number;
  out: TransferLegInfo;
  in: TransferLegInfo;
}

export interface TransferList {
  suggested: TransferLinkInfo[];
  /** Os 100 mais recentes. */
  confirmed: TransferLinkInfo[];
  /** Marcados como transferência (ou pagamento de fatura) sem a outra perna. */
  waiting: TransferLegInfo[];
}

export const transferAction = z.object({ version });
export type TransferAction = z.input<typeof transferAction>;

/** Confirma várias sugestões de uma vez (as que mudaram no meio do caminho são puladas). */
export const transferConfirmBulk = z.object({
  items: z.array(z.object({ id, version })).min(1).max(500),
});
export type TransferConfirmBulk = z.input<typeof transferConfirmBulk>;
export interface TransferConfirmBulkResult {
  confirmed: number;
  skipped: number;
}

export const transferLinkBody = z.object({ outId: id, inId: id });
export type TransferLinkBody = z.input<typeof transferLinkBody>;

export const INCOMING_PIX_CHOICES = [
  'income',
  'reimbursement',
  'own_transfer',
  'refund',
  'third_party',
] as const;
export type IncomingPixChoice = (typeof INCOMING_PIX_CHOICES)[number];
export const INCOMING_PIX_LABELS: Record<IncomingPixChoice, string> = {
  income: 'Receita',
  reimbursement: 'Reembolso',
  own_transfer: 'Transferência própria',
  refund: 'Estorno',
  third_party: 'De terceiro',
};
/** Decisões que podem virar a regra "sempre que vier de X". */
export const INCOMING_PIX_RULE_CHOICES: readonly IncomingPixChoice[] = [
  'income',
  'own_transfer',
  'third_party',
];

export const incomingPixBody = z
  .object({
    version,
    choice: z.enum(INCOMING_PIX_CHOICES),
    /** Reembolso: a despesa reembolsável ou de terceiro; estorno: a compra (opcional). */
    relatedId: id.nullish(),
    /** De terceiro: a pessoa (cadastrada como Terceiro) que mandou o dinheiro. */
    personId: id.nullish(),
    /** "Sempre que vier de X…": cria a regra pela contraparte (receita, transferência própria ou terceiro). */
    rule: z.boolean().default(false),
  })
  .refine((v) => v.choice !== 'reimbursement' || !!v.relatedId, {
    message: 'escolha a despesa que foi reembolsada',
  })
  .refine((v) => v.choice !== 'third_party' || !!v.personId, {
    message: 'escolha a pessoa que mandou o Pix',
  })
  .refine((v) => !v.rule || INCOMING_PIX_RULE_CHOICES.includes(v.choice), {
    message: 'só receita, transferência própria e terceiro viram regra',
  });
export type IncomingPixBody = z.input<typeof incomingPixBody>;

/** Vários Pix recebidos de uma vez como receita (fila cheia depois do primeiro extrato). */
/** "Não é dela" no acerto com terceiros (ou `restore` para desfazer). */
export const thirdPartySuggestionBody = z.object({ personId: id, restore: z.boolean().default(false) });

export const incomingPixBulkBody = z.object({ ids: z.array(id).min(1).max(1000) });
export type IncomingPixBulkBody = z.input<typeof incomingPixBulkBody>;

export interface IncomingPixResult {
  ruleId: string | null;
  /** Transferência própria: o par encontrado, ou null (fica aguardando a outra perna). */
  linkId: string | null;
}
