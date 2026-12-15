import { describe, expect, it } from 'vitest';
import { estimateOther, forecastOpenStatement, monthsBetween } from './forecast';

describe('previsão de fatura', () => {
  it('estimativa é a média das últimas 3', () => {
    expect(estimateOther([])).toBe(0);
    expect(estimateOther([100])).toBe(100);
    expect(estimateOther([999, 100, 200, 301])).toBe(200);
  });

  it('fatura aberta: lançado + parcelas pendentes + o que falta da estimativa', () => {
    const f = forecastOpenStatement({
      postedCents: 1_000,
      postedInstallmentsCents: 400,
      pendingInstallmentsCents: 300,
      otherEstimateCents: 2_000,
    });
    expect(f).toEqual({ forecastCents: 2_700, installmentsCents: 700, estimateRemainingCents: 1_400 });
  });

  it('gasto acima da estimativa: a estimativa não soma nada', () => {
    const f = forecastOpenStatement({
      postedCents: 5_000,
      postedInstallmentsCents: 0,
      pendingInstallmentsCents: 100,
      otherEstimateCents: 2_000,
    });
    expect(f.forecastCents).toBe(5_100);
    expect(f.estimateRemainingCents).toBe(0);
  });

  it('meses do período', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsBetween('2026-11', '2026-10')).toEqual([]);
  });
});
