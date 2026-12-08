import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bestPurchaseDay, statementDates, statementForPurchase, type CardCycleRule } from './billing';
import { addDays, addMonths } from './dates';

const itau: CardCycleRule = { dueDay: 5, closingDaysBeforeDue: 7 };

describe('ciclo de fatura', () => {
  it('prevê fechamento e vencimento com dia útil', () => {
    expect(statementDates('2026-09', itau)).toEqual({
      referenceMonth: '2026-09',
      closingDate: '2026-08-29',
      dueDate: '2026-09-08',
      closingPredicted: true,
      duePredicted: true,
    });
    // dia 31 em fevereiro vira 28
    expect(statementDates('2026-02', { dueDay: 31, closingDaysBeforeDue: 7 }).closingDate).toBe('2026-02-21');
  });

  it('datas reais substituem a previsão', () => {
    const known = [{ referenceMonth: '2026-09', closingDate: '2026-08-28', dueDate: '2026-09-08' }];
    const s = statementDates('2026-09', itau, known);
    expect(s.closingDate).toBe('2026-08-28');
    expect(s.closingPredicted).toBe(false);
    expect(statementForPurchase('2026-08-28', itau, known).referenceMonth).toBe('2026-10');
  });

  it('compra no dia do fechamento cai na fatura seguinte', () => {
    expect(statementForPurchase('2026-08-28', itau)).toEqual({ referenceMonth: '2026-09', uncertain: true });
    expect(statementForPurchase('2026-08-29', itau).referenceMonth).toBe('2026-10');
    expect(statementForPurchase('2026-08-15', itau)).toEqual({ referenceMonth: '2026-09', uncertain: false });
  });

  it('melhor dia de compra', () => {
    expect(bestPurchaseDay('2026-08-20', itau)).toEqual({
      date: '2026-08-29',
      dueDate: '2026-10-05',
      daysToPay: 37,
    });
    expect(bestPurchaseDay('2026-08-29', itau).date).toBe('2026-08-29');
  });

  it('propriedade: cada compra cai na única fatura cujo intervalo a contém', () => {
    const rule = fc.record({
      dueDay: fc.integer({ min: 1, max: 31 }),
      closingDaysBeforeDue: fc.integer({ min: 1, max: 25 }),
    });
    const date = fc
      .date({
        min: new Date('2020-01-01T00:00:00Z'),
        max: new Date('2040-12-31T00:00:00Z'),
        noInvalidDate: true,
      })
      .map((d) => d.toISOString().slice(0, 10));
    fc.assert(
      fc.property(rule, date, (r, d) => {
        const { referenceMonth } = statementForPurchase(d, r);
        const cur = statementDates(referenceMonth, r);
        const prev = statementDates(addMonths(referenceMonth, -1), r);
        expect(prev.closingDate <= d && d < cur.closingDate).toBe(true);
        expect(cur.dueDate > cur.closingDate).toBe(true);
        // o dia seguinte nunca volta para uma fatura anterior
        expect(statementForPurchase(addDays(d, 1), r).referenceMonth >= referenceMonth).toBe(true);
      }),
    );
  });

  it('recusa regra inválida', () => {
    expect(() => statementForPurchase('2026-01-01', { dueDay: 0, closingDaysBeforeDue: 7 })).toThrow(
      RangeError,
    );
  });
});
