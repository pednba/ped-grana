import type { InvestmentYield } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvestmentsSheet, investmentYieldLine } from './Investments';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const period = (yieldCents: number, fromDate = '2026-11-30') => ({
  fromDate,
  startCents: 150_000,
  endCents: 161_500,
  flowCents: 10_000,
  yieldCents,
  yieldPct: 1,
  shortHistory: false,
});
const change = (c: number) => ({ startCents: 50_000, changeCents: c, changePct: 2 });
const reply: InvestmentYield = {
  asOfDate: '2026-12-20',
  firstDate: '2026-11-30',
  totalCents: 161_500,
  month: period(1_500),
  year: { ...period(4_000, '2026-11-30'), shortHistory: true },
  since: period(4_000, '2026-11-30'),
  groups: [
    {
      group: 'Renda fixa',
      totalCents: 60_500,
      items: [
        {
          product: 'CDB Y',
          cents: 60_500,
          accountId: null,
          month: change(10_500),
          year: change(10_500),
          since: change(10_500),
        },
      ],
    },
  ],
  series: [
    { month: '2026-11', totalCents: 150_000, contributedCents: 150_000, yieldCents: 0 },
    { month: '2026-12', totalCents: 161_500, contributedCents: 160_000, yieldCents: 1_500 },
  ],
};

describe('tela de Investimentos (#22)', () => {
  it('mostra o rendimento do mês, troca de período e avisa do histórico curto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(reply))),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InvestmentsSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('CDB Y')).toBeTruthy();
    expect(screen.getByText(/\+R\$\s*15,00/)).toBeTruthy();
    expect(screen.getByText(/Desde a leitura de 30\/11\/2026/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '12 meses' }));
    expect(screen.getByText(/Desde 30\/11\/2026, quando a leitura começou/)).toBeTruthy();
    expect(screen.getByText(/\+R\$\s*40,00/)).toBeTruthy();
  });

  it('sem leitura, explica e não quebra', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ...reply,
              asOfDate: null,
              groups: [],
              series: [],
              month: null,
              year: null,
              since: null,
            }),
          ),
      ),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InvestmentsSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Ainda não há leitura dos investimentos/)).toBeTruthy();
  });

  it('a linha do Início só existe com rendimento do mês', () => {
    expect(investmentYieldLine(null)).toBeNull();
    expect(investmentYieldLine({ ...reply, month: null })).toBeNull();
    expect(investmentYieldLine(reply)).toMatch(/\+R\$\s*15,00 no mês/);
  });
});
