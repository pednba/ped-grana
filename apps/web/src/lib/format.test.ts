import { describe, expect, it } from 'vitest';
import { dayMonth, moneyText, parseMoney } from './format';

describe('formatação', () => {
  it('lê e escreve valores em reais', () => {
    expect(parseMoney('12.500,00')).toBe(1_250_000);
    expect(parseMoney('  ')).toBeNull();
    expect(parseMoney('abc')).toBeUndefined();
    expect(moneyText(1_250_000)).toBe('12.500,00');
    expect(moneyText(null)).toBe('');
  });
  it('mostra dia/mês', () => expect(dayMonth('2026-09-08')).toBe('08/09'));
});
