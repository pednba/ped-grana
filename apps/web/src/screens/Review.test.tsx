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
    if (url === '/api/reviews/bulk') {
      const ids = JSON.parse(String(_init?.body)).ids as string[];
      return new Response(JSON.stringify({ done: ids.length, skipped: 0, changed: 0 }));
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

    fireEvent.click(screen.getByRole('button', { name: /^possível duplicidade/ }));
    await waitFor(() => expect(within(list).queryByText('UBER TRIP')).toBeNull());
    expect(within(list).getByText('PADARIA')).toBeTruthy();

    fireEvent.click(within(list).getByRole('button', { name: 'Descartar' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => u === '/api/reviews/r2/dismiss');
      expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ version: 4 });
    });
  });

  it('abre o lançamento por cima da fila e volta na mesma rolagem', async () => {
    setup();
    const list = await screen.findByRole('list', { name: 'Itens de revisão' });
    const scroller = list.closest('.overflow-y-auto')!;
    scroller.scrollTop = 480;
    fireEvent.click((await within(list).findAllByRole('button', { name: 'Abrir lançamento' }))[0]!);
    expect(await screen.findByRole('dialog', { name: 'Lançamento' })).toBeTruthy();
    // A fila fica montada, só escondida: some da árvore acessível enquanto o lançamento está aberto.
    expect(screen.queryByRole('dialog', { name: 'Revisão' })).toBeNull();
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Lançamento' })).getAllByRole('button', {
        name: 'Fechar',
      })[0]!,
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Lançamento' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Revisão' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Itens de revisão' })).toBe(list);
    expect(scroller.scrollTop).toBe(480);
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

  it('busca por texto ou valor e decide os selecionados de uma vez, com confirmação', async () => {
    items.push({
      id: 'r4',
      reason: 'ai_category_suggestion',
      status: 'open',
      createdAt: '2026-12-01T00:00:00.000Z',
      version: 3,
      detail: {
        categoryId: 'k1',
        categoryName: 'Saúde › Farmácia',
        confidence: 0.6,
        suggestionIds: [],
        count: 1,
      },
      statementId: null,
      accountId: null,
      card: null,
      transaction: { ...tx('t4', 'DROGARIA EXEMPLO')!, amountCents: 465_802 },
    });
    const fetchMock = setup();
    const list = await screen.findByRole('list', { name: 'Itens de revisão' });
    await within(list).findByText('DROGARIA EXEMPLO');
    const search = screen.getByRole('searchbox', { name: 'Buscar na revisão' });

    // Valor sem centavos acha qualquer centavo desses reais; texto ignora acento e caixa.
    fireEvent.change(search, { target: { value: '4658' } });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.change(search, { target: { value: 'farmácia' } });
    expect(within(list).getByText('DROGARIA EXEMPLO')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'padaria' } });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('PADARIA')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });

    // Motivos com contagem; a categoria sugerida pela IA filtra as sugestões.
    expect(screen.getByRole('button', { name: 'sugestão de categoria (1)' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Selecionar' }));
    const bar = screen.getByRole('group', { name: 'Ação em massa' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Selecionar os 3 da lista' }));
    expect(within(bar).getByText('3 selecionados')).toBeTruthy();
    // Desmarca um tocando no item.
    fireEvent.click(within(list).getAllByRole('checkbox')[0]!);
    expect(within(bar).getByText('2 selecionados')).toBeTruthy();
    // Sugestão da IA: aceitar/recusar; "Resolver" vale só para os outros.
    expect(within(bar).getByRole('button', { name: 'Resolver (1)' })).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Recusar sugestões (1)' }));
    expect(within(bar).getByText(/Recusar 1 sugestões da IA/)).toBeTruthy();
    fireEvent.click(within(bar).getByRole('button', { name: 'Confirmar (1)' }));
    expect(await within(bar).findByRole('status')).toBeTruthy();
    const call = fetchMock.mock.calls.find(([u]) => u === '/api/reviews/bulk')!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ action: 'ai_reject', ids: ['r4'] });
    expect(within(bar).getByText('0 selecionados')).toBeTruthy();
    items.pop();
  });

  it('agrupa as sugestões da IA pela categoria sugerida, a maior primeiro', async () => {
    const ai = (id: string, cat: string): ReviewItem => ({
      id,
      reason: 'ai_category_suggestion',
      status: 'open',
      createdAt: '2026-12-01T00:00:00.000Z',
      version: 1,
      detail: { categoryId: cat, categoryName: cat, confidence: 0.6, suggestionIds: [], count: 1 },
      statementId: null,
      accountId: null,
      card: null,
      transaction: tx(`t-${id}`, `LOJA ${id}`)!,
    });
    items.push(ai('a1', 'Lazer'), ai('a2', 'Mercado'), ai('a3', 'Mercado'));
    setup();
    const list = await screen.findByRole('list', { name: 'Itens de revisão' });
    await within(list).findByText('LOJA a1');
    const group = screen.getByRole('group', { name: 'Categoria sugerida pela IA' });
    const chips = within(group)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(chips).toEqual(['Mercado (2)', 'Lazer (1)']);
    fireEvent.click(within(group).getByRole('button', { name: 'Mercado (2)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).queryByText('LOJA a1')).toBeNull();
    expect(screen.getByText('2 de 2 itens abertos')).toBeTruthy();
    items.splice(-3);
  });
});
