/**
 * Categorização por IA (marco 1.8; documento interno, seção 2.8). Opcional e desligada por padrão: só roda
 * com a chave da API da Anthropic cadastrada pelo próprio usuário e o interruptor ligado.
 */
import { z } from 'zod';

export const AI_MODEL = 'claude-opus-5-5';
/** Preço do lote (Message Batches, 50% do preço normal), em US$ por milhão de tokens. */
export const AI_BATCH_PRICE = { inputPerMTok: 2, outputPerMTok: 10 } as const;

/** Limite de confiança: acima dele a categoria entra como "sugerida"; abaixo, vai para a revisão. */
export const AI_THRESHOLDS = ['0.8', '0.9', 'always'] as const;
export type AiThreshold = (typeof AI_THRESHOLDS)[number];
export const AI_THRESHOLD_LABELS: Record<AiThreshold, string> = {
  '0.8': 'Aplicar sozinha com 80% de confiança ou mais',
  '0.9': 'Aplicar sozinha com 90% de confiança ou mais',
  always: 'Sempre me perguntar',
};

/** Exatamente o que vai para a Anthropic por estabelecimento: a descrição normalizada e o valor. */
export interface AiPayload {
  descricao: string;
  valor: number;
}

export interface AiRun {
  at: string;
  /** Estabelecimentos enviados no lote. */
  sent: number;
  /** Lançamentos que ficaram com a categoria sugerida (acima do limite). */
  applied: number;
  /** Estabelecimentos que foram para a revisão (abaixo do limite). */
  asked: number;
  /** Respostas fora da lista de categorias ou com erro, descartadas. */
  discarded: number;
}

export interface AiStatus {
  enabled: boolean;
  threshold: AiThreshold;
  hasKey: boolean;
  model: string;
  /** Lote enviado e ainda sem resultado. */
  pending: { batchId: string; submittedAt: string; count: number } | null;
  lastRun: AiRun | null;
  lastError: string | null;
  /** Mês corrente (AAAA-MM) e quanto custou até agora, em US$. */
  month: string;
  monthCostUsd: number;
  /** Estabelecimentos sem categoria que iriam no próximo lote. */
  candidates: number;
  /** Amostra do que seria enviado (até 3). */
  preview: AiPayload[];
}

export const aiSettingsBody = z
  .object({ enabled: z.boolean().optional(), threshold: z.enum(AI_THRESHOLDS).optional() })
  .strict();
export type AiSettingsBody = z.infer<typeof aiSettingsBody>;

export const aiKeyBody = z.object({
  apiKey: z
    .string()
    .trim()
    .regex(/^sk-ant-[A-Za-z0-9_-]{20,200}$/, 'a chave da Anthropic começa com "sk-ant-"'),
});

/** Decisão sobre a sugestão da IA na revisão: aceitar aplica a categoria a todos do estabelecimento. */
export const aiDecisionBody = z.object({ version: z.number().int(), accept: z.boolean() });
export type AiDecisionBody = z.infer<typeof aiDecisionBody>;

/** Detalhe do item de revisão `ai_category_suggestion`. */
export interface AiReviewDetail {
  categoryId: string;
  categoryName: string;
  confidence: number;
  suggestionIds: string[];
  count: number;
}
