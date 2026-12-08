import { describe, expect, it } from 'vitest';
import { fromCondition, newRow, toCondition, withField, withOp } from './rule-form';

describe('modelo do editor de regras', () => {
  it('ida e volta: linhas ↔ árvore, com "não", lista e valor entre', () => {
    const tree = {
      any: [
        { field: 'merchant', op: 'contains', value: 'uber' },
        { not: { field: 'card', op: 'in', value: ['c1', 'c2'] } },
        { field: 'amount', op: 'between', value: [1_000, 2_550] },
        { field: 'description', op: 'in', value: ['A', 'B'] },
      ],
    } as const;
    const ed = fromCondition(tree as never)!;
    expect(ed.mode).toBe('any');
    expect(ed.rows.map((r) => [r.field, r.op, r.value, r.value2, r.negate])).toEqual([
      ['merchant', 'contains', 'uber', '', false],
      ['card', 'in', ['c1', 'c2'], '', true],
      ['amount', 'between', '10,00', '25,50', false],
      ['description', 'in', 'A; B', '', false],
    ]);
    expect(toCondition(ed.mode, ed.rows)).toEqual({ condition: tree });
  });

  it('uma linha só vira o predicado puro; árvore funda não cabe no editor', () => {
    const one = fromCondition({ field: 'kind', op: 'equals', value: 'pix_in' })!;
    expect(toCondition('all', one.rows)).toEqual({
      condition: { field: 'kind', op: 'equals', value: 'pix_in' },
    });
    expect(
      fromCondition({ all: [{ any: [{ field: 'text', op: 'contains', value: 'x' }] }] } as never),
    ).toBeNull();
  });

  it('valida valores e troca operador/campo sem carregar lixo', () => {
    expect(toCondition('all', [])).toEqual({ error: 'adicione ao menos uma condição' });
    expect(toCondition('all', [newRow()])).toEqual({ error: 'preencha o valor de cada condição' });
    expect(toCondition('all', [{ ...newRow(), op: 'regex', value: '(' }])).toEqual({
      error: 'expressão regular inválida',
    });
    const amount = { ...withField(newRow(), 'amount'), op: 'between' as const, value: '50', value2: '10' };
    expect('error' in toCondition('all', [amount])).toBe(true);

    const card = { ...withField(newRow(), 'card'), value: 'c1' };
    expect(withOp(card, 'in').value).toEqual(['c1']);
    expect(withOp(withOp(card, 'in'), 'equals').value).toBe('c1');
    const text = { ...newRow(), value: 'uber' };
    expect(withField(text, 'merchant').value).toBe('uber');
    expect(withField(text, 'amount')).toMatchObject({ op: 'equals', value: '' });
  });
});
