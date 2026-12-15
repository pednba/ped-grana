/**
 * Modelo do editor visual de regras: a árvore de condições da API (`all`/`any`/`not`) vira uma lista de
 * linhas "campo · operador · valor", ligadas por "todas" ou "qualquer uma", cada uma podendo ser negada.
 * Árvores mais fundas (vindas da API) não cabem no editor e são mostradas só para leitura.
 */
import type { Condition, Predicate, RuleField, RuleOp } from '@ped/core';
import { parseMoney } from './format';
import { t } from './i18n';

export type MatchMode = 'all' | 'any';

export interface CondRow {
  key: number;
  field: RuleField;
  op: RuleOp;
  /** Texto, id, valor em reais ("12,34"); lista em `in` de ids. */
  value: string | string[];
  /** Segundo valor do "entre". */
  value2: string;
  negate: boolean;
}

export const TEXT_FIELDS = ['description', 'merchant', 'counterparty', 'text'] as const;
/** Campos de id mostrados como lista de escolha (o "final" e o id do lançamento são digitados). */
export const PICK_FIELDS = ['card', 'account', 'person', 'category', 'kind', 'origin', 'direction'] as const;
export const EDITOR_FIELDS: RuleField[] = [...TEXT_FIELDS, 'last4', ...PICK_FIELDS, 'amount'];

const isText = (f: RuleField) => (TEXT_FIELDS as readonly string[]).includes(f);
const isPick = (f: RuleField) => (PICK_FIELDS as readonly string[]).includes(f);

export function opsFor(field: RuleField): RuleOp[] {
  if (isText(field)) return ['contains', 'equals', 'starts_with', 'regex', 'in'];
  if (field === 'amount') return ['equals', 'gt', 'lt', 'between'];
  return ['equals', 'in'];
}

let seq = 0;
export const newRow = (field: RuleField = 'description'): CondRow => ({
  key: ++seq,
  field,
  op: opsFor(field)[0]!,
  value: '',
  value2: '',
  negate: false,
});

/** Troca o campo mantendo o operador quando ele ainda vale; zera o valor se o tipo mudou. */
export function withField(row: CondRow, field: RuleField): CondRow {
  const ops = opsFor(field);
  const sameKind = isText(field) === isText(row.field) && (field === 'amount') === (row.field === 'amount');
  return {
    ...row,
    field,
    op: ops.includes(row.op) ? row.op : ops[0]!,
    value: sameKind && !isPick(field) && !isPick(row.field) ? row.value : '',
    value2: '',
  };
}

export function withOp(row: CondRow, op: RuleOp): CondRow {
  const toList = op === 'in' && isPick(row.field);
  const fromList = row.op === 'in' && isPick(row.field);
  let value = row.value;
  if (toList && !Array.isArray(value)) value = value ? [value] : [];
  if (fromList && op !== 'in' && Array.isArray(value)) value = value[0] ?? '';
  return { ...row, op, value };
}

const money = (v: number) => (v / 100).toFixed(2).replace('.', ',');
const splitList = (s: string) =>
  s
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);

function rowOf(p: Predicate, negate: boolean): CondRow {
  const base = { ...newRow(p.field), op: p.op, negate };
  if (p.field === 'amount') {
    if (Array.isArray(p.value))
      return { ...base, value: money(Number(p.value[0])), value2: money(Number(p.value[1])) };
    return { ...base, value: money(Number(p.value)) };
  }
  if (Array.isArray(p.value)) {
    return { ...base, value: isPick(p.field) ? p.value.map(String) : p.value.map(String).join('; ') };
  }
  return { ...base, value: String(p.value) };
}

const isPredicate = (c: Condition): c is Predicate => 'field' in c;
function flat(c: Condition): CondRow | null {
  if (isPredicate(c)) return rowOf(c, false);
  if ('not' in c && isPredicate(c.not)) return rowOf(c.not, true);
  return null;
}

/** Árvore da API → linhas do editor; `null` quando a árvore é complexa demais para o editor. */
export function fromCondition(c: Condition): { mode: MatchMode; rows: CondRow[] } | null {
  const single = flat(c);
  if (single) return { mode: 'all', rows: [single] };
  if ('all' in c || 'any' in c) {
    const kids = 'all' in c ? c.all : c.any;
    const rows = kids.map(flat);
    if (rows.some((r) => !r)) return null;
    return { mode: 'all' in c ? 'all' : 'any', rows: rows as CondRow[] };
  }
  return null;
}

function predicate(r: CondRow): Predicate | string {
  if (r.field === 'amount') {
    const a = parseMoney(String(r.value));
    if (a == null || a < 0) return t('informe o valor');
    if (r.op !== 'between') return { field: r.field, op: r.op, value: a };
    const b = parseMoney(r.value2);
    if (b == null || b < a) return t('informe o intervalo de valores (mínimo e máximo)');
    return { field: r.field, op: r.op, value: [a, b] };
  }
  if (r.op === 'in') {
    const list = Array.isArray(r.value) ? r.value : splitList(r.value);
    if (!list.length) return t('escolha ao menos um valor');
    return { field: r.field, op: 'in', value: list };
  }
  const v = (Array.isArray(r.value) ? (r.value[0] ?? '') : r.value).trim();
  if (!v) return t('preencha o valor de cada condição');
  if (r.op === 'regex') {
    try {
      new RegExp(v);
    } catch {
      return t('expressão regular inválida');
    }
  }
  return { field: r.field, op: r.op, value: v };
}

/** Linhas do editor → árvore da API, ou a primeira mensagem de erro. */
export function toCondition(mode: MatchMode, rows: CondRow[]): { condition: Condition } | { error: string } {
  if (!rows.length) return { error: t('adicione ao menos uma condição') };
  const parts: Condition[] = [];
  for (const r of rows) {
    const p = predicate(r);
    if (typeof p === 'string') return { error: p };
    parts.push(r.negate ? { not: p } : p);
  }
  return { condition: parts.length === 1 ? parts[0]! : mode === 'all' ? { all: parts } : { any: parts } };
}
