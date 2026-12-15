/**
 * Regras (documento interno, seção 2.5; marco 1.5a). O motor puro (@ped/core) diz o que as regras definem
 * para cada lançamento; aqui isso vira escrita reversível:
 *
 * - `reconcile` compara o plano com as aplicações ativas (rule_applications) e desfaz o que deixou de
 *   valer antes de aplicar o que passou a valer. Criar, editar, desativar ou excluir uma regra é só
 *   salvar a regra e reconciliar; nada é apagado (tag e revisão também voltam ao estado anterior).
 * - Cada aplicação grava antes/depois e roda com o ator `rule:<id>`, então aparece no histórico.
 * - Aplicação desfeita pelo usuário (log da regra) não é reaplicada.
 * - Dry-run: o mesmo cálculo sem gravar, com contagem, soma dos valores e amostra das mudanças.
 */
import {
  applicationKey,
  planApplications,
  planRules,
  matches,
  nameKey,
  sortRules,
  ulid,
  type Condition,
  type PlannedApplication,
  type RuleAction,
  type RuleDef,
  type Treatment,
  type TxFacts,
} from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  ruleInput,
  rulePatch,
  TREATMENT_LABELS,
  type RuleApplicationInfo,
  type RuleInfo,
  type RuleKind,
  type RulePreview,
} from '@ped/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { capturedSql, originOf } from './captured';
import { conflict, HttpError, notFound } from './errors';
import { dismissClassifiedAi } from './ai';
import { detectCardPayments } from './card-payments';
import { closeClassifiedPix, pairOwnTransfers } from './transfer-pairing';

const {
  rules,
  ruleApplications: apps,
  transactions: t,
  transactionTags,
  merchants,
  cardPlastics,
  categories,
  people,
  tags,
  reviewQueue,
} = schema;

const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const nowIso = () => new Date().toISOString();

type Action = PlannedApplication['action'];
type AppRow = typeof apps.$inferSelect;
type TxRow = typeof t.$inferSelect;

// ---------------------------------------------------------------------------------------------------------
// Leitura

interface LoadedRule extends RuleDef {
  version: number;
}

function toDef(r: typeof rules.$inferSelect): LoadedRule {
  return {
    id: r.id,
    priority: r.priority,
    conditions: JSON.parse(r.conditionsJson) as Condition,
    actions: JSON.parse(r.actionsJson) as RuleAction[],
    applyMode: r.applyMode,
    effectiveFrom: r.effectiveFrom,
    version: r.version,
  };
}

function activeRules(db: Db): LoadedRule[] {
  return db
    .select()
    .from(rules)
    .where(and(eq(rules.enabled, true), isNull(rules.deletedAt)))
    .all()
    .map(toDef);
}

export interface Loaded {
  facts: TxFacts;
  row: TxRow;
}

/** Lançamentos ativos (não excluídos) com os fatos que as condições enxergam. */
export function loadTxs(db: Db, ids?: string[]): Loaded[] {
  const base = db
    .select({ row: t, merchant: merchants.name, last4: cardPlastics.last4, captured: capturedSql })
    .from(t)
    .leftJoin(merchants, eq(merchants.id, t.merchantId))
    .leftJoin(cardPlastics, eq(cardPlastics.id, t.plasticId));
  const out: Loaded[] = [];
  const chunks = ids
    ? Array.from({ length: Math.ceil(ids.length / 500) }, (_, i) => ids.slice(i * 500, i * 500 + 500))
    : [null];
  for (const chunk of chunks) {
    const where = chunk ? and(isNull(t.deletedAt), inArray(t.id, chunk)) : isNull(t.deletedAt);
    for (const r of base.where(where).all()) {
      const row = r.row;
      out.push({
        row,
        facts: {
          id: row.id,
          description: row.descriptionRaw,
          merchant: r.merchant,
          counterparty: row.counterparty,
          notes: row.notes,
          cardId: row.cardId,
          plasticLast4: r.last4,
          accountId: row.accountId,
          personId: row.personId,
          categoryId: row.categoryId,
          kind: row.kind,
          origin: originOf({ ...row, captured: r.captured }),
          direction: row.direction,
          amountCents: row.amountCents,
          createdAt: row.createdAt,
          treatmentLocked: row.treatmentLocked || row.treatmentSource === 'user',
          categoryByUser: row.categorySource === 'user',
          personLocked: row.personSource === 'user',
        },
      });
    }
  }
  return out;
}

/** Aplicações por lançamento: ativas e as desfeitas pelo usuário (que bloqueiam reaplicação). */
function appsByTx(db: Db, txIds?: string[]) {
  const active = new Map<string, AppRow[]>();
  const blocked = new Map<string, Set<string>>();
  const rows = db
    .select()
    .from(apps)
    .where(sql`${apps.revertedAt} IS NULL OR ${apps.revertedBy} = 'user'`)
    .all();
  const only = txIds ? new Set(txIds) : null;
  for (const a of rows) {
    if (only && !only.has(a.transactionId)) continue;
    if (a.revertedAt) {
      const s = blocked.get(a.transactionId) ?? new Set<string>();
      s.add(keyOf(a));
      blocked.set(a.transactionId, s);
    } else {
      const l = active.get(a.transactionId) ?? [];
      l.push(a);
      active.set(a.transactionId, l);
    }
  }
  return { active, blocked };
}

function valueOf(a: AppRow): string | null {
  const after = a.afterJson ? (JSON.parse(a.afterJson) as { value?: string | null }) : {};
  return after.value ?? null;
}
const keyOf = (a: AppRow) =>
  applicationKey({ ruleId: a.ruleId, action: a.action as Action, value: valueOf(a) });

interface Diff {
  revert: AppRow[];
  apply: PlannedApplication[];
}

function diffFor(l: Loaded, defs: RuleDef[], active: AppRow[], blocked: Set<string> | undefined): Diff {
  const planned = planApplications(planRules(l.facts, defs, blocked));
  const plannedKeys = new Set(planned.map(applicationKey));
  const activeKeys = new Set(active.map(keyOf));
  return {
    revert: active.filter((a) => !plannedKeys.has(keyOf(a))),
    apply: planned.filter((p) => !activeKeys.has(applicationKey(p))),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Escrita

interface TreatmentState {
  treatment: Treatment;
  source: TxRow['treatmentSource'];
  ruleId: string | null;
}
interface CategoryState {
  categoryId: string | null;
  status: TxRow['categoryStatus'];
  source: TxRow['categorySource'];
  confidence: number | null;
}
interface PersonState {
  personId: string | null;
  source: TxRow['personSource'];
}

function txRow(db: Db, id: string): TxRow {
  return db.select().from(t).where(eq(t.id, id)).get()!;
}

function bumpTx(db: Db, id: string, values: Record<string, unknown>) {
  db.update(t)
    .set({ ...values, version: sql`${t.version} + 1`, updatedAt: NOW })
    .where(eq(t.id, id))
    .run();
}

function hasTag(db: Db, txId: string, tagId: string) {
  return !!db
    .select({ x: transactionTags.tagId })
    .from(transactionTags)
    .where(and(eq(transactionTags.transactionId, txId), eq(transactionTags.tagId, tagId)))
    .get();
}

/** Aplica uma ação no lançamento e devolve o estado antes/depois para o log. */
function applyOne(db: Db, txId: string, p: PlannedApplication): { before: unknown; after: unknown } | null {
  const row = txRow(db, txId);
  switch (p.action) {
    case 'set_treatment': {
      if (row.treatmentLocked || row.treatmentSource === 'user') return null;
      const before: TreatmentState = {
        treatment: row.treatment,
        source: row.treatmentSource,
        ruleId: row.treatmentRuleId,
      };
      bumpTx(db, txId, { treatment: p.value, treatmentSource: 'rule', treatmentRuleId: p.ruleId });
      return { before, after: { value: p.value } };
    }
    case 'set_category': {
      if (row.categorySource === 'user') return null;
      const before: CategoryState = {
        categoryId: row.categoryId,
        status: row.categoryStatus,
        source: row.categorySource,
        confidence: row.categoryConfidence,
      };
      bumpTx(db, txId, {
        categoryId: p.value,
        categoryStatus: 'confirmed',
        categorySource: 'rule',
        categoryConfidence: null,
      });
      return { before, after: { value: p.value } };
    }
    case 'set_person': {
      if (row.personSource === 'user') return null;
      const before: PersonState = { personId: row.personId, source: row.personSource };
      bumpTx(db, txId, { personId: p.value, personSource: 'rule' });
      return { before, after: { value: p.value } };
    }
    case 'add_tag': {
      const had = hasTag(db, txId, p.value!);
      if (!had) db.insert(transactionTags).values({ transactionId: txId, tagId: p.value! }).run();
      return { before: { had }, after: { value: p.value } };
    }
    case 'require_review': {
      const reviewId = ulid();
      db.insert(reviewQueue)
        .values({
          id: reviewId,
          transactionId: txId,
          reason: 'rule_review',
          detailJson: JSON.stringify({ ruleId: p.ruleId }),
        })
        .run();
      const before = { reviewStatus: row.reviewStatus };
      if (row.reviewStatus !== 'pending') bumpTx(db, txId, { reviewStatus: 'pending' });
      return { before, after: { value: null, reviewId } };
    }
  }
}

/** Desfaz uma aplicação, só se o lançamento ainda estiver como a regra deixou. */
function revertOne(db: Db, a: AppRow) {
  const row = txRow(db, a.transactionId);
  const before = a.beforeJson ? (JSON.parse(a.beforeJson) as Record<string, unknown>) : {};
  const value = valueOf(a);
  switch (a.action as Action) {
    case 'set_treatment': {
      const b = before as unknown as TreatmentState;
      if (row.treatmentSource === 'rule' && row.treatmentRuleId === a.ruleId && !row.treatmentLocked) {
        bumpTx(db, row.id, { treatment: b.treatment, treatmentSource: b.source, treatmentRuleId: b.ruleId });
      }
      break;
    }
    case 'set_category': {
      const b = before as unknown as CategoryState;
      if (row.categorySource === 'rule' && row.categoryId === value) {
        bumpTx(db, row.id, {
          categoryId: b.categoryId,
          categoryStatus: b.status,
          categorySource: b.source,
          categoryConfidence: b.confidence,
        });
      }
      break;
    }
    case 'set_person': {
      const b = before as unknown as PersonState;
      if (row.personSource === 'rule' && row.personId === value) {
        bumpTx(db, row.id, { personId: b.personId, personSource: b.source });
      }
      break;
    }
    case 'add_tag': {
      if (!before.had && value) {
        db.delete(transactionTags)
          .where(and(eq(transactionTags.transactionId, row.id), eq(transactionTags.tagId, value)))
          .run();
      }
      break;
    }
    case 'require_review': {
      const reviewId = (JSON.parse(a.afterJson ?? '{}') as { reviewId?: string }).reviewId;
      if (reviewId) {
        db.update(reviewQueue)
          .set({
            status: 'dismissed',
            resolutionJson: JSON.stringify({ by: 'rule_reverted', ruleId: a.ruleId }),
            version: sql`${reviewQueue.version} + 1`,
            updatedAt: NOW,
          })
          .where(and(eq(reviewQueue.id, reviewId), eq(reviewQueue.status, 'open')))
          .run();
      }
      const open = db
        .select({ id: reviewQueue.id })
        .from(reviewQueue)
        .where(and(eq(reviewQueue.transactionId, row.id), eq(reviewQueue.status, 'open')))
        .get();
      if (!open && before.reviewStatus === 'reviewed' && row.reviewStatus === 'pending') {
        bumpTx(db, row.id, { reviewStatus: 'reviewed' });
      }
      break;
    }
  }
}

function inTransaction<T>(db: Db, fn: () => T): T {
  return db.$client.transaction(fn)();
}

/** Estabelecimentos com o mesmo nome, ignorando caixa, acento e a data no fim ("PIX … 24/11"). */
export function sameKeyMerchants(db: Db, name: string): string[] {
  const k = nameKey(name);
  return db
    .select({ id: merchants.id, name: merchants.name })
    .from(merchants)
    .all()
    .filter((m) => nameKey(m.name) === k)
    .map((m) => m.id);
}

/**
 * Reconcilia os lançamentos (todos, ou só `txIds`) com as regras ativas. Devolve quantos mudaram.
 * Cada ação roda com o ator da regra, para o histórico mostrar quem fez.
 */
export function reconcile(db: Db, txIds?: string[]): number {
  if (txIds && !txIds.length) return 0;
  const defs = activeRules(db);
  const versions = new Map(defs.map((d) => [d.id, d.version]));
  const loaded = loadTxs(db, txIds);
  const { active, blocked } = appsByTx(db, txIds);
  let changed = 0;
  inTransaction(db, () => {
    for (const l of loaded) {
      const d = diffFor(l, defs, active.get(l.row.id) ?? [], blocked.get(l.row.id));
      if (!d.revert.length && !d.apply.length) continue;
      changed++;
      for (const a of d.revert) {
        withActor(db, `rule:${a.ruleId}`, (tx) => {
          revertOne(tx, a);
          tx.update(apps)
            .set({ revertedAt: nowIso(), revertedBy: 'rule_change' })
            .where(eq(apps.id, a.id))
            .run();
        });
      }
      for (const p of d.apply) {
        withActor(db, `rule:${p.ruleId}`, (tx) => {
          const res = applyOne(tx, l.row.id, p);
          if (!res) return;
          tx.insert(apps)
            .values({
              id: ulid(),
              ruleId: p.ruleId,
              ruleVersion: versions.get(p.ruleId) ?? 1,
              transactionId: l.row.id,
              action: p.action,
              beforeJson: JSON.stringify(res.before),
              afterJson: JSON.stringify(res.after),
            })
            .run();
        });
      }
    }
  });
  // Boletos de fatura: globais, porque a fatura que confirma o valor pode chegar depois do extrato.
  detectCardPayments(db);
  pairOwnTransfers(db, txIds);
  closeClassifiedPix(db);
  dismissClassifiedAi(db);
  return changed;
}

/** Desfaz uma aplicação a pedido do usuário; ela não volta a ser aplicada. */
export function revertApplication(db: Db, ruleId: string, appId: string): void {
  const a = db
    .select()
    .from(apps)
    .where(and(eq(apps.id, appId), eq(apps.ruleId, ruleId)))
    .get();
  if (!a) throw notFound('aplicação');
  if (a.revertedAt) throw new HttpError(409, 'esta aplicação já foi desfeita');
  withActor(db, 'user', (tx) => {
    revertOne(tx, a);
    tx.update(apps).set({ revertedAt: nowIso(), revertedBy: 'user' }).where(eq(apps.id, a.id)).run();
  });
  // Outra regra pode passar a valer para este lançamento.
  reconcile(db, [a.transactionId]);
}

// ---------------------------------------------------------------------------------------------------------
// Dry-run

function names(db: Db) {
  const m = new Map<string, string>();
  for (const r of db.select({ id: categories.id, name: categories.name }).from(categories).all())
    m.set(r.id, r.name);
  for (const r of db.select({ id: people.id, name: people.name }).from(people).all()) m.set(r.id, r.name);
  for (const r of db.select({ id: tags.id, name: tags.name }).from(tags).all()) m.set(r.id, r.name);
  return m;
}

/** Estado efetivo depois do diff, para descrever a mudança como o usuário a vê. */
function describe(l: Loaded, d: Diff, n: Map<string, string>): string[] {
  const row = l.row;
  const out: string[] = [];
  const reverted = (action: Action) => d.revert.find((a) => a.action === action);
  const applied = (action: Action) => d.apply.find((a) => a.action === action);
  const label = (id: string | null) => (id ? (n.get(id) ?? id) : '—');

  let treatment = row.treatment as string;
  const rt = reverted('set_treatment');
  if (rt && row.treatmentSource === 'rule')
    treatment = (JSON.parse(rt.beforeJson!) as TreatmentState).treatment;
  const at = applied('set_treatment');
  if (at && !row.treatmentLocked && row.treatmentSource !== 'user') treatment = at.value!;
  if (treatment !== row.treatment) {
    out.push(
      `Tratamento: ${TREATMENT_LABELS[row.treatment] ?? row.treatment} → ${TREATMENT_LABELS[treatment] ?? treatment}`,
    );
  }

  let category = row.categoryId;
  const rc = reverted('set_category');
  if (rc && row.categorySource === 'rule')
    category = (JSON.parse(rc.beforeJson!) as CategoryState).categoryId;
  const ac = applied('set_category');
  if (ac && row.categorySource !== 'user') category = ac.value;
  if (category !== row.categoryId) out.push(`Categoria: ${label(row.categoryId)} → ${label(category)}`);

  let person = row.personId;
  const rp = reverted('set_person');
  if (rp && row.personSource === 'rule') person = (JSON.parse(rp.beforeJson!) as PersonState).personId;
  const ap = applied('set_person');
  if (ap && row.personSource !== 'user') person = ap.value;
  if (person !== row.personId) out.push(`Pessoa: ${label(row.personId)} → ${label(person)}`);

  for (const a of d.apply.filter((x) => x.action === 'add_tag')) out.push(`Tag + ${label(a.value)}`);
  for (const a of d.revert.filter((x) => x.action === 'add_tag')) {
    if (!(JSON.parse(a.beforeJson ?? '{}') as { had?: boolean }).had) out.push(`Tag − ${label(valueOf(a))}`);
  }
  if (d.apply.some((a) => a.action === 'require_review')) out.push('Vai para revisão');
  if (d.revert.some((a) => a.action === 'require_review')) out.push('Sai da revisão');
  return out;
}

const previewBody = z.object({ id: z.string().optional(), rule: ruleInput });

export function previewRule(db: Db, body: unknown): RulePreview {
  const v = previewBody.parse(body);
  let existing: typeof rules.$inferSelect | undefined;
  if (v.id) {
    existing = db.select().from(rules).where(eq(rules.id, v.id)).get();
    if (!existing || existing.deletedAt) throw notFound('regra');
  }
  const id = v.id ?? 'preview';
  const candidate: RuleDef = {
    id,
    priority: v.rule.priority,
    conditions: v.rule.conditions,
    actions: v.rule.actions,
    applyMode: v.rule.applyMode,
    effectiveFrom: effectiveFromFor(v.rule.applyMode, existing),
  };
  const defs: RuleDef[] = activeRules(db).filter((d) => d.id !== id);
  if (v.rule.enabled) defs.push(candidate);
  const loaded = loadTxs(db);
  const { active, blocked } = appsByTx(db);
  const n = names(db);
  const hits: { l: Loaded; changes: string[] }[] = [];
  let matched = 0;
  for (const l of loaded) {
    if (v.rule.enabled && matches(l.facts, candidate.conditions)) matched++;
    const d = diffFor(l, defs, active.get(l.row.id) ?? [], blocked.get(l.row.id));
    if (!d.revert.length && !d.apply.length) continue;
    const changes = describe(l, d, n);
    if (changes.length) hits.push({ l, changes });
  }
  hits.sort((a, b) => (a.l.row.competenceDate < b.l.row.competenceDate ? 1 : -1));
  return {
    changed: hits.length,
    matched,
    totalCents: hits.reduce((s, h) => s + h.l.row.amountCents, 0),
    sample: hits.slice(0, 20).map((h) => ({
      id: h.l.row.id,
      date: h.l.row.competenceDate,
      description: h.l.row.descriptionRaw,
      amountCents: h.l.row.amountCents,
      changes: h.changes,
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------
// CRUD

function effectiveFromFor(mode: 'retroactive' | 'future_only', existing?: typeof rules.$inferSelect) {
  if (mode === 'retroactive') return null;
  return existing?.applyMode === 'future_only' && existing.effectiveFrom ? existing.effectiveFrom : nowIso();
}

export function kindOf(actions: RuleAction[]): RuleKind {
  for (const a of actions) {
    if (a.type === 'set_treatment') return a.treatment === 'dependent' ? 'dependent' : 'exclusion';
  }
  if (actions.some((a) => a.type === 'set_category')) return 'categorization';
  if (actions.some((a) => a.type === 'require_review')) return 'review';
  return 'categorization';
}

function assertRefs(db: Db, actions: RuleAction[]) {
  for (const a of actions) {
    const [table, id, what] =
      a.type === 'set_category'
        ? [categories, a.categoryId, 'categoria']
        : a.type === 'set_person'
          ? [people, a.personId, 'pessoa']
          : a.type === 'add_tag'
            ? [tags, a.tagId, 'tag']
            : [null, null, null];
    if (table && !db.select({ id: table.id }).from(table).where(eq(table.id, id!)).get()) {
      throw new HttpError(400, `${what} não encontrada`);
    }
  }
}

/** Regras de sistema: fixas no código, listadas para transparência. */
const SYSTEM_RULES: Omit<RuleInfo, 'applied'>[] = [
  {
    id: 'system:card_payment',
    name: 'Pagamento de fatura é transferência',
    kind: 'exclusion',
    priority: 0,
    enabled: true,
    isSystem: true,
    conditions: { field: 'kind', op: 'equals', value: 'card_payment' },
    actions: [{ type: 'set_treatment', treatment: 'transfer' }],
    applyMode: 'retroactive',
    effectiveFrom: null,
    justification: 'O gasto já está nas compras da fatura; contar o pagamento duplicaria.',
    createdAt: '',
    version: 1,
  },
  {
    id: 'system:dependent',
    name: 'Cartão adicional de dependente é dependente',
    kind: 'dependent',
    priority: 0,
    enabled: true,
    isSystem: true,
    conditions: { field: 'person', op: 'equals', value: 'dependente' },
    actions: [{ type: 'set_treatment', treatment: 'dependent' }],
    applyMode: 'retroactive',
    effectiveFrom: null,
    justification:
      'Compras no plástico de uma pessoa cadastrada como dependente (ex.: Titularidade = Adicional).',
    createdAt: '',
    version: 1,
  },
];

export function listRules(db: Db): RuleInfo[] {
  const counts = new Map(
    db
      .select({ ruleId: apps.ruleId, n: sql<number>`count(DISTINCT ${apps.transactionId})` })
      .from(apps)
      .innerJoin(t, eq(t.id, apps.transactionId))
      .where(and(isNull(apps.revertedAt), isNull(t.deletedAt)))
      .groupBy(apps.ruleId)
      .all()
      .map((r) => [r.ruleId, r.n]),
  );
  const sys = (kind: 'card_payment' | 'dependent') =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(t)
      .where(
        and(
          isNull(t.deletedAt),
          kind === 'card_payment'
            ? eq(t.kind, 'card_payment')
            : and(eq(t.treatment, 'dependent'), eq(t.treatmentSource, 'default')),
        ),
      )
      .get()!.n;
  const user = sortRules(db.select().from(rules).where(isNull(rules.deletedAt)).all()).map((r): RuleInfo => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    priority: r.priority,
    enabled: r.enabled,
    isSystem: false,
    conditions: JSON.parse(r.conditionsJson) as Condition,
    actions: JSON.parse(r.actionsJson) as RuleAction[],
    applyMode: r.applyMode,
    effectiveFrom: r.effectiveFrom,
    justification: r.justification,
    applied: counts.get(r.id) ?? 0,
    createdAt: r.createdAt,
    version: r.version,
  }));
  return [
    { ...SYSTEM_RULES[0]!, applied: sys('card_payment') },
    { ...SYSTEM_RULES[1]!, applied: sys('dependent') },
    ...user,
  ];
}

/** Grava a regra (sem reconciliar). Quem chama define o ator. */
export function insertRule(tx: Db, v: z.output<typeof ruleInput>): string {
  const id = ulid();
  tx.insert(rules)
    .values({
      id,
      name: v.name,
      kind: kindOf(v.actions),
      priority: v.priority,
      enabled: v.enabled,
      conditionsJson: JSON.stringify(v.conditions),
      actionsJson: JSON.stringify(v.actions),
      applyMode: v.applyMode,
      effectiveFrom: effectiveFromFor(v.applyMode),
      justification: v.justification || null,
    })
    .run();
  return id;
}

export function createRule(db: Db, body: unknown): { id: string; changed: number } {
  const v = ruleInput.parse(body);
  assertRefs(db, v.actions);
  const id = withActor(db, 'user', (tx) => insertRule(tx, v));
  return { id, changed: reconcile(db) };
}

function loadRule(db: Db, id: string, version: number) {
  const r = db.select().from(rules).where(eq(rules.id, id)).get();
  if (!r || r.deletedAt) throw notFound('regra');
  if (r.isSystem) throw new HttpError(422, 'regra de sistema não pode ser alterada');
  if (r.version !== version) throw conflict();
  return r;
}

function bumpRule(db: Db, id: string, version: number, values: Record<string, unknown>) {
  const res = withActor(db, 'user', (tx) =>
    tx
      .update(rules)
      .set({ ...values, version: sql`${rules.version} + 1`, updatedAt: NOW })
      .where(and(eq(rules.id, id), eq(rules.version, version)))
      .run(),
  );
  if (res.changes !== 1) throw conflict();
}

export function updateRule(db: Db, id: string, body: unknown): { changed: number } {
  const v = rulePatch.parse(body);
  const r = loadRule(db, id, v.version);
  const values: Record<string, unknown> = {};
  if (v.name !== undefined) values.name = v.name;
  if (v.priority !== undefined) values.priority = v.priority;
  if (v.enabled !== undefined) values.enabled = v.enabled;
  if (v.conditions !== undefined) values.conditionsJson = JSON.stringify(v.conditions);
  if (v.actions !== undefined) {
    assertRefs(db, v.actions);
    Object.assign(values, { actionsJson: JSON.stringify(v.actions), kind: kindOf(v.actions) });
  }
  if (v.applyMode !== undefined) {
    Object.assign(values, { applyMode: v.applyMode, effectiveFrom: effectiveFromFor(v.applyMode, r) });
  }
  if (v.justification !== undefined) values.justification = v.justification || null;
  bumpRule(db, id, v.version, values);
  return { changed: reconcile(db) };
}

export function deleteRule(db: Db, id: string, body: unknown): { changed: number } {
  const { version } = z.object({ version: z.number().int().min(1) }).parse(body);
  loadRule(db, id, version);
  bumpRule(db, id, version, { deletedAt: NOW, enabled: false });
  return { changed: reconcile(db) };
}

export function listApplications(db: Db, ruleId: string): RuleApplicationInfo[] {
  if (!db.select({ id: rules.id }).from(rules).where(eq(rules.id, ruleId)).get()) throw notFound('regra');
  return db
    .select({ a: apps, date: t.competenceDate, description: t.descriptionRaw, amountCents: t.amountCents })
    .from(apps)
    .innerJoin(t, eq(t.id, apps.transactionId))
    .where(eq(apps.ruleId, ruleId))
    .orderBy(desc(apps.appliedAt), desc(apps.id))
    .limit(300)
    .all()
    .map((r) => ({
      id: r.a.id,
      transactionId: r.a.transactionId,
      date: r.date,
      description: r.description,
      amountCents: r.amountCents,
      action: r.a.action as RuleAction['type'],
      before: r.a.beforeJson ? (JSON.parse(r.a.beforeJson) as unknown) : null,
      after: r.a.afterJson ? (JSON.parse(r.a.afterJson) as unknown) : null,
      appliedAt: r.a.appliedAt,
      revertedAt: r.a.revertedAt,
      revertedBy: r.a.revertedBy,
    }));
}

export function registerRules(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get('/api/rules', opts, async () => listRules(getDb()));
  app.post('/api/rules/preview', opts, async (req) => previewRule(getDb(), req.body));
  app.post('/api/rules', opts, async (req, reply) => reply.code(201).send(createRule(getDb(), req.body)));
  app.patch<P>('/api/rules/:id', opts, async (req) => updateRule(getDb(), req.params.id, req.body));
  app.delete<P>('/api/rules/:id', opts, async (req) => deleteRule(getDb(), req.params.id, req.body));
  app.get<P>('/api/rules/:id/applications', opts, async (req) => listApplications(getDb(), req.params.id));
  app.post<{ Params: { id: string; appId: string } }>(
    '/api/rules/:id/applications/:appId/revert',
    opts,
    async (req) => {
      revertApplication(getDb(), req.params.id, req.params.appId);
      return { ok: true };
    },
  );
}
