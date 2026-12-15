/**
 * Motor de regras (documento interno, seção 2.5), puro: avalia condições sobre os fatos de um lançamento e
 * calcula o que as regras definem para ele. Quem grava (e audita) é a API.
 *
 * - Ordem determinística: prioridade crescente, depois id.
 * - A primeira regra que define tratamento, categoria ou pessoa vence; tags e revisão são cumulativas.
 * - Edição manual sempre vence: tratamento travado, categoria do usuário e pessoa definida à mão ficam.
 * - Pagamento de fatura é sempre transferência (regra de sistema): regra nenhuma muda o tratamento dele.
 * - Regra "somente futura" vale para lançamentos criados a partir de `effectiveFrom`.
 */
import { systemTreatment, type Treatment } from './ledger';

export const RULE_TEXT_FIELDS = ['description', 'merchant', 'counterparty', 'text'] as const;
export const RULE_ID_FIELDS = [
  'card',
  'last4',
  'account',
  'person',
  'category',
  'kind',
  'origin',
  'direction',
  'transaction',
] as const;
export const RULE_FIELDS = [...RULE_TEXT_FIELDS, ...RULE_ID_FIELDS, 'amount'] as const;
export type RuleField = (typeof RULE_FIELDS)[number];
export const RULE_OPS = ['equals', 'contains', 'starts_with', 'regex', 'in', 'gt', 'lt', 'between'] as const;
export type RuleOp = (typeof RULE_OPS)[number];

export interface Predicate {
  field: RuleField;
  op: RuleOp;
  /** Texto, centavos, lista (in) ou [mín, máx] em centavos (between). */
  value: string | number | string[] | [number, number];
}
export type Condition = { all: Condition[] } | { any: Condition[] } | { not: Condition } | Predicate;

export type RuleAction =
  | { type: 'set_treatment'; treatment: Treatment }
  | { type: 'set_category'; categoryId: string }
  | { type: 'set_person'; personId: string }
  | { type: 'add_tag'; tagId: string }
  | { type: 'require_review' };

export interface RuleDef {
  id: string;
  priority: number;
  conditions: Condition;
  actions: RuleAction[];
  applyMode: 'retroactive' | 'future_only';
  /** ISO; só para `future_only`. */
  effectiveFrom: string | null;
}

export interface TxFacts {
  id: string;
  description: string;
  merchant: string | null;
  counterparty: string | null;
  notes: string | null;
  cardId: string | null;
  plasticLast4: string | null;
  accountId: string | null;
  personId: string | null;
  categoryId: string | null;
  kind: string;
  origin: 'import' | 'capture' | 'manual';
  direction: 'debit' | 'credit';
  amountCents: number;
  createdAt: string;
  treatmentLocked: boolean;
  /** Categoria escolhida pelo usuário (não é tocada por regra). */
  categoryByUser: boolean;
  personLocked: boolean;
}

/** O que as regras definem para um lançamento, com a regra responsável por cada item. */
export interface RulePlan {
  treatment?: { ruleId: string; value: Treatment };
  category?: { ruleId: string; value: string };
  person?: { ruleId: string; value: string };
  tags: { ruleId: string; value: string }[];
  review: { ruleId: string }[];
}

/** Minúsculas, sem acento, espaços colapsados: "Café  São" ≡ "cafe sao". */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Sem a data no fim da descrição: o Pix do extrato vem como "PIX QRS FULANO24/11" ou "PIX TRANSF FULANO 24 11",
 * e cada dia viraria um nome diferente. Dia/mês (e ano opcional), separados por "/", ".", "-" ou espaço.
 */
export function withoutTrailingDate(s: string): string {
  const cut = s
    .replace(/\s*(?:0?[1-9]|[12]\d|3[01])[/. -](?:0?[1-9]|1[0-2])(?:[/. -](?:\d{4}|\d{2}))?\s*$/, '')
    .trimEnd();
  // Só a data (ou quase nada antes dela): não é um nome com data, deixa como está.
  return cut.replace(/[^\p{L}]/gu, '').length >= 3 ? cut : s.trim();
}

/** Chave de comparação de nomes: sem acento/caixa e sem a data no fim. */
export const nameKey = (s: string) => foldText(withoutTrailingDate(s));

const REGEX_MAX = 200;
const regexCache = new Map<string, RegExp | null>();
function compile(src: string): RegExp | null {
  if (!regexCache.has(src)) {
    let re: RegExp | null = null;
    if (src.length <= REGEX_MAX) {
      try {
        re = new RegExp(src, 'iu');
      } catch {
        re = null;
      }
    }
    regexCache.set(src, re);
  }
  return regexCache.get(src)!;
}

function textOf(f: TxFacts, field: (typeof RULE_TEXT_FIELDS)[number]): string[] {
  switch (field) {
    case 'description':
      return [f.description];
    case 'merchant':
      return f.merchant ? [f.merchant] : [];
    case 'counterparty':
      return f.counterparty ? [f.counterparty] : [];
    case 'text':
      return [f.description, f.merchant, f.counterparty, f.notes].filter((x): x is string => !!x);
  }
}

function idOf(f: TxFacts, field: (typeof RULE_ID_FIELDS)[number]): string | null {
  switch (field) {
    case 'card':
      return f.cardId;
    case 'last4':
      return f.plasticLast4;
    case 'account':
      return f.accountId;
    case 'person':
      return f.personId;
    case 'category':
      return f.categoryId;
    case 'kind':
      return f.kind;
    case 'origin':
      return f.origin;
    case 'direction':
      return f.direction;
    case 'transaction':
      return f.id;
  }
}

function matchText(values: string[], op: RuleOp, v: Predicate['value']): boolean {
  if (op === 'regex') {
    const re = typeof v === 'string' ? compile(v) : null;
    return !!re && values.some((x) => re.test(x));
  }
  const folded = values.map(foldText);
  const wanted = (Array.isArray(v) ? v : [v]).map((x) => foldText(String(x)));
  return folded.some((x, i) =>
    wanted.some((w, j) => {
      switch (op) {
        case 'equals':
        case 'in':
          // Iguais, ou iguais sem a data no fim ("PIX … 24/11" e "PIX … 03/12" são o mesmo nome).
          return x === w || nameKey(values[i]!) === nameKey(String((Array.isArray(v) ? v : [v])[j]));
        case 'contains':
          return w !== '' && x.includes(w);
        case 'starts_with':
          return w !== '' && x.startsWith(w);
        default:
          return false;
      }
    }),
  );
}

function matchPredicate(f: TxFacts, p: Predicate): boolean {
  if (p.field === 'amount') {
    const a = f.amountCents;
    const v = p.value;
    switch (p.op) {
      case 'equals':
        return a === Number(v);
      case 'gt':
        return a > Number(v);
      case 'lt':
        return a < Number(v);
      case 'between':
        return Array.isArray(v) && a >= Number(v[0]) && a <= Number(v[1]);
      default:
        return false;
    }
  }
  if ((RULE_TEXT_FIELDS as readonly string[]).includes(p.field)) {
    return matchText(textOf(f, p.field as (typeof RULE_TEXT_FIELDS)[number]), p.op, p.value);
  }
  const actual = idOf(f, p.field as (typeof RULE_ID_FIELDS)[number]);
  if (actual == null) return false;
  if (p.op === 'equals') return actual === p.value;
  if (p.op === 'in') return Array.isArray(p.value) && (p.value as unknown[]).includes(actual);
  return false;
}

export function matches(f: TxFacts, c: Condition): boolean {
  if ('all' in c) return c.all.every((x) => matches(f, x));
  if ('any' in c) return c.any.some((x) => matches(f, x));
  if ('not' in c) return !matches(f, c.not);
  return matchPredicate(f, c);
}

export function sortRules<R extends Pick<RuleDef, 'id' | 'priority'>>(rules: R[]): R[] {
  return [...rules].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Plano das regras para um lançamento. `rules` já filtradas (ativas, não excluídas). `blocked`: chaves
 * (`applicationKey`) que o usuário desfez; a próxima regra assume o lugar.
 */
export function planRules(f: TxFacts, rules: RuleDef[], blocked?: ReadonlySet<string>): RulePlan {
  const plan: RulePlan = { tags: [], review: [] };
  const skip = (ruleId: string, action: PlannedApplication['action'], value: string | null) =>
    !!blocked?.has(applicationKey({ ruleId, action, value }));
  const fixedTreatment = f.treatmentLocked || systemTreatment(f.kind) !== null;
  for (const r of sortRules(rules)) {
    if (r.applyMode === 'future_only' && r.effectiveFrom && f.createdAt < r.effectiveFrom) continue;
    if (!matches(f, r.conditions)) continue;
    for (const a of r.actions) {
      switch (a.type) {
        case 'set_treatment':
          if (skip(r.id, a.type, a.treatment)) break;
          if (!fixedTreatment && !plan.treatment) plan.treatment = { ruleId: r.id, value: a.treatment };
          break;
        case 'set_category':
          if (skip(r.id, a.type, a.categoryId)) break;
          if (!f.categoryByUser && !plan.category) plan.category = { ruleId: r.id, value: a.categoryId };
          break;
        case 'set_person':
          if (skip(r.id, a.type, a.personId)) break;
          if (!f.personLocked && !plan.person) plan.person = { ruleId: r.id, value: a.personId };
          break;
        case 'add_tag':
          if (skip(r.id, a.type, a.tagId)) break;
          if (!plan.tags.some((t) => t.value === a.tagId)) plan.tags.push({ ruleId: r.id, value: a.tagId });
          break;
        case 'require_review':
          if (skip(r.id, a.type, null)) break;
          if (!plan.review.length) plan.review.push({ ruleId: r.id });
          break;
      }
    }
  }
  return plan;
}

/** Uma aplicação: (regra, ação, valor). O plano vira um conjunto delas para comparar com o que está gravado. */
export interface PlannedApplication {
  ruleId: string;
  action: 'set_treatment' | 'set_category' | 'set_person' | 'add_tag' | 'require_review';
  value: string | null;
}
export function planApplications(p: RulePlan): PlannedApplication[] {
  const out: PlannedApplication[] = [];
  if (p.treatment)
    out.push({ ruleId: p.treatment.ruleId, action: 'set_treatment', value: p.treatment.value });
  if (p.category) out.push({ ruleId: p.category.ruleId, action: 'set_category', value: p.category.value });
  if (p.person) out.push({ ruleId: p.person.ruleId, action: 'set_person', value: p.person.value });
  for (const t of p.tags) out.push({ ruleId: t.ruleId, action: 'add_tag', value: t.value });
  for (const r of p.review) out.push({ ruleId: r.ruleId, action: 'require_review', value: null });
  return out;
}
export const applicationKey = (a: PlannedApplication) => `${a.ruleId}|${a.action}|${a.value ?? ''}`;
