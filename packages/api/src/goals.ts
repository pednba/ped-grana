/**
 * Metas: limite de despesa (total ou de categorias somadas) e alvo de receita por ciclo. O ciclo acompanha o
 * fechamento das faturas: vai do dia seguinte ao fechamento do mês anterior até o dia de fechamento do mês
 * (`goals.closingDay`; sem escolha, o fechamento mais comum entre os cartões; acima do último dia do mês
 * vale o último), pela data de competência. Conta como no Início: despesa do titular (`personal`), receita
 * efetiva, sem transferências, investimentos nem contas fora do Início.
 *
 * - O alvo de cada ciclo fica em `goal_cycles` (criado ao abrir as Metas; o valor base vale dali em diante).
 *   Um ajuste por ciclo (`adjust`), com o alvo original guardado.
 * - Sugestões do fechamento: calculadas uma vez por ciclo fechado a partir dos 3 últimos ciclos (baixar meta
 *   folgada, rever meta que estourou, criar meta de despesa total e das categorias que mais pesam); aceitar
 *   cria ou muda a meta, recusar não repete o mesmo assunto por 3 ciclos.
 * - Tudo passa por `withActor` (auditoria); nada apaga lançamento.
 */
import {
  addDays,
  addMonths,
  diffDays,
  monthOf,
  signed,
  systemTreatment,
  today as todayOf,
  ulid,
  formatBRL,
  cents,
  type LocalDate,
  type Treatment,
} from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  goalCreate,
  goalPatch,
  goalSettingsBody,
  goalSuggestionDecision,
  SPENDING_BY_PERSON,
  type GoalCycle,
  type GoalHistoryPoint,
  type GoalItem,
  type GoalKind,
  type GoalRecentCycle,
  type GoalState,
  type GoalSuggestion,
  type GoalsOverview,
} from '@ped/shared';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { conflict, HttpError, notFound } from './errors';

const {
  goals: g,
  goalCycles: gc,
  goalSuggestions: gs,
  settings,
  transactions: t,
  accounts,
  categories,
  statements,
} = schema;

export const GOALS_SETTINGS_KEY = 'goals';
const HISTORY = 6;
/** Ciclos fechados que embasam as sugestões. */
const WINDOW = 3;
/** Sugestões pendentes ao mesmo tempo. */
const MAX_PENDING = 3;
const SPEND: readonly Treatment[] = SPENDING_BY_PERSON.holder;

// ---------------------------------------------------------------------------------------------------------
// Ciclo

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
/** Dia de fechamento do ciclo `ym`. */
export const closingOf = (ym: string, day: number): LocalDate => `${ym}-${pad(Math.min(day, lastDay(ym)))}`;
/** Ciclo (mês em que fecha) de uma data. */
export const cycleOf = (d: LocalDate, day: number): string =>
  d <= closingOf(monthOf(d), day) ? monthOf(d) : addMonths(monthOf(d), 1);
export function cycleBounds(ym: string, day: number): { from: LocalDate; to: LocalDate } {
  return { from: addDays(closingOf(addMonths(ym, -1), day), 1), to: closingOf(ym, day) };
}

/** Fechamento mais comum entre os cartões (pela fatura mais recente de cada um); sem cartão, o mês civil. */
export function suggestedClosingDay(db: Db): number {
  const rows = db
    .select({ cardId: statements.cardId, month: statements.referenceMonth, closing: statements.closingDate })
    .from(statements)
    .orderBy(desc(statements.referenceMonth))
    .all();
  const seen = new Set<string>();
  const freq = new Map<number, number>();
  for (const r of rows) {
    if (!r.closing || seen.has(r.cardId)) continue;
    seen.add(r.cardId);
    const d = Number(r.closing.slice(8, 10));
    freq.set(d, (freq.get(d) ?? 0) + 1);
  }
  let best = 31;
  let n = 0;
  for (const [d, c] of freq) if (c > n || (c === n && d > best)) [best, n] = [d, c];
  return best;
}

interface GoalSettings {
  closingDay: number | null;
  /** Último ciclo fechado cujas sugestões já foram calculadas. */
  suggestedCycle: string | null;
}

function readSettings(db: Db): GoalSettings {
  const row = db.select().from(settings).where(eq(settings.key, GOALS_SETTINGS_KEY)).get();
  const v = row ? (JSON.parse(row.valueJson) as Partial<GoalSettings>) : {};
  return { closingDay: v.closingDay ?? null, suggestedCycle: v.suggestedCycle ?? null };
}

function writeSettings(tx: Db, v: GoalSettings): void {
  const valueJson = JSON.stringify(v);
  tx.insert(settings)
    .values({ key: GOALS_SETTINGS_KEY, valueJson })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt: new Date().toISOString() } })
    .run();
}

export function closingDayOf(db: Db): number {
  return readSettings(db).closingDay ?? suggestedClosingDay(db);
}

export function setGoalSettings(db: Db, raw: unknown): { closingDay: number } {
  const v = goalSettingsBody.parse(raw);
  const cur = readSettings(db);
  withActor(db, 'user', (tx) => writeSettings(tx, { ...cur, closingDay: v.closingDay }));
  return { closingDay: closingDayOf(db) };
}

// ---------------------------------------------------------------------------------------------------------
// Realizado por ciclo

interface CycleSums {
  spending: number;
  income: number;
  byCategory: Map<string, number>;
}

/** Despesa e receita de cada ciclo pedido, com as mesmas regras do Início (titular, contas do Início). */
function sumsByCycle(db: Db, day: number, months: Set<string>): Map<string, CycleSums> {
  const accs = db
    .select({ id: accounts.id, kind: accounts.kind, showOnHome: accounts.showOnHome })
    .from(accounts)
    .all();
  const invest = new Set(accs.filter((a) => a.kind === 'investment').map((a) => a.id));
  const hidden = new Set(accs.filter((a) => !a.showOnHome).map((a) => a.id));
  const out = new Map<string, CycleSums>(
    [...months].map((m) => [m, { spending: 0, income: 0, byCategory: new Map() }]),
  );
  const sorted = [...months].sort();
  if (!sorted.length) return out;
  const from = cycleBounds(sorted[0]!, day).from;
  const to = cycleBounds(sorted.at(-1)!, day).to;
  const rows = db
    .select({
      kind: t.kind,
      treatment: t.treatment,
      direction: t.direction,
      amountCents: t.amountCents,
      competenceDate: t.competenceDate,
      accountId: t.accountId,
      categoryId: t.categoryId,
    })
    .from(t)
    .where(isNull(t.deletedAt))
    .all();
  for (const r of rows) {
    if (r.competenceDate < from || r.competenceDate > to) continue;
    if (r.accountId !== null && hidden.has(r.accountId)) continue;
    const s = out.get(cycleOf(r.competenceDate, day));
    if (!s) continue;
    const e = systemTreatment(r.kind) ?? r.treatment;
    const eff: Treatment =
      r.accountId !== null && invest.has(r.accountId) && e !== 'transfer' ? 'investment' : e;
    if (eff === 'income') s.income -= signed(r);
    else if (SPEND.includes(eff)) {
      const v = signed(r);
      s.spending += v;
      const k = r.categoryId ?? '';
      s.byCategory.set(k, (s.byCategory.get(k) ?? 0) + v);
    }
  }
  return out;
}

/** Categorias escolhidas mais as subcategorias delas. */
function expandCategories(db: Db, ids: string[]): Set<string> {
  const set = new Set(ids);
  for (const c of db.select({ id: categories.id, parentId: categories.parentId }).from(categories).all())
    if (c.parentId && set.has(c.parentId)) set.add(c.id);
  return set;
}

const actualOf = (kind: GoalKind, cats: Set<string>, s: CycleSums | undefined): number => {
  if (!s) return 0;
  if (kind === 'income') return s.income;
  if (kind === 'spending_total') return s.spending;
  let v = 0;
  for (const [k, c] of s.byCategory) if (cats.has(k)) v += c;
  return v;
};

const metOf = (kind: GoalKind, actual: number, target: number) =>
  kind === 'income' ? actual >= target : actual <= target;

export function stateOf(kind: GoalKind, actual: number, target: number, frac: number): GoalState {
  if (kind === 'income') return actual >= target ? 'met' : 'ok';
  if (actual > target) return 'over';
  const projected = actual / Math.max(frac, 0.05);
  if ((actual >= 0.85 * target && frac < 0.75) || (frac >= 0.33 && projected > 1.2 * target))
    return 'critical';
  if (frac >= 0.15 && projected > target) return 'attention';
  return 'ok';
}

// ---------------------------------------------------------------------------------------------------------
// Leitura

type GoalRow = typeof g.$inferSelect;
const catsOf = (r: GoalRow) => JSON.parse(r.categoryIdsJson) as string[];

/** Alvo da meta num ciclo: o gravado; sem registro, o valor base a partir do ciclo em que ela nasceu. */
function targetFor(goal: GoalRow, month: string, rows: Map<string, typeof gc.$inferSelect>, day: number) {
  const row = rows.get(`${goal.id}:${month}`);
  if (row) return row.targetCents;
  return month >= cycleOf(goal.createdAt.slice(0, 10), day) ? goal.amountCents : null;
}

interface Computed {
  day: number;
  cycle: GoalCycle;
  goals: GoalItem[];
  recent: GoalRecentCycle[];
  lastClosed: GoalsOverview['lastClosed'];
  sums: Map<string, CycleSums>;
  active: GoalRow[];
}

function compute(db: Db, todayDate: LocalDate): Computed {
  const day = closingDayOf(db);
  const month = cycleOf(todayDate, day);
  const { from, to } = cycleBounds(month, day);
  const days = diffDays(from, to) + 1;
  const elapsed = Math.min(days, diffDays(from, todayDate) + 1);
  const cycle: GoalCycle = { month, from, to, days, elapsed };
  const closed = Array.from({ length: HISTORY }, (_, i) => addMonths(month, i - HISTORY));
  const sums = sumsByCycle(db, day, new Set([...closed, month]));
  const active = db.select().from(g).where(eq(g.status, 'active')).orderBy(g.createdAt).all();
  const cycleRows = new Map(
    (active.length
      ? db
          .select()
          .from(gc)
          .where(
            inArray(
              gc.goalId,
              active.map((x) => x.id),
            ),
          )
          .all()
      : []
    ).map((r) => [`${r.goalId}:${r.cycle}`, r]),
  );
  const frac = elapsed / days;
  const goals: GoalItem[] = active.map((goal) => {
    const cats = expandCategories(db, catsOf(goal));
    const cur = cycleRows.get(`${goal.id}:${month}`);
    const target = cur?.targetCents ?? goal.amountCents;
    const actual = actualOf(goal.kind, cats, sums.get(month));
    const history: GoalHistoryPoint[] = closed.map((m) => {
      const a = actualOf(goal.kind, cats, sums.get(m));
      const tg = targetFor(goal, m, cycleRows, day);
      return { month: m, actualCents: a, targetCents: tg, met: tg === null ? null : metOf(goal.kind, a, tg) };
    });
    return {
      id: goal.id,
      kind: goal.kind,
      name: goal.name,
      categoryIds: catsOf(goal),
      amountCents: goal.amountCents,
      targetCents: target,
      actualCents: actual,
      projectedCents: Math.round(actual / Math.max(frac, 0.05)),
      state: stateOf(goal.kind, actual, target, frac),
      adjusted: !!cur?.adjustedAt,
      originalCents: cur?.adjustedAt ? cur.originalCents : null,
      history,
      version: goal.version,
    };
  });
  const prev = closed.at(-1)!;
  const judged = goals.map((x) => x.history.at(-1)!).filter((h) => h.met !== null);
  const lastClosed = judged.length
    ? { month: prev, met: judged.filter((h) => h.met).length, total: judged.length }
    : null;
  const recent: GoalRecentCycle[] = closed.map((m) => {
    const s = sums.get(m)!;
    return {
      month: m,
      spendingCents: s.spending,
      incomeCents: s.income,
      byCategory: Object.fromEntries([...s.byCategory].filter(([k]) => k)),
    };
  });
  return { day, cycle, goals, recent, lastClosed, sums, active };
}

/** Metas em tendência crítica ou estouradas no ciclo vigente (para o sino). Só leitura. */
export function goalAlerts(db: Db, todayDate: LocalDate = todayOf()) {
  const c = compute(db, todayDate);
  return {
    cycle: c.cycle,
    goals: c.goals.filter((x) => x.state === 'critical' || x.state === 'over'),
  };
}

export function listGoals(db: Db, todayDate: LocalDate = todayOf()): GoalsOverview {
  ensureCycleRows(db, todayDate);
  const c = compute(db, todayDate);
  generateSuggestions(db, c);
  const pending = db.select().from(gs).where(eq(gs.status, 'pending')).orderBy(gs.createdAt).all();
  const suggestions: GoalSuggestion[] = pending.map((s) => {
    const p = JSON.parse(s.payloadJson) as { goalKind: GoalKind; categoryIds: string[]; amountCents: number };
    return {
      id: s.id,
      month: s.cycle,
      kind: s.kind,
      goalId: s.goalId,
      goalKind: p.goalKind,
      categoryIds: p.categoryIds,
      amountCents: p.amountCents,
      title: s.title,
      detail: s.detail,
      source: s.source,
    };
  });
  const custom = readSettings(db).closingDay;
  return {
    closingDay: c.day,
    closingDaySuggested: suggestedClosingDay(db),
    closingDayCustom: custom !== null,
    cycle: c.cycle,
    goals: c.goals,
    suggestions,
    lastClosed: c.lastClosed,
    recent: c.recent,
    archived: db
      .select({ id: g.id, name: g.name, kind: g.kind, version: g.version })
      .from(g)
      .where(eq(g.status, 'archived'))
      .orderBy(desc(g.updatedAt))
      .all(),
  };
}

/** Congela o alvo do ciclo vigente de cada meta ativa (o valor base pode mudar depois sem reescrever o ciclo). */
function ensureCycleRows(db: Db, todayDate: LocalDate): void {
  const month = cycleOf(todayDate, closingDayOf(db));
  const active = db.select().from(g).where(eq(g.status, 'active')).all();
  const have = new Set(
    db
      .select({ goalId: gc.goalId })
      .from(gc)
      .where(eq(gc.cycle, month))
      .all()
      .map((r) => r.goalId),
  );
  const missing = active.filter((x) => !have.has(x.id));
  if (!missing.length) return;
  withActor(db, 'system', (tx) => {
    for (const x of missing)
      tx.insert(gc)
        .values({ id: ulid(), goalId: x.id, cycle: month, targetCents: x.amountCents })
        .onConflictDoNothing()
        .run();
  });
}

// ---------------------------------------------------------------------------------------------------------
// Escrita

function defaultName(db: Db, kind: GoalKind, categoryIds: string[]): string {
  if (kind === 'spending_total') return 'Despesa total';
  if (kind === 'income') return 'Receita';
  const names = db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(inArray(categories.id, categoryIds))
    .all();
  const byId = new Map(names.map((c) => [c.id, c.name]));
  return categoryIds.map((id) => byId.get(id) ?? '?').join(' + ');
}

function checkCategories(db: Db, ids: string[]): void {
  const found = db.select({ id: categories.id }).from(categories).where(inArray(categories.id, ids)).all();
  if (found.length !== new Set(ids).size) throw new HttpError(400, 'categoria não encontrada');
}

export function createGoal(
  db: Db,
  raw: unknown,
  todayDate: LocalDate = todayOf(),
  source: 'user' | 'suggestion' = 'user',
): { id: string } {
  const v = goalCreate.parse(raw);
  const categoryIds = v.kind === 'category' ? [...new Set(v.categoryIds ?? [])] : [];
  if (categoryIds.length) checkCategories(db, categoryIds);
  const id = ulid();
  const month = cycleOf(todayDate, closingDayOf(db));
  withActor(db, 'user', (tx) => {
    tx.insert(g)
      .values({
        id,
        kind: v.kind,
        name: v.name?.trim() || defaultName(tx, v.kind, categoryIds),
        categoryIdsJson: JSON.stringify(categoryIds),
        amountCents: v.amountCents,
        source,
      })
      .run();
    tx.insert(gc).values({ id: ulid(), goalId: id, cycle: month, targetCents: v.amountCents }).run();
  });
  return { id };
}

export function updateGoal(db: Db, id: string, raw: unknown, todayDate: LocalDate = todayOf()) {
  const v = goalPatch.parse(raw);
  const goal = db.select().from(g).where(eq(g.id, id)).get();
  if (!goal) throw notFound('meta');
  if (goal.version !== v.version) throw conflict();
  ensureCycleRows(db, todayDate);
  const month = cycleOf(todayDate, closingDayOf(db));
  const now = new Date().toISOString();
  withActor(db, 'user', (tx) => {
    if (v.action === 'adjust') {
      if (goal.status !== 'active') throw new HttpError(400, 'a meta está arquivada');
      if (v.amountCents === undefined) throw new HttpError(400, 'informe o novo valor');
      const row = tx
        .select()
        .from(gc)
        .where(and(eq(gc.goalId, id), eq(gc.cycle, month)))
        .get();
      if (!row) throw notFound('ciclo');
      if (row.adjustedAt)
        throw new HttpError(409, 'esta meta já foi ajustada neste ciclo (só um ajuste por ciclo)');
      tx.update(gc)
        .set({
          targetCents: v.amountCents,
          originalCents: row.targetCents,
          adjustedAt: now,
          updatedAt: now,
          version: row.version + 1,
        })
        .where(eq(gc.id, row.id))
        .run();
      tx.update(g)
        .set({ updatedAt: now, version: goal.version + 1 })
        .where(eq(g.id, id))
        .run();
      return;
    }
    const set: Partial<GoalRow> = { updatedAt: now, version: goal.version + 1 };
    if (v.action === 'archive') set.status = 'archived';
    if (v.action === 'restore') set.status = 'active';
    if (v.amountCents !== undefined) set.amountCents = v.amountCents;
    if (v.name !== undefined) set.name = v.name;
    if (v.categoryIds) {
      if (goal.kind !== 'category') throw new HttpError(400, 'só metas de categoria têm categorias');
      checkCategories(tx, v.categoryIds);
      set.categoryIdsJson = JSON.stringify([...new Set(v.categoryIds)]);
    }
    tx.update(g).set(set).where(eq(g.id, id)).run();
  });
  if (v.action === 'restore') ensureCycleRows(db, todayDate);
  return { ok: true };
}

export function decideGoalSuggestion(db: Db, id: string, raw: unknown, todayDate: LocalDate = todayOf()) {
  const v = goalSuggestionDecision.parse(raw);
  const s = db.select().from(gs).where(eq(gs.id, id)).get();
  if (!s) throw notFound('sugestão');
  if (s.status !== 'pending') throw conflict('esta sugestão já foi decidida');
  const p = JSON.parse(s.payloadJson) as { goalKind: GoalKind; categoryIds: string[]; amountCents: number };
  const now = new Date().toISOString();
  let goalId = s.goalId;
  if (v.action === 'accept') {
    if (s.kind === 'new_goal') {
      goalId = createGoal(
        db,
        { kind: p.goalKind, categoryIds: p.categoryIds, amountCents: p.amountCents },
        todayDate,
        'suggestion',
      ).id;
    } else if (s.goalId) {
      const goal = db.select().from(g).where(eq(g.id, s.goalId)).get();
      if (!goal || goal.status !== 'active') throw conflict('a meta não está mais ativa');
      ensureCycleRows(db, todayDate);
      const month = cycleOf(todayDate, closingDayOf(db));
      withActor(db, 'user', (tx) => {
        tx.update(g)
          .set({ amountCents: p.amountCents, updatedAt: now, version: goal.version + 1 })
          .where(eq(g.id, goal.id))
          .run();
        // Vale já para o ciclo que começou com o fechamento (não conta como o ajuste do ciclo).
        tx.update(gc)
          .set({ targetCents: p.amountCents, updatedAt: now })
          .where(and(eq(gc.goalId, goal.id), eq(gc.cycle, month), isNull(gc.adjustedAt)))
          .run();
      });
    }
  }
  withActor(db, 'user', (tx) => {
    tx.update(gs)
      .set({
        status: v.action === 'accept' ? 'accepted' : 'rejected',
        decidedAt: now,
        goalId,
        updatedAt: now,
        version: s.version + 1,
      })
      .where(eq(gs.id, id))
      .run();
  });
  return { goalId };
}

// ---------------------------------------------------------------------------------------------------------
// Sugestões do fechamento

const brl = (v: number) => formatBRL(cents(v));
/** Arredonda para cima em dezenas de reais. */
const round10 = (v: number) => Math.max(1000, Math.ceil(v / 1000) * 1000);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

interface Draft {
  key: string;
  kind: 'new_goal' | 'change_target';
  goalId: string | null;
  goalKind: GoalKind;
  categoryIds: string[];
  amountCents: number;
  title: string;
  detail: string;
}

/** Calcula as sugestões do último ciclo fechado, uma vez por ciclo. */
function generateSuggestions(db: Db, c: Computed): void {
  const month = addMonths(c.cycle.month, -1);
  const cur = readSettings(db);
  if (cur.suggestedCycle !== null && cur.suggestedCycle >= month) return;
  const window = Array.from({ length: WINDOW }, (_, i) => addMonths(month, -i));
  const withData = window.filter((m) => (c.sums.get(m)?.spending ?? 0) > 0);
  if (!withData.length) return;
  const pendingNow = db.select({ key: gs.key }).from(gs).where(eq(gs.status, 'pending')).all();
  const blocked = new Set([
    ...pendingNow.map((r) => r.key),
    ...db
      .select({ key: gs.key })
      .from(gs)
      .where(and(eq(gs.status, 'rejected'), inArray(gs.cycle, window.slice(0, WINDOW))))
      .all()
      .map((r) => r.key),
  ]);
  const room = MAX_PENDING - pendingNow.length;
  const drafts: Draft[] = [];

  // Metas existentes: folgada demais ou estourando.
  for (const goal of c.goals) {
    if (goal.kind === 'income') continue;
    const pts = goal.history.filter((h) => window.includes(h.month) && h.targetCents !== null);
    if (pts.length < 2) continue;
    const target = goal.amountCents;
    const missed = pts.filter((h) => h.met === false).length;
    const maxA = Math.max(...pts.map((h) => h.actualCents));
    if (!missed && maxA <= 0.8 * target) {
      const v = round10(maxA * 1.05);
      if (v < target)
        drafts.push({
          key: `lower:${goal.id}`,
          kind: 'change_target',
          goalId: goal.id,
          goalKind: goal.kind,
          categoryIds: goal.categoryIds,
          amountCents: v,
          title: `Baixar a meta de ${goal.name} para ${brl(v)}`,
          detail: `Nos últimos ${pts.length} ciclos você ficou bem abaixo de ${brl(target)} (no máximo ${brl(maxA)}).`,
        });
    } else if (missed >= 2) {
      const v = round10(median(pts.map((h) => h.actualCents)));
      if (v > target)
        drafts.push({
          key: `raise:${goal.id}`,
          kind: 'change_target',
          goalId: goal.id,
          goalKind: goal.kind,
          categoryIds: goal.categoryIds,
          amountCents: v,
          title: `Rever a meta de ${goal.name} para ${brl(v)}`,
          detail: `Passou de ${brl(target)} em ${missed} dos últimos ${pts.length} ciclos. Um alvo realista ajuda a cortar aos poucos; se preferir manter, recuse.`,
        });
    }
  }

  // Meta de despesa total.
  const avg = (vals: number[]) => Math.round(vals.reduce((a, b) => a + b, 0) / Math.max(vals.length, 1));
  if (!c.active.some((x) => x.kind === 'spending_total')) {
    const a = avg(withData.map((m) => c.sums.get(m)!.spending));
    if (a > 0) {
      const v = round10(a * 0.95);
      drafts.push({
        key: 'new:total',
        kind: 'new_goal',
        goalId: null,
        goalKind: 'spending_total',
        categoryIds: [],
        amountCents: v,
        title: `Criar meta de despesa total de ${brl(v)}`,
        detail: `Média de ${brl(a)} nos últimos ${withData.length} ciclos; a meta pede 5% a menos.`,
      });
    }
  }

  // Categorias que mais pesam, ainda sem meta.
  const cats = db
    .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
    .from(categories)
    .all();
  const parentOf = new Map(cats.map((x) => [x.id, x.parentId ?? x.id]));
  const nameOf = new Map(cats.map((x) => [x.id, x.name]));
  const covered = new Set<string>();
  for (const x of c.active) for (const id of expandCategories(db, catsOf(x))) covered.add(id);
  const byParent = new Map<string, number>();
  for (const m of withData)
    for (const [k, v] of c.sums.get(m)!.byCategory) {
      if (!k) continue;
      const p = parentOf.get(k) ?? k;
      byParent.set(p, (byParent.get(p) ?? 0) + v);
    }
  const top = [...byParent]
    .map(([id, total]) => ({ id, a: Math.round(total / withData.length) }))
    .filter((x) => !covered.has(x.id) && x.a >= 20_000)
    .sort((x, y) => y.a - x.a)
    .slice(0, 2);
  for (const x of top) {
    const v = round10(x.a * 0.9);
    drafts.push({
      key: `new:cat:${x.id}`,
      kind: 'new_goal',
      goalId: null,
      goalKind: 'category',
      categoryIds: [x.id],
      amountCents: v,
      title: `Criar meta para ${nameOf.get(x.id) ?? '?'}: ${brl(v)}`,
      detail: `Média de ${brl(x.a)} por ciclo; a meta pede 10% a menos.`,
    });
  }

  const chosen = drafts.filter((d) => !blocked.has(d.key)).slice(0, Math.max(room, 0));
  withActor(db, 'system', (tx) => {
    for (const d of chosen)
      tx.insert(gs)
        .values({
          id: ulid(),
          cycle: month,
          key: d.key,
          kind: d.kind,
          goalId: d.goalId,
          payloadJson: JSON.stringify({
            goalKind: d.goalKind,
            categoryIds: d.categoryIds,
            amountCents: d.amountCents,
          }),
          title: d.title,
          detail: d.detail,
        })
        .onConflictDoNothing()
        .run();
    // Ciclo avaliado, mesmo sem sugestão: não recalcula a cada abertura.
    writeSettings(tx, { ...cur, suggestedCycle: month });
  });
}

export function registerGoals(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  app.get('/api/goals', { preHandler: auth }, async () => listGoals(getDb()));
  app.post('/api/goals', { preHandler: auth }, async (req) => createGoal(getDb(), req.body));
  app.patch<{ Params: { id: string } }>('/api/goals/:id', { preHandler: auth }, async (req) =>
    updateGoal(getDb(), req.params.id, req.body),
  );
  app.post('/api/goals/settings', { preHandler: auth }, async (req) => setGoalSettings(getDb(), req.body));
  app.post<{ Params: { id: string } }>('/api/goals/suggestions/:id', { preHandler: auth }, async (req) =>
    decideGoalSuggestion(getDb(), req.params.id, req.body),
  );
}
