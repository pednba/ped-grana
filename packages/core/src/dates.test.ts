import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonthsToDate,
  bankHolidays,
  businessDaysBetween,
  diffDays,
  easter,
  isBusinessDay,
  isValidDate,
  makeDate,
  nextBusinessDay,
} from './dates';

const anyDate = fc
  .date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2060-12-31T00:00:00Z'), noInvalidDate: true })
  .map((d) => d.toISOString().slice(0, 10));

describe('datas', () => {
  it('valida e soma dias e meses', () => {
    expect(isValidDate('2026-02-30')).toBe(false);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonthsToDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsToDate('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsToDate('2026-11-15', 3)).toBe('2027-02-15');
  });

  it('calcula a Páscoa e os feriados móveis', () => {
    expect(easter(2026)).toBe('2026-04-05');
    expect(easter(2027)).toBe('2027-03-28');
    const h = bankHolidays(2026);
    expect(h.get('2026-02-16')).toBe('Carnaval');
    expect(h.get('2026-02-17')).toBe('Carnaval');
    expect(h.get('2026-04-03')).toBe('Sexta-feira Santa');
    expect(h.get('2026-06-04')).toBe('Corpus Christi');
    expect(h.has('2026-11-20')).toBe(true);
    expect(bankHolidays(2023).has('2023-11-20')).toBe(false);
  });

  it('desliza o vencimento de 05/09/2026 para 08/09 (sábado, domingo e 7 de setembro)', () => {
    expect(nextBusinessDay('2026-09-05')).toBe('2026-09-08');
    expect(isBusinessDay('2026-09-08')).toBe(true);
  });

  it('conta dias úteis', () => {
    // sexta 04/09 → terça 08/09: só a terça é útil.
    expect(businessDaysBetween('2026-09-04', '2026-09-08')).toBe(1);
    expect(businessDaysBetween('2026-09-08', '2026-09-04')).toBe(-1);
  });

  it('propriedades: ida e volta e próximo dia útil', () => {
    fc.assert(
      fc.property(anyDate, fc.integer({ min: -4000, max: 4000 }), (d, n) => {
        expect(diffDays(d, addDays(d, n))).toBe(n);
        expect(addDays(addDays(d, n), -n)).toBe(d);
      }),
    );
    fc.assert(
      fc.property(anyDate, (d) => {
        const b = nextBusinessDay(d);
        expect(isBusinessDay(b)).toBe(true);
        expect(b >= d).toBe(true);
        expect(diffDays(d, b)).toBeLessThanOrEqual(5);
      }),
    );
  });

  it('makeDate normaliza', () => {
    expect(makeDate(2026, 13, 1)).toBe('2027-01-01');
  });
});
