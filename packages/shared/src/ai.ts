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

/**
 * Exatamente o que vai para a Anthropic por estabelecimento: a descrição normalizada e o valor; os gastos
 * parecidos que você já categorizou (do mesmo jeito normalizados) e as categorias que você já recusou nele.
 */
export interface AiPayload {
  descricao: string;
  valor: number;
  vezes?: number;
  faixa?: [number, number];
  /** Dias da semana em que aconteceu, com quantas vezes. */
  dias?: Record<string, number>;
  exemplos?: { descricao: string; categoria: string; corrigido?: boolean }[];
  recusadas?: string[];
  /** Linha do tempo (com a opção ligada): em quantos dias deste gasto a pessoa esteve em cada lugar. */
  lugares?: { diasComRegistro: number; onde: { lugar: string; dias: number }[] };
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
  /** Sugestões da IA esperando na Revisão. */
  openSuggestions: number;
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

/** Preço normal (fora do lote), usado nas perguntas sobre hábitos, em US$ por milhão de tokens. */
export const AI_PRICE = { inputPerMTok: 4, outputPerMTok: 20 } as const;

/** Uma pergunta da IA sobre os seus hábitos, a partir dos gastos que continuam sem categoria. */
export interface AiHabitQuestion {
  id: string;
  pergunta: string;
  /** O que a IA notou nos gastos (com números). */
  motivo: string;
  /** Opções; com categoria, responder cria uma regra para os gastos da pergunta. */
  opcoes: { texto: string; categoryId: string | null; categoryName: string | null }[];
  /** Descrições (normalizadas) dos gastos a que a pergunta se refere. */
  descricoes: string[];
  /** Descrições como vêm no extrato (as condições da regra). */
  raws: string[];
  /** Lançamentos e valor somado desses gastos. */
  count: number;
  totalCents: number;
  createdAt: string;
}

/** Uma resposta sua: vai junto em todo lote de categorização ("Sobre mim"). */
export interface AiProfileEntry {
  id: string;
  pergunta: string;
  resposta: string;
  at: string;
  /** Descrições normalizadas da pergunta: não voltam a ser perguntadas. */
  descricoes?: string[];
}

export interface AiHabits {
  questions: AiHabitQuestion[];
  profile: AiProfileEntry[];
  /** Perguntas sendo geradas agora (desde quando). */
  generatingSince?: string | null;
  lastError?: string | null;
  /** A última rodada não achou gasto que valesse perguntar (nem chamou a IA). */
  nothingToAsk?: boolean;
  /** Descrições de perguntas puladas: não voltam a ser perguntadas. */
  skipped?: string[];
}

export const aiHabitAnswerBody = z
  .object({
    option: z.number().int().min(0).max(9).optional(),
    text: z.string().trim().min(1, 'escreva a resposta').max(200).optional(),
  })
  .strict()
  .refine((v) => (v.option === undefined) !== (v.text === undefined), 'escolha uma opção ou escreva');
export type AiHabitAnswerBody = z.infer<typeof aiHabitAnswerBody>;

/** Resultado de responder: quantos lançamentos ganharam categoria pela regra criada. */
export interface AiHabitAnswerResult {
  changed: number;
  ruleId: string | null;
  habits: AiHabits;
}

/** O que você conta para a IA por conta própria (sem pergunta), no "Sobre mim". */
export const aiProfileNoteBody = z
  .object({ text: z.string().trim().min(1, 'escreva o que a IA deve saber').max(300) })
  .strict();
