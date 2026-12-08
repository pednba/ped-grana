import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  competenceDate,
  parseInstallmentMarker,
  projectInstallments,
  splitInstallments,
} from './installments';
import { cents } from './money';

describe('parcelas', () => {
  it('competência: parcela n = compra + (n − 1) meses', () => {
    expect(competenceDate('2026-01-31')).toBe('2026-01-31');
    expect(competenceDate('2026-01-31', 2)).toBe('2026-02-28');
    expect(competenceDate('2026-11-10', 3)).toBe('2027-01-10');
    expect(() => competenceDate('2026-01-01', 0)).toThrow(RangeError);
  });

  it('reconhece a marcação na descrição', () => {
    expect(parseInstallmentMarker('NETSHOES PARC 03/05')).toEqual({ number: 3, total: 5 });
    expect(parseInstallmentMarker('Magalu 02/10')).toEqual({ number: 2, total: 10 });
    expect(parseInstallmentMarker('Loja X Parcela 3 de 5')).toEqual({ number: 3, total: 5 });
    expect(parseInstallmentMarker('Uber')).toBeNull();
    expect(parseInstallmentMarker('Algo 06/05')).toBeNull();
  });

  it('projeta as parcelas restantes e respeita o cancelamento', () => {
    const g = {
      purchaseDate: '2026-04-12',
      installmentAmount: cents(7202),
      total: 5,
      knownNumber: 2,
      knownStatementMonth: '2026-06',
    };
    expect(projectInstallments(g)).toEqual([
      { number: 3, statementMonth: '2026-07', competenceMonth: '2026-06', amount: 7202 },
      { number: 4, statementMonth: '2026-08', competenceMonth: '2026-07', amount: 7202 },
      { number: 5, statementMonth: '2026-09', competenceMonth: '2026-08', amount: 7202 },
    ]);
    expect(projectInstallments({ ...g, cancelled: true })).toEqual([]);
  });

  it('propriedade: a divisão em parcelas sempre fecha com o total', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), fc.integer({ min: 1, max: 48 }), (total, n) => {
        const parts = splitInstallments(cents(total), n);
        expect(parts).toHaveLength(n);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThan(n);
      }),
    );
  });
});
