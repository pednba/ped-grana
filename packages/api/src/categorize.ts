/**
 * Categorização (documento interno, seções 2.8 e 2.9; marco 1.5b).
 *
 * - **Histórico do mesmo nome** (passo 2 da ordem regra → histórico → IA → você): lançamento sem
 *   categoria cujo estabelecimento (ou, sem ele, a descrição normalizada) você já categorizou recebe a
 *   mesma categoria (`category_source = history`). Roda depois das regras, então regra sempre vence; roda
 *   também ao abrir o banco, quando você categoriza um à mão e antes de cada lote da IA, que assim só
 *   recebe os indefinidos.
 * - **Escopo ao trocar a categoria**: só esta; todas de "X" já importadas; todas de "X" e as próximas
 *   (cria uma regra `set_category` retroativa, que o motor aplica e sabe desfazer). Lançamento com
 *   categoria escolhida à mão nunca é tocado.
 * - **Desfazer**: as alterações em bloco rodam com o ator `user:cat:<op>`; desfazer lê o audit_log da
 *   operação e restaura só o que ainda está como a operação deixou (e exclui a regra criada, se houver).
 */
import {
  matches,
  systemTreatment,
  ulid,
  withoutTrailingDate,
  type Condition,
  type RuleAction,
  type Treatment,
} from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  categoryScopeBody,
  ruleInput,
  sameNameFieldBody,
  TREATMENT_LABELS,
  type SameNameField,
  type CategoryChangeResult,
  type CategoryUndoResult,
  type SameNameInfo,
} from '@ped/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { normalizeForAi, settleAi } from './ai';
import { conflict, HttpError, notFound } from './errors';
import { insertRule, kindOf, loadTxs, reconcile, sameKeyMerchants, type Loaded } from './rules';

const { transactions: t, categories, people, rules, auditLog } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
export const HISTORY_ACTOR = 'history';
const opActor = (opId: string) => `user:cat:${opId}`;
/** Regras de "todas e as próximas" passam à frente das regras comuns (prioridade padrão 100). */
const SAME_NAME_PRIORITY = 50;
const SAME_NAME_JUSTIFICATION = 'Criada ao escolher "todas e as próximas" no lançamento.';

type SameNameAction =
  | { type: 'set_category'; categoryId: string | null }
  | { type: 'set_person'; personId: string | null }
  | { type: 'set_treatment'; treatment: string };

/**
 * "Todas e as próximas": uma regra só por nome. Se já existe a regra desse atalho para o mesmo nome (mesma
 * condição), a ação entra nela (trocando a do mesmo tipo) em vez de criar outra; a alteração fica no
 * audit_log da operação, e desfazer devolve as ações de antes.
 */
function upsertSameNameRule(tx: Db, s: SameName, action: SameNameAction): string {
  const conditionsJson = JSON.stringify(s.condition);
  const existing = tx
    .select()
    .from(rules)
    .where(
      and(
        isNull(rules.deletedAt),
        eq(rules.isSystem, false),
        eq(rules.priority, SAME_NAME_PRIORITY),
        eq(rules.conditionsJson, conditionsJson),
        sql`${rules.justification} LIKE 'Criada ao escolher "todas e as próximas"%'`,
      ),
    )
    .orderBy(rules.createdAt)
    .get();
  const label = s.name.length > 60 ? `${s.name.slice(0, 59)}…` : s.name;
  if (!existing) {
    const what = { set_category: 'Categoria', set_person: 'Pessoa', set_treatment: 'Tratamento' }[
      action.type
    ];
    return insertRule(
      tx,
      ruleInput.parse({
        name: `${what} de "${label}"`,
        priority: SAME_NAME_PRIORITY,
        conditions: s.condition,
        actions: [action],
        applyMode: 'retroactive',
        justification: SAME_NAME_JUSTIFICATION,
      }),
    );
  }
  const before = JSON.parse(existing.actionsJson) as { type: string }[];
  const actions = ruleInput.shape.actions.parse([...before.filter((a) => a.type !== action.type), action]);
  tx.update(rules)
    .set({
      name: `Regra de "${label}"`,
      actionsJson: JSON.stringify(actions),
      kind: kindOf(actions),
      enabled: true,
      version: sql`${rules.version} + 1`,
      updatedAt: NOW,
    })
    .where(eq(rules.id, existing.id))
    .run();
  return existing.id;
}

function categoryValues(categoryId: string | null, source: 'user' | 'history' = 'user') {
  return categoryId
    ? { categoryId, categoryStatus: 'confirmed' as const, categorySource: source, categoryConfidence: null }
    : { categoryId: null, categoryStatus: 'none' as const, categorySource: null, categoryConfidence: null };
}

function liveCategory(db: Db, id: string): boolean {
  const row = db.select({ d: categories.deletedAt }).from(categories).where(eq(categories.id, id)).get();
  return !!row && !row.d;
}

// ---------------------------------------------------------------------------------------------------------
// Histórico do estabelecimento

/** Chave do "mesmo nome": o estabelecimento, ou a descrição normalizada quando não há estabelecimento. */
export function historyKey(r: { merchantId: string | null; descriptionRaw: string }): string | null {
  if (r.merchantId) return `m:${r.merchantId}`;
  const d = normalizeForAi(r.descriptionRaw);
  return d ? `d:${d}` : null;
}

/**
 * Aplica o histórico aos lançamentos sem categoria (os dados, ou todos quando `txIds` falta). A categoria
 * vem do lançamento mais recente com o mesmo nome (estabelecimento ou, sem ele, descrição normalizada)
 * categorizado por você. Devolve quantos mudaram.
 */
export function applyHistory(db: Db, txIds?: string[]): number {
  if (txIds && !txIds.length) return 0;
  const cols = { id: t.id, merchantId: t.merchantId, descriptionRaw: t.descriptionRaw };
  const empty = and(isNull(t.deletedAt), isNull(t.categoryId));
  const targets: { id: string; key: string }[] = [];
  const chunks = txIds
    ? Array.from({ length: Math.ceil(txIds.length / 500) }, (_, i) => txIds.slice(i * 500, i * 500 + 500))
    : [null];
  for (const chunk of chunks) {
    for (const r of db
      .select(cols)
      .from(t)
      .where(chunk ? and(empty, inArray(t.id, chunk)) : empty)
      .all()) {
      const key = historyKey(r);
      if (key) targets.push({ id: r.id, key });
    }
  }
  if (!targets.length) return 0;
  const wanted = new Set(targets.map((x) => x.key));
  const known = new Map<string, string>();
  const rows = db
    .select({ ...cols, categoryId: t.categoryId })
    .from(t)
    .innerJoin(categories, eq(categories.id, t.categoryId))
    .where(and(eq(t.categorySource, 'user'), isNull(t.deletedAt), isNull(categories.deletedAt)))
    .orderBy(desc(t.updatedAt), desc(t.id))
    .all();
  for (const r of rows) {
    const key = historyKey(r);
    if (key && wanted.has(key) && !known.has(key)) known.set(key, r.categoryId!);
  }
  if (!known.size) return 0;
  let changed = 0;
  withActor(db, HISTORY_ACTOR, (tx) => {
    for (const x of targets) {
      const cat = known.get(x.key);
      if (!cat) continue;
      changed += tx
        .update(t)
        .set({ ...categoryValues(cat, 'history'), version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(and(eq(t.id, x.id), isNull(t.categoryId)))
        .run().changes;
    }
  });
  return changed;
}

// ---------------------------------------------------------------------------------------------------------
// Mesmo nome

interface SameName {
  self: Loaded;
  name: string;
  matchBy: SameNameInfo['matchBy'];
  condition: Condition;
  /** Outros que podem mudar (categoria não escolhida à mão). */
  others: Loaded[];
  manual: number;
  /** Todos os outros do mesmo nome, para pessoa e tratamento. */
  same: Loaded[];
}

/** Escolhido à mão (ou fixo pelo sistema): "todas" não muda. */
const fixedFor = (field: SameNameField, l: Loaded) =>
  field === 'person' ? l.facts.personLocked : l.facts.treatmentLocked || systemTreatment(l.row.kind) !== null;

function sameName(db: Db, id: string): SameName {
  const self = loadTxs(db, [id])[0];
  if (!self) throw notFound('lançamento');
  const merchant = self.facts.merchant;
  const matchBy = merchant ? 'merchant' : 'description';
  // Sem a data no fim (Pix do extrato): todos os dias do mesmo nome entram juntos.
  const name = withoutTrailingDate(merchant ?? self.facts.description);
  // Só a mesma direção: "TED … CAIXA" enviada e recebida são coisas diferentes (uma TED recebida marcada como
  // Pessoal junto com a enviada abatia as despesas do mês).
  const direction = self.row.direction;
  const condition: Condition = {
    all: [
      { field: matchBy, op: 'equals', value: name },
      { field: 'direction', op: 'equals', value: direction },
    ],
  };
  // Mesmo estabelecimento: busca pelo id. Sem estabelecimento: compara a descrição normalizada.
  // Estabelecimentos do mesmo nome (sem a data no fim) contam juntos.
  const pool = self.row.merchantId
    ? loadTxs(
        db,
        db
          .select({ id: t.id })
          .from(t)
          .where(and(inArray(t.merchantId, sameKeyMerchants(db, name)), isNull(t.deletedAt)))
          .all()
          .map((r) => r.id),
      )
    : loadTxs(db);
  const same = pool.filter((l) => l.row.id !== id && matches(l.facts, condition));
  return {
    self,
    name,
    matchBy,
    condition,
    others: same.filter((l) => !l.facts.categoryByUser),
    manual: same.filter((l) => l.facts.categoryByUser).length,
    same,
  };
}

export function sameNameInfo(db: Db, id: string): SameNameInfo {
  const s = sameName(db, id);
  const count = (field: SameNameField) => {
    const fixed = s.same.filter((l) => fixedFor(field, l)).length;
    return { others: s.same.length - fixed, manual: fixed };
  };
  return {
    name: s.name,
    matchBy: s.matchBy,
    others: s.others.length,
    manual: s.manual,
    byField: { person: count('person'), treatment: count('treatment') },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Pessoa e tratamento com escopo (mesmo modelo da categoria, inclusive o desfazer em bloco)

export function setSameNameField(db: Db, id: string, body: unknown): CategoryChangeResult {
  const v = sameNameFieldBody.parse(body);
  const s = sameName(db, id);
  const row = s.self.row;
  if (row.version !== v.version) throw conflict();
  let values: Partial<typeof t.$inferInsert>;
  if (v.field === 'person') {
    if (v.value) {
      const p = db.select({ id: people.id }).from(people).where(eq(people.id, v.value)).get();
      if (!p) throw new HttpError(400, 'pessoa não encontrada');
    }
    values = { personId: v.value, personSource: 'user' };
  } else {
    if (!v.value || !(v.value in TREATMENT_LABELS)) throw new HttpError(400, 'tratamento inválido');
    if (systemTreatment(row.kind)) {
      throw new HttpError(422, 'pagamento de fatura é sempre transferência (regra do sistema)');
    }
    values = { treatment: v.value as Treatment, treatmentSource: 'user', treatmentLocked: true };
  }
  const bumpTx = (tx: Db, txId: string, version: number | null) =>
    tx
      .update(t)
      .set({ ...values, version: sql`${t.version} + 1`, updatedAt: NOW })
      .where(version === null ? eq(t.id, txId) : and(eq(t.id, txId), eq(t.version, version)))
      .run().changes;

  if (v.scope === 'one') {
    withActor(db, 'user', (tx) => {
      if (bumpTx(tx, id, v.version) !== 1) throw conflict();
    });
    settleAi(db);
    return { changed: 1, opId: null, ruleId: null };
  }
  const opId = ulid();
  let changed = 0;
  let ruleId: string | null = null;
  withActor(db, opActor(opId), (tx) => {
    if (bumpTx(tx, id, v.version) !== 1) throw conflict();
    changed++;
    if (v.scope === 'all') {
      for (const o of s.same) {
        if (fixedFor(v.field, o)) continue;
        const already = v.field === 'person' ? o.row.personId === v.value : o.row.treatment === v.value;
        if (already) continue;
        changed += bumpTx(tx, o.row.id, null);
      }
    } else {
      ruleId = upsertSameNameRule(
        tx,
        s,
        v.field === 'person'
          ? { type: 'set_person', personId: v.value }
          : { type: 'set_treatment', treatment: v.value! },
      );
    }
  });
  if (ruleId) changed += reconcile(db);
  settleAi(db);
  return { changed, opId, ruleId };
}

// ---------------------------------------------------------------------------------------------------------
// Troca de categoria com escopo

export function setCategory(db: Db, id: string, body: unknown): CategoryChangeResult {
  const v = categoryScopeBody.parse(body);
  const s = sameName(db, id);
  const row = s.self.row;
  if (row.version !== v.version) throw conflict();
  if (v.categoryId && !liveCategory(db, v.categoryId)) throw new HttpError(400, 'categoria não encontrada');

  const bumpTx = (tx: Db, txId: string, version: number | null) => {
    const res = tx
      .update(t)
      .set({ ...categoryValues(v.categoryId), version: sql`${t.version} + 1`, updatedAt: NOW })
      .where(version === null ? eq(t.id, txId) : and(eq(t.id, txId), eq(t.version, version)))
      .run();
    return res.changes;
  };

  if (v.scope === 'one') {
    withActor(db, 'user', (tx) => {
      if (bumpTx(tx, id, v.version) !== 1) throw conflict();
    });
    // Os outros do mesmo nome ainda sem categoria aprendem com esta escolha (histórico, não regra).
    const learned = v.categoryId ? applyHistory(db) : 0;
    settleAi(db);
    return { changed: 1 + learned, opId: null, ruleId: null };
  }

  const opId = ulid();
  let changed = 0;
  let ruleId: string | null = null;
  withActor(db, opActor(opId), (tx) => {
    if (bumpTx(tx, id, v.version) !== 1) throw conflict();
    changed++;
    if (v.scope === 'all') {
      for (const o of s.others) {
        if (o.row.categoryId === v.categoryId && o.row.categorySource === 'user') continue;
        changed += bumpTx(tx, o.row.id, null);
      }
    } else {
      ruleId = upsertSameNameRule(tx, s, { type: 'set_category', categoryId: v.categoryId });
    }
  });
  if (ruleId) changed += reconcile(db);
  settleAi(db);
  return { changed, opId, ruleId };
}

// ---------------------------------------------------------------------------------------------------------
// Desfazer

/** Colunas que o desfazer em bloco restaura (categoria, pessoa e tratamento), com o nome no schema. */
const UNDO_COLS = {
  category_id: 'categoryId',
  category_status: 'categoryStatus',
  category_source: 'categorySource',
  category_confidence: 'categoryConfidence',
  person_id: 'personId',
  person_source: 'personSource',
  treatment: 'treatment',
  treatment_source: 'treatmentSource',
  treatment_locked: 'treatmentLocked',
} as const;
type UndoCol = keyof typeof UNDO_COLS;
/** A auditoria guarda booleanos como 0/1. */
const norm = (x: unknown) => (x === true ? 1 : x === false ? 0 : (x ?? null));

export function undoCategoryChange(db: Db, opId: string): CategoryUndoResult {
  const entries = db
    .select()
    .from(auditLog)
    .where(eq(auditLog.actor, opActor(opId)))
    .orderBy(auditLog.id)
    .all();
  if (!entries.length) throw notFound('alteração');
  let restored = 0;
  let skipped = 0;
  const ruleIds: string[] = [];
  let ruleUpdates = 0;
  const touched = new Set<string>();
  withActor(db, 'user', (tx) => {
    for (const e of entries) {
      if (e.entity === 'rules' && e.action === 'insert') {
        ruleIds.push(e.entityId);
        continue;
      }
      // Ação acrescentada a uma regra que já existia: volta às ações (e ao nome) de antes.
      if (e.entity === 'rules' && e.action === 'update') {
        const before = JSON.parse(e.beforeJson ?? '{}') as Record<string, unknown>;
        const after = JSON.parse(e.afterJson ?? '{}') as Record<string, unknown>;
        const cur = tx.select().from(rules).where(eq(rules.id, e.entityId)).get();
        if (!cur || cur.deletedAt || typeof before.actions_json !== 'string') continue;
        if (cur.actionsJson === before.actions_json) continue;
        if (cur.actionsJson !== after.actions_json) {
          skipped++;
          continue;
        }
        const actions = JSON.parse(before.actions_json) as RuleAction[];
        tx.update(rules)
          .set({
            name: typeof before.name === 'string' ? before.name : cur.name,
            actionsJson: before.actions_json,
            kind: kindOf(actions),
            version: sql`${rules.version} + 1`,
            updatedAt: NOW,
          })
          .where(eq(rules.id, e.entityId))
          .run();
        ruleUpdates++;
        continue;
      }
      if (e.entity !== 'transactions' || e.action !== 'update' || touched.has(e.entityId)) continue;
      touched.add(e.entityId);
      const before = JSON.parse(e.beforeJson ?? '{}') as Record<string, unknown>;
      const after = JSON.parse(e.afterJson ?? '{}') as Record<string, unknown>;
      const cols = (Object.keys(UNDO_COLS) as UndoCol[]).filter((c) => norm(before[c]) !== norm(after[c]));
      if (!cols.length) continue;
      const cur = tx.select().from(t).where(eq(t.id, e.entityId)).get();
      const equals = (x: Record<string, unknown>) =>
        !!cur && cols.every((c) => norm(cur[UNDO_COLS[c]]) === norm(x[c]));
      // Já está como antes (desfeito antes): não conta.
      if (equals(before)) continue;
      if (!equals(after)) {
        skipped++;
        continue;
      }
      const values: Record<string, unknown> = {};
      for (const c of cols) {
        const b = before[c] ?? null;
        values[UNDO_COLS[c]] = c === 'treatment_locked' ? !!b : b;
      }
      tx.update(t)
        .set({ ...values, version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(eq(t.id, e.entityId))
        .run();
      restored++;
    }
    for (const r of ruleIds) {
      tx.update(rules)
        .set({ deletedAt: NOW, enabled: false, version: sql`${rules.version} + 1`, updatedAt: NOW })
        .where(and(eq(rules.id, r), isNull(rules.deletedAt)))
        .run();
    }
  });
  // Excluir a regra desfaz as aplicações dela (o motor restaura o estado anterior de cada lançamento).
  if (ruleIds.length || ruleUpdates) restored += reconcile(db);
  if (!restored && !skipped) throw new HttpError(409, 'esta alteração já foi desfeita');
  return { restored, skipped };
}

export function registerCategorize(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get<P>('/api/transactions/:id/same-name', opts, async (req) => sameNameInfo(getDb(), req.params.id));
  app.post<P>('/api/transactions/:id/category', opts, async (req) =>
    setCategory(getDb(), req.params.id, req.body),
  );
  app.post<P>('/api/transactions/:id/same-name', opts, async (req) =>
    setSameNameField(getDb(), req.params.id, req.body),
  );
  app.post<P>('/api/category-changes/:id/undo', opts, async (req) =>
    undoCategoryChange(getDb(), req.params.id),
  );
}
