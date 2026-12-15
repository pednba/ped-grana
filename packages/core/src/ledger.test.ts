import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeIndicators,
  indicatorsByMonth,
  refundCompetence,
  signed,
  spendingByCategory,
  statementIntegrity,
  TREATMENTS,
  type LedgerTx,
} from './ledger';

const tx = (p: Partial<LedgerTx> & Pick<LedgerTx, 'amountCents'>): LedgerTx => ({
  kind: 'purchase',
  direction: 'debit',
  treatment: 'personal',
  competenceDate: '2026-11-10',
  ...p,
});

describe('indicadores', () => {
  it('estorno abate a despesa e pagamento de fatura nunca é despesa', () => {
    const r = computeIndicators([
      tx({ amountCents: 10_000 }),
      tx({ amountCents: 2_500, kind: 'refund', direction: 'credit' }),
      tx({ amountCents: 30_000, treatment: 'dependent' }),
      // mesmo marcado por engano como pessoal, a regra de sistema o trata como transferência
      tx({ amountCents: 99_999, kind: 'card_payment', treatment: 'personal' }),
      tx({ amountCents: 5_000, treatment: 'reimbursable' }),
      tx({ amountCents: 1_000, treatment: 'excluded' }),
      tx({ amountCents: 800_000, kind: 'salary', direction: 'credit', treatment: 'income' }),
      tx({ amountCents: 50_000, kind: 'transfer_out', treatment: 'investment' }),
    ]);
    expect(r).toEqual({
      personal: 7_500,
      dependent: 30_000,
      excluded: 6_000,
      receivable: 5_000,
      investment: 50_000,
      income: 800_000,
      transfer: 99_999,
    });
  });

  it('caso Netshoes: compra 5 × 72,02 estornada de uma vez', () => {
    const parcelas = [1, 2, 3, 4, 5].map((n) =>
      tx({ amountCents: 7202, kind: 'installment', competenceDate: `2026-0${n + 3}-12` }),
    );
    const estorno = tx({
      amountCents: 35_998,
      kind: 'refund',
      direction: 'credit',
      competenceDate: refundCompetence('2026-06-20', { competenceDate: '2026-04-12' }),
    });
    const byMonth = indicatorsByMonth([...parcelas, estorno]);
    expect(byMonth.get('2026-04')?.personal).toBe(7202 - 35_998);
    expect(computeIndicators([...parcelas, estorno]).personal).toBe(12);
    expect(refundCompetence('2026-06-20', null)).toBe('2026-06-20');
    expect(refundCompetence('2026-06-20', { competenceDate: '2026-04-12' }, 'refund_date')).toBe(
      '2026-06-20',
    );
  });

  it('integridade da fatura ignora pagamentos', () => {
    const lines = [
      tx({ amountCents: 10_000 }),
      tx({ amountCents: 36, kind: 'installment_rounding', direction: 'credit' }),
      tx({ amountCents: 50_000, kind: 'card_payment', direction: 'credit', treatment: 'transfer' }),
    ];
    expect(statementIntegrity(lines, 9_964)).toEqual({ computed: 9_964, integrity: 'ok', difference: 0 });
    expect(statementIntegrity(lines, 10_000).integrity).toBe('mismatch');
    expect(statementIntegrity(lines, null).integrity).toBe('unknown');
  });

  it('por categoria', () => {
    const m = spendingByCategory([
      tx({ amountCents: 100, categoryId: 'a' }),
      tx({ amountCents: 50, categoryId: 'a', direction: 'credit', kind: 'refund' }),
      tx({ amountCents: 70 }),
      tx({ amountCents: 999, categoryId: 'a', treatment: 'dependent' }),
    ]);
    expect(Object.fromEntries(m)).toEqual({ a: 50, null: 70 });
  });

  it('recusa valor negativo (o sinal vem de direction)', () => {
    expect(() => signed({ amountCents: -1, direction: 'debit' })).toThrow(RangeError);
  });

  const arbTx = fc.record({
    kind: fc.constantFrom('purchase', 'installment', 'refund', 'card_payment', 'salary', 'iof', 'pix_out'),
    direction: fc.constantFrom('debit' as const, 'credit' as const),
    amountCents: fc.integer({ min: 0, max: 5_000_000 }),
    treatment: fc.constantFrom(...TREATMENTS),
    competenceDate: fc.constantFrom('2026-10-03', '2026-11-15', '2026-11-30', '2026-12-01'),
    categoryId: fc.option(fc.constantFrom('a', 'b', 'c'), { nil: null }),
  });

  it('propriedade: os indicadores particionam o movimento (as somas sempre fecham)', () => {
    fc.assert(
      fc.property(fc.array(arbTx, { maxLength: 60 }), (txs) => {
        const r = computeIndicators(txs);
        const net = txs.reduce((a, t) => a + signed(t), 0);
        expect(r.personal + r.dependent + r.excluded + r.investment + r.transfer - r.income).toBe(net);
      }),
    );
  });

  it('propriedade: a soma dos meses é igual ao total, e a das categorias ao pessoal', () => {
    fc.assert(
      fc.property(fc.array(arbTx, { maxLength: 60 }), (txs) => {
        const total = computeIndicators(txs);
        const months = [...indicatorsByMonth(txs).values()];
        for (const k of Object.keys(total) as (keyof typeof total)[]) {
          expect(months.reduce((a, m) => a + m[k], 0)).toBe(total[k]);
        }
        const cats = [...spendingByCategory(txs).values()].reduce((a, b) => a + b, 0);
        expect(cats).toBe(total.personal);
      }),
    );
  });
});
