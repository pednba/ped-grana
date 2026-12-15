import type { ThirdPartyItem, ThirdPartySettlement } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { balanceText, ThirdPartiesSheet } from './ThirdParties';

const DATA: ThirdPartySettlement = {
  people: [
    {
      personId: 'P2',
      version: 3,
      name: 'Rosângela',
      settleFrom: null,
      balanceCents: 15_000,
      months: [
        { month: '2026-03', spentCents: 15_000, paidCents: 0, balanceCents: 15_000, excluded: false },
        { month: '2026-02', spentCents: 8_000, paidCents: 8_000, balanceCents: 0, excluded: false },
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
      why: 'o valor é a parte da pessoa na fatura de 03/2026',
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
    expect(within(sug).getByText(/parte da pessoa na fatura de 03\/2026/)).toBeTruthy();
    const box = within(sug).getByRole('checkbox', { name: 'Sempre que vier de “JOAO CARLOS”' });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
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

  it('o confirmado ou recusado vira uma linha com "Desfazer"', async () => {
    const m = setup();
    const sug = await screen.findByRole('group', { name: 'Pix PIX TRANSF JOAO CARLOS' });
    fireEvent.click(within(sug).getByRole('button', { name: 'É de Rosângela' }));
    const done = await screen.findByRole('status');
    expect(within(done).getByText(/marcado como de Rosângela/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Pix PIX TRANSF JOAO CARLOS' })).toBeNull();
    const post = m.mock.calls.find(([u]) => u === '/api/reviews/r1/incoming-pix');
    expect(JSON.parse(String(post![1]!.body)).rule).toBe(false);
    fireEvent.click(within(done).getByRole('button', { name: 'Desfazer' }));
    await screen.findByRole('group', { name: 'Pix PIX TRANSF JOAO CARLOS' });
    expect(m).toHaveBeenCalledWith(
      '/api/reviews/r1/incoming-pix/undo',
      expect.objectContaining({ method: 'POST' }),
    );

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Pix PIX TRANSF JOAO CARLOS' })).getByRole('button', {
        name: 'Não é de Rosângela',
      }),
    );
    expect(within(await screen.findByRole('status')).getByText(/sugestão recusada/)).toBeTruthy();
    const rej = m.mock.calls.find(([u]) => u === '/api/reviews/r1/third-party-suggestion');
    expect(JSON.parse(String(rej![1]!.body))).toEqual({ personId: 'P2' });
  });

  it('começa o acerto num mês: grava na pessoa; mês fora da conta e "Contar todos os meses"', async () => {
    const m = setup();
    const card = await screen.findByRole('group', { name: 'Rosângela' });
    // O mês mais antigo já é o começo: sem o botão.
    fireEvent.click(within(card).getByRole('button', { name: /Fev\/26/ }));
    expect(within(card).queryByRole('button', { name: /Começar o acerto/ })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: /Mar\/26/ }));
    fireEvent.click(within(card).getByRole('button', { name: 'Começar o acerto em Mar/26' }));
    await waitFor(() => {
      const call = m.mock.calls.find(([u, i]) => u === '/api/people/P2' && i?.method === 'PATCH');
      expect(JSON.parse(String(call![1]!.body))).toEqual({ version: 3, settleFrom: '2026-03' });
    });
    cleanup();
    const [r] = DATA.people;
    const m2 = setup({
      ...DATA,
      people: [
        {
          ...r!,
          settleFrom: '2026-03',
          months: [r!.months[0]!, { ...r!.months[1]!, balanceCents: null, excluded: true }],
        },
      ],
    });
    const card2 = await screen.findByRole('group', { name: 'Rosângela' });
    expect(within(card2).getByText('fora da conta')).toBeTruthy();
    expect(within(card2).getByText(/Saldo contado desde Mar\/26/)).toBeTruthy();
    fireEvent.click(within(card2).getByRole('button', { name: 'Contar todos os meses' }));
    await waitFor(() => {
      const call = m2.mock.calls.find(([u, i]) => u === '/api/people/P2' && i?.method === 'PATCH');
      expect(JSON.parse(String(call![1]!.body))).toEqual({ version: 3, settleFrom: null });
    });
  });

  it('sem ninguém cadastrado como Terceiro, explica como começar', async () => {
    setup({ people: [], suggestions: [] });
    expect(await screen.findByText(/Ninguém cadastrado como Terceiro/)).toBeTruthy();
  });
});
