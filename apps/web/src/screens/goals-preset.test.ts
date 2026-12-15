import type { GoalCycle, GoalItem } from '@ped/shared';
import { describe, expect, it } from 'vitest';
import { cyclePreset } from './Goals';
import { emptyFilters, filtersQuery } from './tx-common';

const cycle: GoalCycle = { month: '2026-12', from: '2026-11-05', to: '2026-12-04', days: 30, elapsed: 10 };
const goal = (kind: GoalItem['kind'], categoryIds: string[] = []) =>
  ({ id: 'g', kind, name: 'Mercado', categoryIds }) as unknown as GoalItem;
const query = (p: object) => new URLSearchParams(filtersQuery({ ...emptyFilters(null), ...p }, '2026-11-20'));

describe('atalho de Metas para os lançamentos', () => {
  it('o ciclo inteiro: período do ciclo (não o mês do calendário) e despesas pessoais', () => {
    const p = cyclePreset(cycle);
    expect(p.range?.label).toBe('Ciclo de Dez/26');
    const q = query(p);
    expect([q.get('from'), q.get('to')]).toEqual(['2026-11-05', '2026-12-04']);
    expect(q.get('treatments')).toBe('personal');
  });

  it('uma meta de categoria filtra as categorias dela; a de receita, as receitas', () => {
    expect(query(cyclePreset(cycle, goal('category', ['c1', 'c2']))).get('categoryIds')).toBe('c1,c2');
    const inc = query(cyclePreset(cycle, goal('income')));
    expect([inc.get('direction'), inc.get('treatments')]).toEqual(['credit', 'income']);
  });

  it('sem "futuros", o ciclo vigente para em hoje', () => {
    expect(query({ ...cyclePreset(cycle), future: false }).get('to')).toBe('2026-11-20');
  });
});
