import type { ReviewItem, ReviewList } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewSheet } from './Review';

const tx = (id: string, description: string): ReviewItem['transaction'] => ({
  id,
  date: '2026-11-20',
  description,
  amountCents: 12_345,
  direction: 'debit',
  categoryId: null,
  counterparty: null,
  version: 2,
});
const items: ReviewItem[] = [
  {
    id: 'r1',
    reason: 'rule_review',
    status: 'open',
    createdAt: '2026-12-01T00:00:00.000Z',
    version: 1,
    detail: null,
    statementId: null,
    accountId: null,
    card: null,
    transaction: tx('t1', 'UBER TRIP'),
  },
  {
    id: 'r2',
    reason: 'possible_duplicate',
    status: 'open',
    createdAt: '2026-12-01T00:00:00.000Z',
    version: 4,
    detail: null,
    statementId: null,
    accountId: null,
    card: null,
    transaction: tx('t2', 'PADARIA'),
  },
];

function setup() {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith('/api/reviews?')) {
      const reason = new URL(url, 'http://x').searchParams.get('reason');
      const list: ReviewList = { items: items.filter((i) => !reason || i.reason === reason), open: 2 };
      return new Response(JSON.stringify(list));
    }
    if (url.startsWith('/api/reviews/')) return new Response(JSON.stringify({ ok: true }));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReviewSheet onClose={() => {}} />
    </QueryClientProvider>,
  );
  return fetchMock;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Revisão', () => {
  it('lista os abertos, filtra por motivo e resolve/descarta com a versão vista', async () => {
    const fetchMock = setup();
    const list = await screen.findByRole('list', { name: 'Itens de revisão' });
    await within(list).findByText('UBER TRIP');
    expect(screen.getByText('2 itens abertos')).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'possível duplicidade' }));
    await waitFor(() => expect(within(list).queryByText('UBER TRIP')).toBeNull());
    expect(within(list).getByText('PADARIA')).toBeTruthy();

    fireEvent.click(within(list).getByRole('button', { name: 'Descartar' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => u === '/api/reviews/r2/dismiss');
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ version: 4 });
    });
  });

  it('abre o lançamento no lugar da fila', async () => {
    setup();
    const list = await screen.findByRole('list', { name: 'Itens de revisão' });
    fireEvent.click((await within(list).findAllByRole('button', { name: 'Abrir lançamento' }))[0]!);
    expect(await screen.findByRole('dialog', { name: 'Lançamento' })).toBeTruthy();
  });

  it('final de cartão novo mostra o final, o cartão e a pessoa', async () => {
    items.push({
      id: 'r3',
      reason: 'unknown_plastic',
      status: 'open',
      createdAt: '2026-12-01T00:00:00.000Z',
      version: 1,
      detail: { last4: '4321', kind: 'virtual_recurring', row: 3, person: 'Ana' },
      statementId: 's1',
      accountId: null,
      card: { id: 'c1', name: 'Itaú Visa' },
      transaction: null,
    });
    setup();
    expect(await screen.findByText('Final 4321 · Itaú Visa')).toBeTruthy();
    expect(screen.getByText(/Novo cartão virtual, cadastrado sozinho na importação \(Ana\)/)).toBeTruthy();
    items.pop();
  });

  it('Pix recebidos: marca todos como receita depois de confirmar', async () => {
    const pix = (id: string): ReviewItem => ({
      id,
      reason: 'incoming_pix',
      status: 'open',
      createdAt: '2026-12-01T00:00:00.000Z',
      version: 1,
      detail: null,
      statementId: null,
      accountId: null,
      card: null,
      transaction: { ...tx(`t-${id}`, `PIX ${id}`)!, direction: 'credit' },
    });
    items.push(pix('p1'), pix('p2'));
    const fetchMock = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar os 2 Pix recebidos como receita' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar (2)' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/reviews/incoming-pix/bulk-income', expect.anything()),
    );
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/reviews/incoming-pix/bulk-income')!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: ['p1', 'p2'] });
    items.splice(-2);
  });
});
