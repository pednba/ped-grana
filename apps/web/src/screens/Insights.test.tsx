import type { RecurrenceItem, RecurrenceList, Report } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recurrencesHint, RecurrencesSheet } from './Recurrences';
import { reportCsv } from './Reports';

const base: RecurrenceItem = {
  id: 'R1',
  name: 'Streaming Exemplo',
  merchantName: 'Streaming Exemplo',
  cardId: 'C1',
  accountId: null,
  where: 'Cartão Teste',
  cadence: 'monthly',
  amountCents: 3990,
  lastAmountCents: 3990,
  lastDate: '2026-11-05',
  nextDate: '2026-12-05',
  status: 'suggested',
  source: 'detected',
  occurrences: 3,
  alerts: [],
  monthlyCents: 3990,
  version: 2,
};
const LIST: RecurrenceList = {
  items: [
    base,
    {
      ...base,
      id: 'R2',
      name: 'Academia Exemplo',
      status: 'active',
      source: 'user',
      amountCents: 10000,
      lastAmountCents: 12500,
      alerts: ['changed'],
      monthlyCents: 10000,
      version: 1,
    },
  ],
  monthlyActiveCents: 10000,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('recorrentes', () => {
  it('dica, sugestão confirmada com a versão e aviso de valor', async () => {
    expect(recurrencesHint(LIST)).toBe('1 sugestão · 1 aviso');
    const m = vi.fn(async (url: string, _init?: RequestInit) =>
      url === '/api/recurrences' ? new Response(JSON.stringify(LIST)) : new Response('{}'),
    );
    vi.stubGlobal('fetch', m);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RecurrencesSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('R$ 100,00', { selector: 'span.font-display' })).toBeTruthy();
    expect(screen.getByText('valor mudou')).toBeTruthy();
    const sug = screen.getByRole('group', { name: 'Streaming Exemplo' });
    fireEvent.click(within(sug).getByRole('button', { name: 'É recorrente' }));
    await waitFor(() => {
      const call = m.mock.calls.find(([u, i]) => u === '/api/recurrences/R1' && i?.method === 'PATCH');
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ version: 2, action: 'confirm' });
    });
  });
});

describe('CSV do relatório', () => {
  const r: Report = {
    from: '2026-10',
    to: '2026-11',
    months: ['2026-10', '2026-11'],
    categories: [
      {
        categoryId: 'A',
        name: 'Alimentação; casa',
        months: [150050, 0],
        totalCents: 150050,
        averageCents: 150050,
        currentCents: 0,
        deviationCents: -150050,
        deviationPct: -1,
      },
    ],
    monthTotals: [150050, 0],
    totalCents: 150050,
    baseMonths: ['2026-10'],
    averageCents: 150050,
    currentCents: 0,
    merchants: [{ key: 'd:X', name: '=SOMA(1)', count: 2, totalCents: 1000 }],
    byTreatment: [{ treatment: 'personal', totalCents: 150050, count: 2 }],
    byPerson: [],
  };

  it('pt usa ; e vírgula decimal; en usa , e ponto; protege fórmulas', () => {
    const pt = reportCsv(r, 'pt').split('\r\n');
    expect(pt[0]).toBe('Categoria;2026-10;2026-11;Total;Média;Desvio do mês atual');
    expect(pt[1]).toBe('"Alimentação; casa";1500,50;0,00;1500,50;1500,50;-1500,50');
    expect(pt).toContain("'=SOMA(1);2;10,00");
    const en = reportCsv(r, 'en').split('\r\n');
    expect(en[1]).toBe('Alimentação; casa,1500.50,0.00,1500.50,1500.50,-1500.50');
  });
});
