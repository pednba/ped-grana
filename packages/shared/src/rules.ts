/** Contratos das regras (marco 1.5, documento interno seção 2.5). O motor puro está em @ped/core. */
import { RULE_ID_FIELDS, RULE_TEXT_FIELDS, type Condition, type Predicate, type RuleAction } from '@ped/core';
import { z } from 'zod';
import { TREATMENT_LABELS } from './imports';

const id = z.string().min(1).max(40);
const TREATMENT_KEYS = Object.keys(TREATMENT_LABELS) as [string, ...string[]];

const text = z.string().trim().min(1).max(200);
const cents = z.number().int().min(0).max(1_000_000_000);

const predicate = z.union([
  z.object({
    field: z.enum(RULE_TEXT_FIELDS),
    op: z.enum(['equals', 'contains', 'starts_with', 'regex']),
    value: text,
  }),
  z.object({ field: z.enum(RULE_TEXT_FIELDS), op: z.literal('in'), value: z.array(text).min(1).max(50) }),
  z.object({ field: z.enum(RULE_ID_FIELDS), op: z.literal('equals'), value: id }),
  z.object({ field: z.enum(RULE_ID_FIELDS), op: z.literal('in'), value: z.array(id).min(1).max(50) }),
  z.object({ field: z.literal('amount'), op: z.enum(['equals', 'gt', 'lt']), value: cents }),
  z.object({ field: z.literal('amount'), op: z.literal('between'), value: z.tuple([cents, cents]) }),
]);

const MAX_DEPTH = 4;
const MAX_NODES = 40;
export const ruleCondition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(ruleCondition).min(1).max(20) }),
    z.object({ any: z.array(ruleCondition).min(1).max(20) }),
    z.object({ not: ruleCondition }),
    predicate as z.ZodType<Predicate>,
  ]),
);

function shape(c: Condition, depth = 1): { depth: number; nodes: number } {
  const kids = 'all' in c ? c.all : 'any' in c ? c.any : 'not' in c ? [c.not] : [];
  return kids.reduce(
    (acc, k) => {
      const s = shape(k, depth + 1);
      return { depth: Math.max(acc.depth, s.depth), nodes: acc.nodes + s.nodes };
    },
    { depth, nodes: 1 },
  );
}

export const ruleAction: z.ZodType<RuleAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_treatment'), treatment: z.enum(TREATMENT_KEYS) }),
  z.object({ type: z.literal('set_category'), categoryId: id }),
  z.object({ type: z.literal('set_person'), personId: id }),
  z.object({ type: z.literal('add_tag'), tagId: id }),
  z.object({ type: z.literal('require_review') }),
]) as z.ZodType<RuleAction>;

export const ruleInput = z.object({
  name: z.string().trim().min(1, 'dê um nome à regra').max(80),
  priority: z.number().int().min(1).max(999).default(100),
  enabled: z.boolean().default(true),
  conditions: ruleCondition.refine((c) => {
    const s = shape(c);
    return s.depth <= MAX_DEPTH && s.nodes <= MAX_NODES;
  }, 'condição complexa demais'),
  actions: z
    .array(ruleAction)
    .min(1, 'escolha ao menos uma ação')
    .max(10)
    .refine(
      (as) => new Set(as.map((a) => (a.type === 'add_tag' ? `tag:${a.tagId}` : a.type))).size === as.length,
      'ação repetida',
    ),
  applyMode: z.enum(['retroactive', 'future_only']).default('retroactive'),
  justification: z.string().trim().max(300).nullish(),
});
export type RuleInput = z.input<typeof ruleInput>;
export const rulePatch = ruleInput.partial().extend({ version: z.number().int().min(1) });
export type RulePatch = z.input<typeof rulePatch>;

export type RuleKind = 'exclusion' | 'dependent' | 'categorization' | 'review';

export interface RuleInfo {
  id: string;
  name: string;
  kind: RuleKind;
  priority: number;
  enabled: boolean;
  /** Regra de sistema: fixa, não editável (mostrada para transparência). */
  isSystem: boolean;
  conditions: Condition;
  actions: RuleAction[];
  applyMode: 'retroactive' | 'future_only';
  effectiveFrom: string | null;
  justification: string | null;
  /** Lançamentos com aplicação ativa desta regra. */
  applied: number;
  createdAt: string;
  version: number;
}

/** Dry-run: o que mudaria se a regra (nova ou editada) fosse salva. */
export interface RulePreview {
  changed: number;
  /** Lançamentos que combinam com as condições (mudando ou não: já estão assim ou foram escolhidos à mão). */
  matched?: number;
  /** Soma dos valores dos lançamentos afetados. */
  totalCents: number;
  sample: { id: string; date: string; description: string; amountCents: number; changes: string[] }[];
}

export interface RuleApplicationInfo {
  id: string;
  transactionId: string;
  date: string;
  description: string;
  amountCents: number;
  action: RuleAction['type'];
  before: unknown;
  after: unknown;
  appliedAt: string;
  revertedAt: string | null;
  /** rule_change: a regra deixou de valer; user: desfeita por você (não volta). */
  revertedBy: 'rule_change' | 'user' | null;
}

export const RULE_FIELD_LABELS: Record<string, string> = {
  description: 'Descrição',
  merchant: 'Estabelecimento',
  counterparty: 'Contraparte',
  text: 'Palavra-chave',
  card: 'Cartão',
  last4: 'Final do cartão',
  account: 'Conta',
  person: 'Pessoa',
  category: 'Categoria',
  kind: 'Tipo',
  origin: 'Origem',
  direction: 'Sentido',
  transaction: 'Lançamento',
  amount: 'Valor',
};
export const RULE_OP_LABELS: Record<string, string> = {
  equals: 'é igual a',
  contains: 'contém',
  starts_with: 'começa com',
  regex: 'casa com (regex)',
  in: 'é um de',
  gt: 'maior que',
  lt: 'menor que',
  between: 'entre',
};
export const RULE_ACTION_LABELS: Record<RuleAction['type'], string> = {
  set_treatment: 'Definir tratamento',
  set_category: 'Definir categoria',
  set_person: 'Definir pessoa',
  add_tag: 'Adicionar tag',
  require_review: 'Exigir revisão',
};
