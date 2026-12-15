import { describe, expect, it } from 'vitest';
import { cents, formatBRL, parseBRL, searchAmountRange, sum } from './money';

describe('money', () => {
  it('formata em reais', () => {
    expect(formatBRL(cents(123456))).toBe('R$ 1.234,56');
    expect(formatBRL(cents(-5))).toBe('-R$ 0,05');
  });

  it.each([
    ['1.234,56', 123456],
    ['R$ 10', 1000],
    ['-12,3', -1230],
    ['1234.56', 123456],
    ['0,01', 1],
    ['(5,00)', -500],
    ['1.000.000', 100000000],
  ])('lê %s', (text, expected) => {
    expect(parseBRL(text)).toBe(expected);
  });

  it('recusa texto inválido', () => {
    expect(() => parseBRL('abc')).toThrow();
    expect(() => parseBRL('1,234')).toThrow();
  });

  it('soma sem erro de ponto flutuante', () => {
    expect(sum([cents(10), cents(20)])).toBe(30);
    expect(() => cents(0.1)).toThrow();
  });
});

describe('searchAmountRange', () => {
  it('lê valor com e sem centavos; texto comum não é valor', () => {
    expect(searchAmountRange('4658,02')).toEqual({ min: 465802, max: 465802 });
    expect(searchAmountRange('R$ 4.658,02')).toEqual({ min: 465802, max: 465802 });
    expect(searchAmountRange('4658')).toEqual({ min: 465800, max: 465899 });
    expect(searchAmountRange('4.658')).toEqual({ min: 465800, max: 465899 });
    expect(searchAmountRange('uber')).toBeNull();
    expect(searchAmountRange('0')).toBeNull();
  });
});
