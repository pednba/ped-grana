import { describe, expect, it } from 'vitest';
import { parseItauReturns, parsePct } from './itau-returns';

// Valores inventados; o formato é o da página do Itaú colada numa planilha (ponto decimal, "01.07").
const SHEET = [
  'Rentabilidade e saldo do mês vigente atualizados até 21/12/2026',
  'Mês\tAjustada\tEfetiva\tCDI\t% do CDI',
  'dezembro 2026\t0.50\t0.50\t0.80\t62.5',
  'novembro 2026\t0.90\t0.90\t01.00\t90',
  'Mês\tRendeu\tSaldo Bruto\tSaldo Líquidoinformacao_outline',
  'dezembro 2026\tR$ 1.500,25\tR$ 300.000,00\tR$ 290.000,10',
  'novembro 2026\tR$ 800,00\tR$ 90.000,50\tR$ 80.000,00',
  'Mês\tAjustada\tEfetiva\tCDI\tDólar\tIbovespa\tInflação\tPoupança',
  'dezembro 2026\t0.50\t0.50\t0.80\t2.1\t-5.92\t0.39\t0.42',
  'novembro 2026\t0.90\t0.90\t01.00\t-0.01\t05.03\t0.82\t0.67',
].join('\n');

describe('parseItauReturns', () => {
  it('junta as três tabelas por mês, em ordem', () => {
    const r = parseItauReturns(SHEET);
    expect(r.partialUntil).toBe('2026-12-21');
    expect(r.months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(r.months[1]).toMatchObject({
      effectivePct: 0.5,
      cdiPct: 0.8,
      dollarPct: 2.1,
      ibovespaPct: -5.92,
      inflationPct: 0.39,
      savingsPct: 0.42,
      yieldCents: 150025,
      grossCents: 30000000,
      netCents: 29000010,
    });
    expect(r.months[0]).toMatchObject({ cdiPct: 1, ibovespaPct: 5.03, yieldCents: 80000 });
  });

  it('lê o formato da página (vírgula, %) e ignora o que não é tabela', () => {
    const r = parseItauReturns(
      'Rentabilidade da carteira\nMês  Ajustada  Efetiva  CDI\nmarço 2026  0,71%  0,72%  1,21%\nsem relação  1  2',
    );
    expect(r.months).toEqual([
      expect.objectContaining({ month: '2026-03', adjustedPct: 0.71, effectivePct: 0.72, cdiPct: 1.21 }),
    ]);
    expect(r.partialUntil).toBeNull();
  });

  it('devolve vazio quando não há tabela', () => {
    expect(parseItauReturns('qualquer coisa').months).toEqual([]);
  });

  it('parsePct', () => {
    expect(parsePct('0,64%')).toBe(0.64);
    expect(parsePct('01.07')).toBe(1.07);
    expect(parsePct('−5.92')).toBe(-5.92);
    expect(parsePct('')).toBeNull();
    expect(parsePct('abc')).toBeNull();
  });
});
