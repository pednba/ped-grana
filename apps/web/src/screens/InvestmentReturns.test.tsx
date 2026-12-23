import type { InvestmentReturnMonth } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compound, ReturnsSection, windowOf } from './InvestmentReturns';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Valores inventados.
const month = (m: string, over: Partial<InvestmentReturnMonth> = {}): InvestmentReturnMonth => ({
  month: m,
  effectivePct: 1,
  adjustedPct: 1,
  cdiPct: 1,
  dollarPct: 2,
  ibovespaPct: -3,
  inflationPct: 0.5,
  savingsPct: 0.6,
  pctOfCdi: 100,
  yieldCents: 100_000,
  grossCents: 10_000_000,
  netCents: 9_000_000,
  partialUntil: null,
  estimatedYieldCents: 100_050,
  diffCents: 50,
  check: 'ok',
  ...over,
});
const months = [
  month('2026-10', {
    effectivePct: 0.5,
    cdiPct: 1,
    pctOfCdi: 50,
    estimatedYieldCents: null,
    diffCents: null,
    check: 'none',
  }),
  month('2026-11', { effectivePct: 1, cdiPct: 1 }),
  month('2026-12', {
    effectivePct: 0.64,
    cdiPct: 0.8,
    pctOfCdi: 80,
    partialUntil: '2026-12-21',
    check: 'partial',
  }),
];

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('histórico de rentabilidade (#25)', () => {
  it('compõe a rentabilidade e recorta o período', () => {
    expect(compound([1, 1])).toBeCloseTo(2.01, 5);
    expect(compound([])).toBe(0);
    expect(windowOf(months, '6')).toHaveLength(3);
    expect(windowOf(months, 'year')).toHaveLength(3);
    expect(windowOf([...months, month('2027-01')], 'year').map((m) => m.month)).toEqual(['2027-01']);
  });

  it('mostra o acumulado, a conferência e troca o índice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ months }))),
    );
    wrap(<ReturnsSection />);
    expect(await screen.findByText(/Acumulado no período · 3 meses/)).toBeTruthy();
    expect(screen.getByText(/parcial, até 21\/12\/2026/)).toBeTruthy();
    // 1,005 × 1,01 × 1,0064 − 1 ≈ 2,17%
    expect(screen.getAllByText(/2,1\d%/).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 de 1 meses conferidos batem com o banco/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Inflação' }));
    expect(screen.queryByText('% do CDI', { selector: 'span.text-muted' })).toBeNull();
  });

  it('sem histórico, convida a importar e o texto colado é enviado', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.includes('/import')
        ? new Response(JSON.stringify({ months: 2, created: 2, updated: 0, partialUntil: null }))
        : new Response(JSON.stringify({ months: [] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    wrap(<ReturnsSection />);
    expect(await screen.findByText(/Ainda não há histórico/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Importar histórico' }));
    fireEvent.change(screen.getByLabelText('Texto do histórico'), { target: { value: 'Mês\tAjustada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(screen.getByText(/2 meses lidos: 2 novos, 0 atualizados/)).toBeTruthy());
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/import'))!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ text: 'Mês\tAjustada' });
  });
});
