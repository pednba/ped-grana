import type { ThirdPartyItem, ThirdPartySettlement } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { balanceText, ThirdPartiesSheet } from './ThirdParties';

const DATA: ThirdPartySettlement = {
  people: [
    {
      personId: 'P2',
      name: 'Rosângela',
      balanceCents: 15_000,
      months: [
        { month: '2026-03', spentCents: 15_000, paidCents: 0, balanceCents: 15_000 },
        { month: '2026-02', spentCents: 8_000, paidCents: 8_000, balanceCents: 0 },
      ],
      lastPayment: { date: '2026-02-06', amountCents: 8_000 },
      notThirdPartyCount: 2,
    },
  ],
  suggestions: [
    {
      reviewId: 'r1',
      reviewVersion: 4,
      transactionId: 't1',
      date: '2026-03-06',
      description: 'PIX TRANSF JOAO CARLOS',
      counterparty: 'JOAO CARLOS',
      amountCents: 15_000,
      personId: 'P2',
      personName: 'Rosângela',
      why: 'o valor é a parte dela na fatura de 03/2026',
    },
  ],
};
const ITEMS: ThirdPartyItem[] = [
  {
    id: 'i1',
    date: '2026-02-10',
    description: 'Farmacia Boa',
    amountCents: 16_000,
    direction: 'debit',
    type: 'purchase',
    where: 'Itau Black',
  },
  {
    id: 'i2',
    date: '2026-02-12',
    description: 'Estorno Farmacia Boa',
    amountCents: 1_000,
    direction: 'credit',
    type: 'refund',
    where: 'Itau Black',
  },
];

function setup(data: ThirdPartySettlement = DATA) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/third-parties') return new Response(JSON.stringify(data));
    if (url.startsWith('/api/third-parties/P2/items')) return new Response(JSON.stringify(ITEMS));
    return new Response(JSON.stringify({ ok: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThirdPartiesSheet onClose={() => {}} />
    </QueryClientProvider>,
  );
  return fetchMock;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('acerto com terceiros', () => {
  it('texto do saldo', () => {
    expect(balanceText('Ana', 1234)).toBe('Ana te deve R$ 12,34');
    expect(balanceText('Ana', 0)).toBe('Quitado');
    expect(balanceText('Ana', -500)).toBe('Você deve R$ 5,00 a Ana');
  });

  it('mostra o saldo, abre o mês e confirma o Pix sugerido com regra', async () => {
    const m = setup();
    const card = await screen.findByRole('group', { name: 'Rosângela' });
    expect(within(card).getByText('Rosângela te deve R$ 150,00')).toBeTruthy();
    expect(within(card).getByText(/2 lançamentos dela não estão como Terceiro/)).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: /Mar\/26/ }));
    const list = await screen.findByRole('list', { name: 'Lançamentos de Mar/26' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(within(list).getByText(/12\/02 · Estorno Farmacia Boa/)).toBeTruthy();
    expect(m).toHaveBeenCalledWith('/api/third-parties/P2/items?month=2026-03', expect.anything());

    const sug = screen.getByRole('group', { name: 'Pix PIX TRANSF JOAO CARLOS' });
    expect(within(sug).getByText(/parte dela na fatura de 03\/2026/)).toBeTruthy();
    fireEvent.click(within(sug).getByRole('button', { name: 'É de Rosângela' }));
    await waitFor(() => {
      const post = m.mock.calls.find(
        ([u, i]) => u === '/api/reviews/r1/incoming-pix' && i?.method === 'POST',
      );
      expect(JSON.parse(String(post![1]!.body))).toEqual({
        version: 4,
        choice: 'third_party',
        personId: 'P2',
        rule: true,
      });
    });
  });

  it('sem ninguém cadastrado como Terceiro, explica como começar', async () => {
    setup({ people: [], suggestions: [] });
    expect(await screen.findByText(/Ninguém cadastrado como Terceiro/)).toBeTruthy();
  });
});
