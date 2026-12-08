/**
 * Fase 4 (documento interno, seção 10): aprendizado de categoria (4.3) e comprovantes anexados (4.5).
 */
import type { RuleInput } from './rules';

// ---------------------------------------------------------------------------------------------------------
// 4.3 — Aprendizado de categoria

/**
 * Regra sugerida a partir das suas correções: o mesmo estabelecimento recebeu a mesma categoria à mão em
 * pelo menos `RULE_SUGGESTION_MIN` ações suas e nenhuma regra ativa cobre esse estabelecimento.
 */
export interface RuleSuggestion {
  /** Chave estável (`cat:<merchantId>:<categoryId>`); dispensar grava esta chave. */
  key: string;
  merchantId: string;
  merchantName: string;
  categoryId: string;
  categoryName: string;
  /** Quantas vezes você escolheu essa categoria para o estabelecimento. */
  corrections: number;
  /** Lançamentos ativos do estabelecimento (os que a regra pega). */
  matched: number;
  /** Dry-run da regra (mesma prévia do editor de regras): quantos mudam e a soma. */
  changed: number;
  totalCents: number;
  /** Regra pronta para `POST /api/rules`. */
  rule: RuleInput;
}

/** Mínimo de correções iguais para sugerir a regra. */
export const RULE_SUGGESTION_MIN = 2;

// ---------------------------------------------------------------------------------------------------------
// 4.5 — Comprovantes (anexos)

/** Limite por arquivo. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
/**
 * Limite da soma dos comprovantes guardados (inclusive os removidos, que continuam no disco e no backup),
 * para o backup continuar abaixo do limite de restauração.
 */
export const ATTACHMENTS_TOTAL_MAX_BYTES = 300 * 1024 * 1024;
export const ATTACHMENT_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'application/pdf',
] as const;
export type AttachmentMime = (typeof ATTACHMENT_MIMES)[number];

export interface AttachmentInfo {
  id: string;
  transactionId: string;
  /** Nome original do arquivo (guardado só dentro do arquivo cifrado e devolvido para quem está logado). */
  fileName: string;
  mime: AttachmentMime;
  size: number;
  sha256: string;
  createdAt: string;
}
