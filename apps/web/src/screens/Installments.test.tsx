import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstallmentsSheet } from './Installments';

const plan = {
  groupId: 'g1',
  txId: 't1',
  cardId: 'c1',
  cardName: 'Itaú Black',
  description: 'Loja Parcelada',
  purchaseDate: '2026-01-10',
  installmentCents: 10_000,
  totalCents: 50_000,
  total: 5,
  lastNumber: 3,
  remaining: 2,
  remainingCents: 20_000,
  nextMonth: '2026-05',
  lastMonth: '2026-06',
  categoryName: 'Casa',
  dependent: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Compras parceladas', () => {
  it('lista parcela n de N, faltam e última fatura; filtra por cartão', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/cards')
        return new Response(
          JSON.stringify([
            { id: 'c1', name: 'Itaú Black', status: 'active' },
            { id: 'c2', name: 'Nubank', status: 'active' },
          ]),
        );
      if (url.startsWith('/api/installments'))
        return new Response(
          JSON.stringify(
            url.includes('c2')
              ? { items: [], totalRemainingCents: 0 }
              : { items: [plan], totalRemainingCents: 20_000 },
          ),
        );
      return new Response('[]');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InstallmentsSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    const item = (await screen.findByText('Loja Parcelada')).closest('li')!;
    expect(item.textContent).toMatch(/3\/5/);
    expect(item.textContent).toMatch(/R\$\s200,00a pagar/);
    expect(item.textContent).toMatch(/5× R\$\s100,00 · total R\$\s500,00/);
    expect(item.textContent).toMatch(/última em Jun\/26/);
    expect(item.textContent).toMatch(/Itaú Black · 10\/01 · Casa/);
    expect(screen.getByRole('progressbar', { name: 'Parcela 3 de 5' })).toBeTruthy();
    expect(screen.getByText(/em 1 compra$/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Nubank' }));
    await waitFor(() => expect(screen.getByText('Nenhuma compra parcelada em curso.')).toBeTruthy());
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain('/api/installments?cardIds=c2');
  });

  it('tocar numa compra abre a edição da última parcela', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('/api/installments'))
        return new Response(JSON.stringify({ items: [plan], totalRemainingCents: 20_000 }));
      return new Response('[]');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InstallmentsSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Loja Parcelada: abrir lançamento' }));
    await waitFor(() => expect(fetchMock.mock.calls.map((c) => c[0])).toContain('/api/transactions/t1'));
  });
});
