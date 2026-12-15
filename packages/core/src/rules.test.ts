import { describe, expect, it } from 'vitest';
import {
  foldText,
  matches,
  planApplications,
  planRules,
  withoutTrailingDate,
  type RuleDef,
  type TxFacts,
} from './rules';

const tx = (over: Partial<TxFacts> = {}): TxFacts => ({
  id: 't1',
  description: 'PAG*Cafeteria Flor',
  merchant: 'Cafeteria Flor',
  counterparty: null,
  notes: null,
  cardId: 'c1',
  plasticLast4: '1234',
  accountId: null,
  personId: 'p1',
  categoryId: null,
  kind: 'purchase',
  origin: 'import',
  direction: 'debit',
  amountCents: 2_350,
  createdAt: '2026-12-01T10:00:00.000Z',
  treatmentLocked: false,
  categoryByUser: false,
  personLocked: false,
  ...over,
});
const rule = (over: Partial<RuleDef> & Pick<RuleDef, 'id' | 'conditions' | 'actions'>): RuleDef => ({
  priority: 100,
  applyMode: 'retroactive',
  effectiveFrom: null,
  ...over,
});

describe('condições', () => {
  it('texto ignora acento e caixa; regex inválida não casa', () => {
    expect(foldText('  Café   SÃO ')).toBe('cafe sao');
    expect(matches(tx(), { field: 'merchant', op: 'equals', value: 'CAFETÉRIA flor' })).toBe(true);
    expect(matches(tx(), { field: 'description', op: 'starts_with', value: 'pag*' })).toBe(true);
    expect(matches(tx(), { field: 'text', op: 'contains', value: 'flor' })).toBe(true);
    expect(matches(tx(), { field: 'description', op: 'regex', value: 'caf.+flor$' })).toBe(true);
    expect(matches(tx(), { field: 'description', op: 'regex', value: '(' })).toBe(false);
    expect(matches(tx(), { field: 'counterparty', op: 'contains', value: 'x' })).toBe(false);
    expect(matches(tx(), { field: 'description', op: 'contains', value: '' })).toBe(false);
  });

  it('valor, ids e árvore all/any/not', () => {
    expect(matches(tx(), { field: 'amount', op: 'between', value: [2_000, 3_000] })).toBe(true);
    expect(matches(tx(), { field: 'amount', op: 'gt', value: 2_350 })).toBe(false);
    expect(matches(tx(), { field: 'last4', op: 'in', value: ['5678', '1234'] })).toBe(true);
    expect(matches(tx(), { field: 'account', op: 'equals', value: 'a1' })).toBe(false);
    expect(
      matches(tx(), {
        all: [
          { field: 'card', op: 'equals', value: 'c1' },
          {
            any: [
              { field: 'kind', op: 'equals', value: 'refund' },
              { not: { field: 'origin', op: 'equals', value: 'manual' } },
            ],
          },
        ],
      }),
    ).toBe(true);
  });
});

describe('plano', () => {
  const flor = { field: 'merchant', op: 'contains', value: 'flor' } as const;

  it('a primeira por prioridade define o tratamento; tags somam', () => {
    const plan = planRules(tx(), [
      rule({
        id: 'b',
        priority: 20,
        conditions: flor,
        actions: [
          { type: 'set_treatment', treatment: 'excluded' },
          { type: 'add_tag', tagId: 'g2' },
        ],
      }),
      rule({
        id: 'a',
        priority: 10,
        conditions: flor,
        actions: [
          { type: 'set_treatment', treatment: 'reimbursable' },
          { type: 'add_tag', tagId: 'g1' },
        ],
      }),
    ]);
    expect(plan.treatment).toEqual({ ruleId: 'a', value: 'reimbursable' });
    expect(plan.tags.map((t) => t.value)).toEqual(['g1', 'g2']);
    expect(planApplications(plan)).toHaveLength(3);
  });

  it('edição manual e pagamento de fatura vencem a regra', () => {
    const r = rule({
      id: 'a',
      conditions: { field: 'amount', op: 'gt', value: 0 },
      actions: [
        { type: 'set_treatment', treatment: 'excluded' },
        { type: 'set_category', categoryId: 'k1' },
        { type: 'set_person', personId: 'p2' },
      ],
    });
    expect(planRules(tx({ treatmentLocked: true, categoryByUser: true, personLocked: true }), [r])).toEqual({
      tags: [],
      review: [],
    });
    expect(planRules(tx({ kind: 'card_payment' }), [r]).treatment).toBeUndefined();
    expect(planRules(tx(), [r]).person).toEqual({ ruleId: 'a', value: 'p2' });
  });

  it('somente futura não pega lançamento criado antes', () => {
    const r = rule({
      id: 'a',
      conditions: flor,
      actions: [{ type: 'require_review' }],
      applyMode: 'future_only',
      effectiveFrom: '2026-12-02T00:00:00.000Z',
    });
    expect(planRules(tx(), [r]).review).toEqual([]);
    expect(planRules(tx({ createdAt: '2026-12-03T00:00:00.000Z' }), [r]).review).toEqual([{ ruleId: 'a' }]);
  });
});

describe('nome sem a data no fim (Pix do extrato)', () => {
  it('ignora dia/mês no fim, colado ou com espaço', () => {
    expect(withoutTrailingDate('PIX QRS VANZI DIS24 11')).toBe('PIX QRS VANZI DIS');
    expect(withoutTrailingDate('PIX TRANSF FULANO 03/12')).toBe('PIX TRANSF FULANO');
    expect(withoutTrailingDate('PIX TRANSF FULANO 03/12/26')).toBe('PIX TRANSF FULANO');
    expect(withoutTrailingDate('Raia1755')).toBe('Raia1755');
    expect(withoutTrailingDate('Netflix')).toBe('Netflix');
    expect(withoutTrailingDate('12/05')).toBe('12/05');
  });
  it('regra "igual a" pega o mesmo nome em outro dia', () => {
    const f = tx({ description: 'PIX QRS VANZI DIS03 12' });
    expect(matches(f, { field: 'description', op: 'equals', value: 'PIX QRS VANZI DIS24 11' })).toBe(true);
    expect(matches(f, { field: 'description', op: 'equals', value: 'PIX QRS OUTRO24 11' })).toBe(false);
  });
});
