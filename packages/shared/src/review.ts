/**
 * Contratos do marco 1.5b: categoria por escopo ("aplicar a todas do mesmo nome", seção 2.9) e fila de
 * revisão (resolver, descartar).
 */
import { z } from 'zod';

const id = z.string().min(1).max(40);
const version = z.number().int().min(1);

export const CATEGORY_SCOPES = ['one', 'all', 'all_future'] as const;
export type CategoryScope = (typeof CATEGORY_SCOPES)[number];
export const CATEGORY_SCOPE_LABELS: Record<CategoryScope, string> = {
  one: 'Só esta',
  all: 'Todas já importadas',
  all_future: 'Todas e as próximas',
};

export const categoryScopeBody = z
  .object({
    version,
    categoryId: id.nullable(),
    scope: z.enum(CATEGORY_SCOPES).default('one'),
  })
  .refine((v) => !(v.scope === 'all_future' && !v.categoryId), {
    message: 'para valer para as próximas, escolha uma categoria',
  });
export type CategoryScopeBody = z.input<typeof categoryScopeBody>;

/** Lançamentos com o mesmo nome (estabelecimento, ou a descrição quando não há estabelecimento). */
export interface SameNameInfo {
  /** Nome exibido: "X" em "Todas de X". */
  name: string;
  matchBy: 'merchant' | 'description';
  /** Outros lançamentos que mudariam (exclui os com categoria escolhida à mão). */
  others: number;
  /** Outros com categoria escolhida à mão: não são tocados. */
  manual: number;
  /** O mesmo para pessoa e tratamento ("manual" = escolhido à mão ou fixo pelo sistema). */
  byField: Record<SameNameField, { others: number; manual: number }>;
}

/** Outros campos com "aplicar a todas do mesmo nome" (além da categoria). */
export const SAME_NAME_FIELDS = ['person', 'treatment'] as const;
export type SameNameField = (typeof SAME_NAME_FIELDS)[number];
export const sameNameFieldBody = z
  .object({
    version,
    field: z.enum(SAME_NAME_FIELDS),
    /** Pessoa (null = ninguém) ou tratamento. */
    value: id.nullable(),
    scope: z.enum(CATEGORY_SCOPES).default('one'),
  })
  .refine((v) => !(v.scope === 'all_future' && !v.value), {
    message: 'para valer para as próximas, escolha uma pessoa',
  })
  .refine((v) => !(v.field === 'treatment' && !v.value), { message: 'escolha um tratamento' });
export type SameNameFieldBody = z.input<typeof sameNameFieldBody>;

export interface CategoryChangeResult {
  /** Lançamentos alterados, incluindo este. */
  changed: number;
  /** Para desfazer em bloco (escopos "todas"). */
  opId: string | null;
  /** Regra criada pelo escopo "todas e as próximas". */
  ruleId: string | null;
}

export interface CategoryUndoResult {
  restored: number;
  /** Já tinham sido alterados depois e ficaram como estão. */
  skipped: number;
}

// ---------------------------------------------------------------------------------------------------------
// Fila de revisão

export const REVIEW_STATUSES = ['open', 'resolved', 'dismissed'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const reviewQuery = z.object({
  status: z.enum([...REVIEW_STATUSES, 'all']).default('open'),
  reason: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type ReviewQuery = z.input<typeof reviewQuery>;

export const reviewAction = z.object({ version, note: z.string().trim().max(300).nullish() });
export type ReviewAction = z.input<typeof reviewAction>;

/** Ação em massa na fila (seleção da tela de Revisão). Cada item é decidido como o botão dele. */
export const REVIEW_BULK_ACTIONS = ['resolve', 'dismiss', 'ai_accept', 'ai_reject'] as const;
export type ReviewBulkAction = (typeof REVIEW_BULK_ACTIONS)[number];
export const reviewBulkBody = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(500),
  action: z.enum(REVIEW_BULK_ACTIONS),
});
export type ReviewBulkBody = z.input<typeof reviewBulkBody>;
/** `done`: decididos; `skipped`: os que não se aplicam ou mudaram enquanto isso (ficam na fila). */
export interface ReviewBulkResult {
  done: number;
  skipped: number;
  /** Lançamentos que ganharam categoria (aceitar sugestões da IA). */
  changed: number;
}

export interface ReviewItem {
  id: string;
  reason: string;
  status: ReviewStatus;
  createdAt: string;
  version: number;
  detail: Record<string, unknown> | null;
  transaction: {
    id: string;
    date: string;
    description: string;
    amountCents: number;
    direction: 'debit' | 'credit';
    categoryId: string | null;
    /** Nome de quem enviou/recebeu (Pix, TED), quando o banco informa. */
    counterparty: string | null;
    version: number;
  } | null;
  statementId: string | null;
  accountId: string | null;
  /** Cartão da fatura do item (ex.: final de cartão novo). */
  card: { id: string; name: string } | null;
}

export interface ReviewList {
  items: ReviewItem[];
  /** Itens abertos no total (para o contador do sino). */
  open: number;
}
