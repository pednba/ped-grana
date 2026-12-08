/** Contratos da importação manual (marco 1.3): pré-visualização, commit, histórico e desfazer. */
import { z } from 'zod';

const id = z.string().min(1).max(40);

/** Opções enviadas na query string junto com o arquivo (corpo application/octet-stream). */
export const importQuery = z.object({
  /** Conta escolhida pelo usuário quando o OFX ainda não está associado a nenhuma conta. */
  accountId: id.optional(),
});
export type ImportQuery = z.infer<typeof importQuery>;

export const undoImportBody = z.object({ version: z.number().int().min(1) });

/** Header com o nome do arquivo (codificado com encodeURIComponent); só para o histórico. */
export const FILE_NAME_HEADER = 'x-file-name';
/** Limite do arquivo enviado. */
export const IMPORT_MAX_BYTES = 12 * 1024 * 1024;

export const REVIEW_REASON_LABELS: Record<string, string> = {
  low_confidence: 'classificação incerta',
  rule_review: 'regra pediu revisão',
  possible_duplicate: 'possível duplicidade',
  unknown_plastic: 'final de cartão novo',
  statement_mismatch: 'total da fatura não confere',
  missing_in_reimport: 'lançamento sumiu na reimportação',
  content_changed: 'lançamento mudou no banco',
  unmatched_refund: 'estorno sem compra correspondente',
  incoming_pix: 'Pix recebido',
  possible_own_transfer: 'possível transferência entre contas próprias',
  late_fees: 'encargos por atraso',
  balance_mismatch: 'saldo não fecha',
  ai_category_suggestion: 'sugestão de categoria',
};

export type ImportLineStatus = 'new' | 'known' | 'changed' | 'moved';

export interface ImportLine {
  /** Linha da planilha (fatura) ou posição no OFX. */
  row: number;
  date: string;
  description: string;
  /** Com sinal: positivo = saída (gasto), negativo = entrada (crédito, estorno, receita). */
  amountCents: number;
  kind: string;
  treatment: string;
  installment: string | null;
  person: string | null;
  plasticLast4: string | null;
  status: ImportLineStatus;
  /** Vínculo achado (estorno → compra, pagamento → fatura…), em texto curto. */
  link: string | null;
  review: string | null;
}

export interface ImportSummary {
  batchId: string;
  committed: boolean;
  format: 'itau-card-xlsx' | 'ofx';
  fileName: string | null;
  /** O mesmo arquivo já foi importado (só aparece na pré-visualização; o commit é recusado). */
  duplicateOf: { batchId: string; createdAt: string } | null;
  card: {
    id: string;
    name: string;
    last4: string;
    referenceMonth: string;
    status: string;
    closingDate: string | null;
    dueDate: string | null;
    /** Fatura aberta mais antiga que a já importada: o cabeçalho não é rebaixado. */
    staleSnapshot: boolean;
  } | null;
  account: {
    id: string | null;
    name: string | null;
    /** Sem conta associada ao OFX: o usuário escolhe uma destas e pré-visualiza de novo. */
    needsChoice: boolean;
    /** `linked`: a conta já recebe o extrato de outra conta bancária; escolhê-la transfere o vínculo. */
    candidates: { id: string; name: string; linked: boolean }[];
    startDate: string | null;
    endDate: string | null;
  } | null;
  totals: {
    bankCents: number | null;
    computedCents: number;
    integrity: 'ok' | 'mismatch' | 'unknown';
  } | null;
  balance: {
    status: 'ok' | 'mismatch' | 'unchecked';
    previousCents: number | null;
    previousDate: string | null;
    expectedCents: number | null;
    ledgerCents: number | null;
    ledgerDate: string | null;
  } | null;
  counts: { lines: number; new: number; known: number; changed: number; moved: number; missing: number };
  reviews: { reason: string; count: number }[];
  newPlastics: { last4: string; kind: string; person: string | null }[];
  feesCents: number;
  lines: ImportLine[];
}

export interface ImportBatchInfo {
  id: string;
  source: string;
  parser: string | null;
  fileName: string | null;
  status: 'preview' | 'committed' | 'failed' | 'rolled_back';
  createdAt: string;
  version: number;
  target: string | null;
  counts: ImportSummary['counts'] | null;
  /** Pode ser desfeita agora (é a mais recente daquela fatura/conta e ninguém depende dela). */
  undoable: boolean;
}

export interface StatementInfo {
  id: string;
  cardId: string;
  cardName: string;
  referenceMonth: string;
  status: string;
  closingDate: string | null;
  dueDate: string | null;
  bankTotalCents: number | null;
  computedTotalCents: number | null;
  paidCents: number | null;
  integrity: 'ok' | 'mismatch' | 'unknown';
  transactions: number;
  version: number;
}

/** Rótulos curtos dos tipos de lançamento (`kind`). */
export const KIND_LABELS: Record<string, string> = {
  purchase: 'Compra',
  installment: 'Parcela',
  installment_rounding: 'Ajuste de parcela',
  refund: 'Estorno',
  partial_refund: 'Estorno parcial',
  iof: 'IOF',
  iof_refund: 'Estorno de IOF',
  fee: 'Encargo',
  interest: 'Juros',
  annual_fee: 'Anuidade',
  card_payment: 'Pagamento de fatura',
  bill_payment: 'Pagamento de conta',
  pix_out: 'Pix enviado',
  pix_in: 'Pix recebido',
  pix_refund: 'Pix devolvido',
  transfer_out: 'Transferência enviada',
  transfer_in: 'Transferência recebida',
  debit: 'Débito',
  tariff: 'Tarifa',
  tax: 'Imposto',
  salary: 'Salário',
  investment_yield: 'Rendimento',
  investment_contribution: 'Aplicação',
  investment_redemption: 'Resgate',
  cashback: 'Cashback',
  credit_adjustment: 'Ajuste de crédito',
  other: 'Outro',
};

/** Rótulos do tratamento orçamentário (documento interno 2.3). */
export const TREATMENT_LABELS: Record<string, string> = {
  personal: 'Pessoal',
  dependent: 'Dependente',
  third_party: 'Terceiro',
  reimbursable: 'Reembolsável',
  transfer: 'Transferência',
  excluded: 'Excluída',
  investment: 'Investimento',
  income: 'Receita',
};

export const STATEMENT_STATUS_LABELS: Record<string, string> = {
  open: 'Aberta',
  closed: 'Fechada',
  paid: 'Paga',
  partially_paid: 'Paga em parte',
};

/** Caixa de entrada do servidor: arquivos postos numa pasta do servidor, importados com o usuário logado. */
export const INBOX_FILE_RE = /^[\w][\w .()-]{0,120}\.(xlsx|ofx)$/i;
export interface InboxFile {
  name: string;
  size: number;
}
export type InboxResultStatus = 'imported' | 'duplicate' | 'needs_account' | 'error';
export interface InboxResult {
  name: string;
  status: InboxResultStatus;
  /** Lançamentos gravados (só em `imported`). */
  newCount?: number;
  message?: string;
}
