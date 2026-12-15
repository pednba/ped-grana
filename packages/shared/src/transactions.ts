/** Contratos das transações (marco 1.4): lista filtrada, detalhe com histórico, edição, lote e manual. */
import { z } from 'zod';
import { TREATMENT_LABELS } from './imports';

const id = z.string().min(1).max(40);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data inválida');
const version = z.number().int().min(1);
const TREATMENT_KEYS = Object.keys(TREATMENT_LABELS) as [string, ...string[]];
const treatment = z.enum(TREATMENT_KEYS);
/** Na query string as listas vão separadas por vírgula. */
const csv = z
  .string()
  .max(2000)
  .transform((s) => s.split(',').filter(Boolean))
  .optional();

/** Categoria "sem categoria" nos filtros. */
export const NO_CATEGORY = 'none';
export const TX_ORIGINS = ['import', 'capture', 'manual'] as const;
export const TX_STATUS_FILTERS = ['pending_review', 'uncategorized', 'suggested'] as const;
export const TX_PAGE_MAX = 200;

/** Tratamentos que não são seus: ficam fora das listas e totais por padrão. */
export const OTHERS_TREATMENTS = ['third_party', 'reimbursable'] as const;

export const TX_SORTS = ['date', 'amount_desc', 'amount_asc'] as const;
export type TxSort = (typeof TX_SORTS)[number];

export const txQuery = z.object({
  /** Período pela competência (mês do gasto). */
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(80).optional(),
  cardIds: csv,
  accountIds: csv,
  personIds: csv,
  /** Inclui as subcategorias da categoria escolhida; `none` = sem categoria. */
  categoryIds: csv,
  treatments: csv,
  tagIds: csv,
  /** Só os lançamentos desta fatura (lista da aba Faturas). */
  statementId: z.string().min(1).max(80).optional(),
  origin: z.enum(TX_ORIGINS).optional(),
  /** debit = saídas (despesas), credit = entradas (receitas, estornos). */
  direction: z.enum(['debit', 'credit']).optional(),
  status: z.enum(TX_STATUS_FILTERS).optional(),
  /** Mostra só as excluídas (para restaurar). */
  deleted: z.enum(['1']).optional(),
  /**
   * Inclui o que é de outros (terceiro, reembolsável). Por padrão a lista mostra só o que é seu, exceto
   * quando filtra por tratamento, por fatura ou as excluídas.
   */
  others: z.enum(['1']).optional(),
  /** Ordem da lista: data (padrão, mais recentes primeiro) ou valor. */
  sort: z.enum(TX_SORTS).optional(),
  cursor: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(TX_PAGE_MAX).default(100),
});
export type TxQuery = z.input<typeof txQuery>;

export interface TxItem {
  id: string;
  kind: string;
  direction: 'debit' | 'credit';
  amountCents: number;
  /** Data de competência (mês do gasto). */
  date: string;
  purchaseDate: string | null;
  postingDate: string | null;
  description: string;
  counterparty: string | null;
  merchantName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryStatus: 'none' | 'suggested' | 'confirmed';
  categorySource: string | null;
  treatment: string;
  treatmentSource: string;
  treatmentLocked: boolean;
  personId: string | null;
  personName: string | null;
  cardId: string | null;
  cardName: string | null;
  plasticLast4: string | null;
  accountId: string | null;
  accountName: string | null;
  statementId: string | null;
  installment: string | null;
  origin: (typeof TX_ORIGINS)[number];
  reviewStatus: 'pending' | 'reviewed';
  reconciliationStatus: string;
  tags: { id: string; name: string }[];
  notes: string | null;
  deleted: boolean;
  version: number;
  /** Cobrança recorrente a que o lançamento pertence (4.2). */
  recurrenceId?: string | null;
  /** Parte de um desmembramento: o lançamento original. */
  splitParentId?: string | null;
}

export interface TxPage {
  items: TxItem[];
  nextCursor: string | null;
  /** Sobre todo o filtro (não só a página). */
  summary: { count: number; debitCents: number; creditCents: number };
}

export interface TxChange {
  field: string;
  before: unknown;
  after: unknown;
}
export interface TxHistoryEntry {
  at: string;
  /** user, import:<lote>, rule:<id> ou system. */
  actor: string;
  action: 'insert' | 'update' | 'delete' | 'tag_added' | 'tag_removed';
  changes: TxChange[];
}

export interface TxDetail extends TxItem {
  source:
    { kind: 'import'; fileName: string | null; batchId: string; importedAt: string } | { kind: 'manual' };
  related: { id: string; description: string; date: string; amountCents: number } | null;
  /** Itens da Revisão deste lançamento; `detail` traz, na sugestão da IA, a categoria sugerida. */
  reviews: {
    id: string;
    reason: string;
    status: string;
    version: number;
    detail: Record<string, unknown> | null;
  }[];
  history: TxHistoryEntry[];
  /** No pagamento de fatura: a fatura que ele pagou (se foi importada). */
  paidStatement: {
    id: string;
    referenceMonth: string;
    dueDate: string | null;
    totalCents: number | null;
  } | null;
  /**
   * Desmembramento. Na parte: o original (`parent`). No original: as partes ativas e o total do banco
   * (`totalCents` = valor que ficou no original + partes). Sem desmembramento: null.
   */
  split: {
    parent: { id: string; description: string; totalCents: number; deleted: boolean } | null;
    parts: { id: string; description: string; amountCents: number }[];
    totalCents: number;
  } | null;
}

const description = z.string().trim().min(1, 'informe a descrição').max(140);
const notes = z.string().trim().max(500).nullish();
const amountCents = z.number().int().min(1, 'informe o valor').max(1_000_000_000);

export const txPatch = z.object({
  version,
  categoryId: id.nullable().optional(),
  treatment: treatment.optional(),
  personId: id.nullable().optional(),
  notes,
  tagIds: z.array(id).max(20).optional(),
  /** true marca como revisado; false devolve à revisão (desfazer a revisão automática da tela). */
  reviewed: z.boolean().optional(),
  /** Só em lançamento manual: o importado vem do banco e fica como está. */
  description: description.optional(),
  amountCents: amountCents.optional(),
  direction: z.enum(['debit', 'credit']).optional(),
  date: isoDate.optional(),
});
export type TxPatch = z.infer<typeof txPatch>;

export const txManual = z
  .object({
    date: isoDate,
    description,
    amountCents,
    direction: z.enum(['debit', 'credit']).default('debit'),
    accountId: id.nullish(),
    cardId: id.nullish(),
    personId: id.nullish(),
    categoryId: id.nullish(),
    treatment: treatment.optional(),
    notes,
    tagIds: z.array(id).max(20).optional(),
  })
  .refine((v) => !(v.accountId && v.cardId), { message: 'escolha conta ou cartão, não os dois' });
export type TxManual = z.input<typeof txManual>;

export const txVersionBody = z.object({ version });

/** Nova parte de um desmembramento: o valor sai do original (que não pode ficar negativo). */
export const txSplit = z.object({ version, amountCents, description: description.optional() });
export type TxSplit = z.input<typeof txSplit>;

export const TX_BULK_MAX = 500;
export const txBulk = z
  .object({
    ids: z.array(id).min(1).max(TX_BULK_MAX),
    categoryId: id.nullable().optional(),
    treatment: treatment.optional(),
    /** null = ninguém. */
    personId: id.nullable().optional(),
    addTagIds: z.array(id).max(20).optional(),
    removeTagIds: z.array(id).max(20).optional(),
    reviewed: z.literal(true).optional(),
  })
  .refine(
    (v) =>
      v.categoryId !== undefined ||
      v.treatment !== undefined ||
      v.personId !== undefined ||
      !!v.addTagIds?.length ||
      !!v.removeTagIds?.length ||
      v.reviewed,
    { message: 'nada para alterar' },
  );
export type TxBulk = z.input<typeof txBulk>;
export interface TxBulkResult {
  changed: number;
  /** Excluídas, inexistentes ou com tratamento fixo pelo sistema. */
  skipped: number;
  /** Para o botão \"Desfazer\" logo depois de aplicar. */
  undoId: string | null;
}

export type BulkChangeField = 'category' | 'treatment' | 'person' | 'review' | 'tags';

/** Uma alteração em lote recente que ainda dá para desfazer. */
export interface BulkChange {
  id: string;
  at: string;
  /** Quantos lançamentos voltam. */
  total: number;
  counts: Record<BulkChangeField, number>;
  examples: {
    description: string;
    amountCents: number;
    changes: { field: BulkChangeField; before: string; after: string }[];
  }[];
}
