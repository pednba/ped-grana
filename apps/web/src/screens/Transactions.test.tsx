import type { CategoryTree, Person, Tag, TxDetail, TxItem, TxPage } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetTxFiltersMemory, Transactions } from './Transactions';
import { ManualSheet } from './TxForms';

function item(over: Partial<TxItem> = {}): TxItem {
  return {
    id: 't1',
    kind: 'purchase',
    direction: 'debit',
    amountCents: 3_990,
    date: '2026-12-02',
    purchaseDate: '2026-12-02',
    postingDate: null,
    description: 'NETFLIX',
    counterparty: null,
    merchantName: null,
    categoryId: null,
    categoryName: null,
    categoryStatus: 'none',
    categorySource: null,
    treatment: 'personal',
    treatmentSource: 'default',
    treatmentLocked: false,
    personId: 'p1',
    personName: 'Pedro',
    cardId: 'c1',
    cardName: 'Itaú Visa',
    plasticLast4: '1234',
    accountId: null,
    accountName: null,
    statementId: 's1',
    installment: null,
    origin: 'import',
    reviewStatus: 'reviewed',
    reconciliationStatus: 'none',
    tags: [],
    notes: null,
    deleted: false,
    version: 3,
    ...over,
  };
}
const items = [
  item(),
  item({ id: 't2', description: 'FEIRA', origin: 'manual', amountCents: 4_550, reviewStatus: 'pending' }),
  item({ id: 't3', description: 'SALÁRIO', direction: 'credit', amountCents: 500_000, treatment: 'income' }),
];
const page: TxPage = {
  items,
  nextCursor: null,
  summary: { count: 3, debitCents: 8_540, creditCents: 500_000 },
};
const cats: CategoryTree[] = [
  { id: 'k1', name: 'Lazer', version: 1, children: [{ id: 'k2', name: 'Streaming', version: 1 }] },
];
const people: Person[] = [{ id: 'p1', name: 'Pedro', role: 'holder', active: true, version: 1 }];
const tags: Tag[] = [{ id: 'g1', name: 'viagem', version: 1 }];
const detail: TxDetail = {
  ...items[0]!,
  source: {
    kind: 'import',
    fileName: 'fatura-dez.xlsx',
    batchId: 'b1',
    importedAt: '2026-12-03T12:00:00.000Z',
  },
  related: null,
  split: null,
  paidStatement: null,
  reviews: [],
  history: [
    {
      at: '2026-12-04T12:00:00.000Z',
      actor: 'user',
      action: 'update',
      changes: [{ field: 'treatment', before: 'third_party', after: 'personal' }],
    },
    { at: '2026-12-03T12:00:00.000Z', actor: 'import:b1', action: 'insert', changes: [] },
  ],
};

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown } | undefined;

function setup(handler: Handler = () => undefined, props: Parameters<typeof Transactions>[0] = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const r = handler(url, init);
    if (r) return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    if (url.startsWith('/api/transactions?')) return new Response(JSON.stringify(page));
    if (url === '/api/transactions/t1') return new Response(JSON.stringify(detail));
    if (url === '/api/categories') return new Response(JSON.stringify(cats));
    if (url === '/api/people') return new Response(JSON.stringify(people));
    if (url === '/api/tags') return new Response(JSON.stringify(tags));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Transactions {...props} />
    </QueryClientProvider>,
  );
  return fetchMock;
}
const listUrls = (m: ReturnType<typeof setup>) =>
  m.mock.calls.map(([u]) => u as string).filter((u) => u.startsWith('/api/transactions?'));
const sentBody = (m: ReturnType<typeof setup>, url: string, method: string) => {
  const call = m.mock.calls.find(([u, i]) => u === url && i?.method === method);
  return call ? JSON.parse(call[1]!.body as string) : undefined;
};

beforeAll(() => {
  // O jsdom não tem layout: dá altura ao contêiner para a lista virtualizada renderizar as linhas.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
});
afterEach(() => {
  cleanup();
  resetTxFiltersMemory();
  vi.unstubAllGlobals();
});

describe('aba Transações', () => {
  it('lista com resumo, selos de origem e status e valor de entrada em verde', async () => {
    setup();
    const list = await screen.findByRole('list', { name: 'Lançamentos' });
    await within(list).findByText('FEIRA');
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText(/3 lançamentos · saídas R\$\s85,40 · entradas R\$\s5\.000,00/)).toBeTruthy();
    const feira = within(list).getByText('FEIRA').closest('button')!;
    expect(feira.textContent).toMatch(/manual/);
    expect(feira.textContent).toMatch(/revisar/);
    expect(within(list).getByText('SALÁRIO').closest('button')!.textContent).toMatch(/\+ R\$/);
  });

  it('busca e filtra pelo mês, categoria múltipla e "tudo"', async () => {
    const fetchMock = setup();
    await screen.findByText('FEIRA');
    expect(listUrls(fetchMock)[0]).toMatch(/from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}/);

    fireEvent.change(screen.getByLabelText('Buscar lançamentos'), { target: { value: 'netflix' } });
    await waitFor(() => expect(listUrls(fetchMock).some((u) => u.includes('q=netflix'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /^Categorias:/ }));
    const sheet = await screen.findByRole('dialog');
    const lazer = await within(sheet).findByRole('region', { name: 'Lazer' });
    fireEvent.click(within(lazer).getByRole('button', { name: 'Streaming' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Sem categoria' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('categoryIds=k2%2Cnone'))).toBe(true),
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pronto' }));
    expect(screen.getByRole('button', { name: 'Categorias: 2 selecionadas' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Mês:/ }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).not.toMatch(/from=/));
    expect(screen.getByRole('button', { name: 'Todo o período' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Despesas' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toMatch(/direction=debit/));
    fireEvent.click(screen.getByRole('radio', { name: 'Tudo' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).not.toMatch(/direction=/));
  });

  it('sair da aba e voltar mantém busca e filtros', async () => {
    let m = setup();
    await screen.findByText('FEIRA');
    fireEvent.change(screen.getByLabelText('Buscar lançamentos'), { target: { value: 'netflix' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Despesas' }));
    await waitFor(() =>
      expect(listUrls(m).at(-1)).toMatch(/q=netflix.*direction=debit|direction=debit.*q=netflix/),
    );
    cleanup();
    m = setup();
    await waitFor(() => expect(listUrls(m)[0]).toMatch(/direction=debit/));
    expect(listUrls(m)[0]).toMatch(/q=netflix/);
    expect((screen.getByLabelText('Buscar lançamentos') as HTMLInputElement).value).toBe('netflix');
  });

  it('filtros vindos de outra tela substituem os guardados', async () => {
    let m = setup();
    await screen.findByText('FEIRA');
    fireEvent.change(screen.getByLabelText('Buscar lançamentos'), { target: { value: 'netflix' } });
    await waitFor(() => expect(listUrls(m).at(-1)).toMatch(/q=netflix/));
    cleanup();
    const used = vi.fn();
    m = setup(undefined, { preset: { direction: 'credit', treatments: ['income'] }, onPresetUsed: used });
    await waitFor(() => expect(listUrls(m)[0]).toMatch(/treatments=income.*direction=credit/));
    expect(listUrls(m)[0]).not.toMatch(/q=/);
    expect(used).toHaveBeenCalled();
  });

  it('atalho das Metas: período do ciclo, "‹ Metas" volta e "Remover" sai do ciclo', async () => {
    const back = vi.fn();
    const range = { from: '2026-11-05', to: '2026-12-04', label: 'Ciclo de Dez/26' };
    const m = setup(undefined, { preset: { month: '2026-12', range, future: true }, onBackToGoals: back });
    await waitFor(() => expect(listUrls(m)[0]).toMatch(/from=2026-11-05&to=2026-12-04/));
    expect(screen.getByText('Ciclo de Dez/26')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Metas/ }));
    expect(back).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remover' }));
    await waitFor(() => expect(listUrls(m).at(-1)).toMatch(/from=2026-12-01/));
    expect(screen.queryByText('Ciclo de Dez/26')).toBeNull();
  });

  it('ordena pelo valor, do maior ou do menor', async () => {
    const m = setup();
    await screen.findByText('FEIRA');
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'amount_desc' } });
    await waitFor(() => expect(listUrls(m).at(-1)).toMatch(/sort=amount_desc/));
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'date' } });
    await waitFor(() => expect(listUrls(m).at(-1)).not.toMatch(/sort=/));
  });

  it('mês alinhado com o Início: abre no mês dele e leva a troca de mês junto', async () => {
    const onMonth = vi.fn();
    let m = setup(undefined, { homeMonth: '2026-03', onMonth });
    await screen.findByText('FEIRA');
    expect(listUrls(m)[0]).toMatch(/from=2026-03-01&to=2026-03-31/);
    fireEvent.click(screen.getByRole('button', { name: 'Mês anterior' }));
    await waitFor(() => expect(onMonth).toHaveBeenCalledWith('2026-02'));
    cleanup();
    // O Início mudou de mês enquanto a aba estava fechada: a aba segue.
    m = setup(undefined, { homeMonth: '2026-05', onMonth });
    await waitFor(() => expect(listUrls(m)[0]).toMatch(/from=2026-05-01/));
  });

  it('filtros extras aparecem como chips removíveis', async () => {
    const fetchMock = setup();
    await screen.findByText('FEIRA');
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Pedro' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Manuais' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pronto' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('personIds=p1') && u.includes('origin=manual'))).toBe(
        true,
      ),
    );
    expect(screen.getByRole('button', { name: 'Mais filtros (2 ativos)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remover filtro Manuais' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).not.toMatch(/origin=/));
  });

  it('abre o detalhe, edita o tratamento com a versão e mostra o histórico', async () => {
    const fetchMock = setup((url, init) =>
      url === '/api/transactions/t1' && init?.method === 'PATCH' ? { body: { ok: true } } : undefined,
    );
    fireEvent.click(await screen.findByText('NETFLIX'));
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findByText(/Importado de fatura-dez\.xlsx/);
    const hist = within(sheet).getByRole('list', { name: 'Histórico de alterações' });
    expect(hist.textContent).toMatch(/Você/);
    expect(hist.textContent).toMatch(/Tratamento: Terceiro → Pessoal/);
    expect(hist.textContent).toMatch(/Importação/);

    fireEvent.change(within(sheet).getByLabelText('Tratamento'), { target: { value: 'reimbursable' } });
    await waitFor(() =>
      expect(sentBody(fetchMock, '/api/transactions/t1/same-name', 'POST')).toEqual({
        field: 'treatment',
        value: 'reimbursable',
        scope: 'one',
        version: 3,
      }),
    );
    // Importado vem do banco: valor, data e descrição não são editáveis.
    expect(within(sheet).queryByLabelText('Descrição')).toBeNull();
  });

  it('lança manualmente e mostra a recusa do servidor', async () => {
    const fetchMock = setup((url, init) =>
      url === '/api/transactions' && init?.method === 'POST'
        ? { status: 400, body: { error: 'informe a descrição' } }
        : undefined,
    );
    await screen.findByText('FEIRA');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ManualSheet onClose={() => {}} />
      </QueryClientProvider>,
    );
    const sheet = await screen.findByRole('dialog');
    fireEvent.change(within(sheet).getByLabelText('Descrição'), { target: { value: 'Feira' } });
    fireEvent.change(within(sheet).getByLabelText('Valor (R$)'), { target: { value: '45,50' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Lançar' }));
    await waitFor(() =>
      expect(sentBody(fetchMock, '/api/transactions', 'POST')).toMatchObject({
        description: 'Feira',
        amountCents: 4_550,
        direction: 'debit',
        accountId: null,
        cardId: null,
      }),
    );
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/informe a descrição/);
  });

  it('seleciona várias e altera em lote', async () => {
    const fetchMock = setup((url) =>
      url === '/api/transactions/bulk' ? { body: { changed: 1, skipped: 1 } } : undefined,
    );
    await screen.findByText('FEIRA');
    fireEvent.click(screen.getByRole('button', { name: 'Selecionar' }));
    fireEvent.click(screen.getByText('NETFLIX'));
    fireEvent.click(screen.getByText('FEIRA'));
    fireEvent.click(screen.getByRole('button', { name: 'Alterar 2' }));
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findByRole('option', { name: 'Lazer' });
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    await within(sheet).findByRole('option', { name: 'Pedro' });
    fireEvent.change(within(sheet).getByLabelText('Pessoa'), { target: { value: 'p1' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Aplicar' }));
    expect((await within(sheet).findByRole('status')).textContent).toMatch(/1 alterado\. 1 sem mudança/);
    expect(sentBody(fetchMock, '/api/transactions/bulk', 'POST')).toEqual({
      ids: ['t1', 't2'],
      categoryId: 'k1',
      personId: 'p1',
    });
  });

  it('abre com a categoria do Início e a faixa remove o filtro', async () => {
    const onClear = vi.fn();
    const m = setup(undefined, { homeCategoryIds: [cats[0]!.id], onClearHomeCategories: onClear });
    await screen.findByText(/Categoria do Início:/);
    expect(new URLSearchParams(listUrls(m).at(-1)!.split('?')[1]).get('categoryIds')).toBe(cats[0]!.id);
    fireEvent.click(screen.getByRole('button', { name: 'Remover' }));
    expect(onClear).toHaveBeenCalled();
    await waitFor(() =>
      expect(new URLSearchParams(listUrls(m).at(-1)!.split('?')[1]).get('categoryIds')).toBeNull(),
    );
    expect(screen.queryByText(/Categoria do Início:/)).toBeNull();
  });
});
