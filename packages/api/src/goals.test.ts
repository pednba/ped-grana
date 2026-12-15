import { openDb, schema, withActor, type Db } from '@ped/db';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createGoal,
  cycleBounds,
  cycleOf,
  decideGoalSuggestion,
  goalAlerts,
  listGoals,
  setGoalSettings,
  stateOf,
  suggestedClosingDay,
  updateGoal,
} from './goals';
import { listNotifications } from './notifications';

const t = schema.transactions;
// Dia 13 com fechamento no dia 31: ciclo de dezembro, 13 de 31 dias (42%).
const TODAY = '2026-12-13';
let db: Db;
let n = 0;

function spend(date: string, amountCents: number, extra: Partial<typeof t.$inferInsert> = {}): string {
  const id = `T${String(++n).padStart(4, '0')}`;
  withActor(db, 'import:B1', (tx) =>
    tx
      .insert(t)
      .values({
        id,
        kind: 'debit',
        direction: 'debit',
        amountCents,
        postingDate: date,
        competenceDate: date,
        descriptionRaw: `COMPRA ${id}`,
        accountId: 'A1',
        treatment: 'personal',
        ...extra,
      })
      .run(),
  );
  return id;
}

beforeEach(() => {
  n = 0;
  db = openDb({ path: ':memory:' });
  withActor(db, 'user', (tx) => {
    tx.insert(schema.institutions).values({ id: 'I1', name: 'Banco Teste', kind: 'bank' }).run();
    tx.insert(schema.accounts)
      .values({ id: 'A1', institutionId: 'I1', name: 'Conta Teste', kind: 'checking' })
      .run();
    tx.insert(schema.accounts)
      .values({ id: 'A2', institutionId: 'I1', name: 'Conta Oculta', kind: 'checking', showOnHome: false })
      .run();
    tx.insert(schema.categories).values({ id: 'MERC', name: 'Mercado' }).run();
    tx.insert(schema.categories).values({ id: 'FEIRA', name: 'Feira', parentId: 'MERC' }).run();
    tx.insert(schema.categories).values({ id: 'LAZER', name: 'Lazer' }).run();
  });
});

describe('ciclo', () => {
  it('vai do dia seguinte ao fechamento até o fechamento, com o último dia do mês quando passa dele', () => {
    expect(cycleOf('2026-02-28', 30)).toBe('2026-02');
    expect(cycleOf('2026-03-01', 30)).toBe('2026-03');
    expect(cycleOf('2026-03-31', 30)).toBe('2026-04');
    expect(cycleBounds('2026-03', 30)).toEqual({ from: '2026-03-01', to: '2026-03-30' });
    expect(cycleBounds('2026-12', 5)).toEqual({ from: '2026-11-06', to: '2026-12-05' });
  });

  it('sem cartões sugere o mês civil; o dia escolhido muda o ciclo vigente e volta ao sugerido', () => {
    expect(suggestedClosingDay(db)).toBe(31);
    expect(listGoals(db, TODAY).cycle).toMatchObject({ month: '2026-12', days: 31, elapsed: 13 });
    expect(setGoalSettings(db, { closingDay: 5 })).toEqual({ closingDay: 5 });
    const o = listGoals(db, TODAY);
    expect(o).toMatchObject({ closingDay: 5, closingDayCustom: true });
    expect(o.cycle).toMatchObject({ month: '2027-01', from: '2026-12-06', to: '2027-01-05' });
    setGoalSettings(db, { closingDay: null });
    expect(listGoals(db, TODAY)).toMatchObject({ closingDay: 31, closingDayCustom: false });
  });
});

describe('estado', () => {
  it('crítico perto do limite cedo ou no ritmo de passar 20%; atenção se só vai passar', () => {
    expect(stateOf('category', 90_000, 100_000, 0.3)).toBe('critical');
    expect(stateOf('category', 50_000, 100_000, 0.35)).toBe('critical');
    expect(stateOf('category', 40_000, 100_000, 0.35)).toBe('attention');
    expect(stateOf('category', 10_000, 100_000, 0.5)).toBe('ok');
    expect(stateOf('category', 100_001, 100_000, 0.9)).toBe('over');
    expect(stateOf('income', 100_000, 100_000, 0.2)).toBe('met');
    expect(stateOf('income', 50_000, 100_000, 0.9)).toBe('ok');
  });
});

describe('metas', () => {
  it('soma as subcategorias com as regras do Início, avisa no sino e ajusta uma vez por ciclo', () => {
    spend('2026-12-02', 30_000, { categoryId: 'MERC' });
    spend('2026-12-10', 20_000, { categoryId: 'FEIRA' });
    spend('2026-12-11', 99_000, { categoryId: 'MERC', accountId: 'A2' }); // conta fora do Início
    spend('2026-12-11', 77_000, { categoryId: 'MERC', treatment: 'transfer' });
    spend('2026-12-12', 5_000, { categoryId: 'LAZER' });
    spend('2026-11-30', 40_000, { categoryId: 'MERC' }); // ciclo anterior
    const id = createGoal(db, { kind: 'category', categoryIds: ['MERC'], amountCents: 60_000 }, TODAY).id;
    let goal = listGoals(db, TODAY).goals.find((x) => x.id === id)!;
    expect(goal).toMatchObject({
      name: 'Mercado',
      actualCents: 50_000,
      targetCents: 60_000,
      state: 'critical',
    });
    expect(goal.history.at(-1)).toMatchObject({ month: '2026-11', actualCents: 40_000, targetCents: null });
    expect(goalAlerts(db, TODAY).goals.map((x) => x.id)).toEqual([id]);
    const bell = listNotifications(db, TODAY).items.filter((x) => x.title.startsWith('Meta '));
    expect(bell).toHaveLength(1);
    expect(bell[0]).toMatchObject({ kind: 'goal', target: { screen: 'goals' } });

    const total = createGoal(db, { kind: 'spending_total', amountCents: 200_000 }, TODAY).id;
    expect(listGoals(db, TODAY).goals.find((x) => x.id === total)!.actualCents).toBe(55_000);

    updateGoal(db, id, { version: goal.version, action: 'adjust', amountCents: 90_000 }, TODAY);
    goal = listGoals(db, TODAY).goals.find((x) => x.id === id)!;
    expect(goal).toMatchObject({
      targetCents: 90_000,
      adjusted: true,
      originalCents: 60_000,
      amountCents: 60_000,
    });
    expect(() =>
      updateGoal(db, id, { version: goal.version, action: 'adjust', amountCents: 95_000 }, TODAY),
    ).toThrow(expect.objectContaining({ statusCode: 409 }));

    // Mudar o valor base vale do próximo ciclo; o vigente segue com o ajuste.
    updateGoal(db, id, { version: goal.version, amountCents: 70_000 }, TODAY);
    goal = listGoals(db, TODAY).goals.find((x) => x.id === id)!;
    expect(goal).toMatchObject({ amountCents: 70_000, targetCents: 90_000 });
    const next = listGoals(db, '2027-01-03').goals.find((x) => x.id === id)!;
    expect(next).toMatchObject({ targetCents: 70_000, adjusted: false });
    expect(next.history.at(-1)).toMatchObject({ month: '2026-12', targetCents: 90_000, met: true });

    updateGoal(db, id, { version: next.version, action: 'archive' }, TODAY);
    const o = listGoals(db, TODAY);
    expect(o.goals.map((x) => x.id)).toEqual([total]);
    expect(o.archived.map((x) => x.id)).toEqual([id]);
  });

  it('sugere no fechamento uma vez só; aceitar cria a meta e recusar não volta no ciclo', () => {
    for (const m of ['09', '10', '11']) {
      spend(`2026-${m}-05`, 50_000, { categoryId: 'MERC' });
      spend(`2026-${m}-06`, 30_000, { categoryId: 'LAZER' });
      spend(`2026-${m}-07`, 1_000);
    }
    const first = listGoals(db, TODAY).suggestions;
    expect(first.map((s) => s.title)).toEqual([
      'Criar meta de despesa total de R$ 770,00',
      'Criar meta para Mercado: R$ 450,00',
      'Criar meta para Lazer: R$ 270,00',
    ]);
    expect(first.every((s) => s.month === '2026-11' && s.source === 'heuristic')).toBe(true);
    // Abrir de novo não gera outras.
    expect(listGoals(db, TODAY).suggestions.map((s) => s.id)).toEqual(first.map((s) => s.id));

    decideGoalSuggestion(db, first[1]!.id, { action: 'accept' }, TODAY);
    decideGoalSuggestion(db, first[2]!.id, { action: 'reject' }, TODAY);
    expect(() => decideGoalSuggestion(db, first[2]!.id, { action: 'accept' }, TODAY)).toThrow(
      expect.objectContaining({ statusCode: 409 }),
    );
    const o = listGoals(db, TODAY);
    expect(o.suggestions.map((s) => s.id)).toEqual([first[0]!.id]);
    expect(o.goals).toHaveLength(1);
    expect(o.goals[0]).toMatchObject({ kind: 'category', categoryIds: ['MERC'], amountCents: 45_000 });
    expect(listNotifications(db, TODAY).items.some((x) => x.kind === 'goal')).toBe(true);
  });
});
