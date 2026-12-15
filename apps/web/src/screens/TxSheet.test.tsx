import type { CategoryTree, SameNameInfo, TxDetail } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TxSheet } from './TxSheet';

const detail = {
  id: 't1',
  kind: 'purchase',
  direction: 'debit',
  amountCents: 2_000,
  date: '2026-11-07',
  purchaseDate: '2026-11-07',
  postingDate: null,
  description: 'PADARIA REAL',
  counterparty: null,
  merchantName: 'Padaria Real',
  categoryId: null,
  categoryName: null,
  categoryStatus: 'none',
  categorySource: null,
  treatment: 'personal',
  treatmentSource: 'default',
  treatmentLocked: false,
  personId: null,
  personName: null,
  cardId: null,
  cardName: null,
  plasticLast4: null,
  accountId: null,
  accountName: null,
  statementId: null,
  installment: null,
  origin: 'import',
  reviewStatus: 'reviewed',
  reconciliationStatus: 'none',
  tags: [],
  notes: null,
  deleted: false,
  version: 5,
  source: { kind: 'manual' },
  related: null,
  split: null,
  reviews: [],
  history: [],
} as unknown as TxDetail;
const cats: CategoryTree[] = [{ id: 'k1', name: 'Alimentação', version: 1, children: [] }];

const noField = { others: 0, manual: 0 };
function setup(
  info: Omit<SameNameInfo, 'byField'> & Partial<Pick<SameNameInfo, 'byField'>>,
  extra?: (url: string, init?: RequestInit) => Response | undefined,
) {
  const same: SameNameInfo = { byField: { person: noField, treatment: noField }, ...info };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const own = extra?.(url, init);
    if (own) return own;
    if (url === '/api/transactions/t1') return new Response(JSON.stringify(detail));
    if (url === '/api/transactions/t1/same-name' && init?.method === 'POST')
      return new Response(JSON.stringify({ changed: 4, opId: 'op1', ruleId: null }));
    if (url === '/api/transactions/t1/same-name') return new Response(JSON.stringify(same));
    if (url === '/api/people')
      return new Response(
        JSON.stringify([{ id: 'p2', name: 'Rosângela', role: 'third_party', active: true }]),
      );
    if (url === '/api/categories') return new Response(JSON.stringify(cats));
    if (url === '/api/transactions/t1/category') {
      const scope = JSON.parse(init!.body as string).scope;
      return new Response(
        JSON.stringify(
          scope === 'one'
            ? { changed: 1, opId: null, ruleId: null }
            : { changed: 3, opId: 'op1', ruleId: 'rx' },
        ),
      );
    }
    if (url === '/api/category-changes/op1/undo')
      return new Response(JSON.stringify({ restored: 3, skipped: 0 }));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TxSheet id="t1" onClose={() => {}} />
    </QueryClientProvider>,
  );
  return fetchMock;
}
const sent = (m: ReturnType<typeof setup>, url: string) => {
  const call = m.mock.calls.findLast(([u, i]) => u === url && i?.method === 'POST');
  return call ? (call[1]!.body ? JSON.parse(call[1]!.body as string) : null) : undefined;
};
const scopes = (m: ReturnType<typeof setup>, url: string) =>
  m.mock.calls
    .filter(([u, i]) => u === url && i?.method === 'POST')
    .map(([, i]) => JSON.parse(i!.body as string).scope as string);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('categoria com escopo (TxSheet)', () => {
  it('sem outros do mesmo nome, troca direto só esta', async () => {
    const fetchMock = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 0, manual: 0 });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    await waitFor(() =>
      expect(sent(fetchMock, '/api/transactions/t1/category')).toEqual({
        version: 5,
        categoryId: 'k1',
        scope: 'one',
      }),
    );
    expect(within(sheet).queryByRole('group', { name: 'Escopo da troca' })).toBeNull();
  });

  it('primeiro do nome: depois da troca, oferece levar aos próximos (cria regra)', async () => {
    const fetchMock = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 0, manual: 0 });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Nos próximos' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls
          .filter(([u, i]) => u === '/api/transactions/t1/category' && i?.method === 'POST')
          .map(([, i]) => JSON.parse(i!.body as string).scope),
      ).toEqual(['one', 'all_future']),
    );
    expect(await within(sheet).findByText(/regra criada/)).toBeTruthy();
  });

  it('com outros, grava neste na hora e oferece levar aos outros; "todas e as próximas" pode ser desfeito', async () => {
    const fetchMock = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 2, manual: 1 });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    const group = await within(sheet).findByRole('group', { name: 'Escopo da troca' });
    // A escolha já gravou neste (sem esperar o "Aplicar"): nada se perde se a pessoa sair daqui.
    expect(scopes(fetchMock, '/api/transactions/t1/category')).toEqual(['one']);
    expect(group.textContent).toMatch(
      /Salvo neste lançamento\. Há 2 outros lançamentos de “Padaria Real” \(1 com categoria escolhida/,
    );
    expect(within(group).queryByRole('radio', { name: 'Só esta' })).toBeNull();
    expect(within(group).getByRole('radio', { name: 'Todas já importadas (3)' })).toBeTruthy();
    fireEvent.click(within(group).getByRole('radio', { name: 'Todas e as próximas' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Aplicar' }));

    const status = await within(sheet).findByRole('status');
    expect(status.textContent).toMatch(/3 lançamentos alterados · regra criada/);
    expect(sent(fetchMock, '/api/transactions/t1/category')).toEqual({
      version: 5,
      categoryId: 'k1',
      scope: 'all_future',
    });
    expect(scopes(fetchMock, '/api/transactions/t1/category')).toEqual(['one', 'all_future']);
    fireEvent.click(within(status).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(sent(fetchMock, '/api/category-changes/op1/undo')).toBeNull());
    await waitFor(() => expect(within(sheet).queryByRole('status')).toBeNull());
  });

  it('com outros, "Só este" fecha a oferta e a troca neste continua gravada', async () => {
    const fetchMock = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 2, manual: 0 });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    const group = await within(sheet).findByRole('group', { name: 'Escopo da troca' });
    fireEvent.click(within(group).getByRole('button', { name: 'Só este' }));
    await waitFor(() => expect(within(sheet).queryByRole('group', { name: 'Escopo da troca' })).toBeNull());
    expect(scopes(fetchMock, '/api/transactions/t1/category')).toEqual(['one']);
  });

  it('criar a regra sugerida mostra a confirmação no lugar da sugestão', async () => {
    let created = false;
    const fetchMock = setup(
      { name: 'Padaria Real', matchBy: 'merchant', others: 2, manual: 0 },
      (url, init) => {
        if (url === '/api/rules' && init?.method === 'POST') {
          created = true;
          return new Response(JSON.stringify({ id: 'r1' }));
        }
        if (url.startsWith('/api/rule-suggestions'))
          return new Response(
            JSON.stringify(
              created
                ? []
                : [
                    {
                      key: 'cat:m1:k1',
                      merchantId: 'm1',
                      merchantName: 'Padaria Real',
                      categoryId: 'k1',
                      categoryName: 'Alimentação',
                      corrections: 2,
                      matched: 3,
                      changed: 1,
                      totalCents: 1500,
                      rule: { name: 'Padaria Real' },
                    },
                  ],
            ),
          );
      },
    );
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    const group = await within(sheet).findByRole('group', { name: 'Escopo da troca' });
    fireEvent.click(within(group).getByRole('button', { name: 'Só este' }));
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Criar regra' }));
    const status = await within(sheet).findByText('Regra criada para Padaria Real.');
    expect(status.closest('[role="status"]')).toBeTruthy();
    expect(sent(fetchMock, '/api/rules')).toEqual({ name: 'Padaria Real' });
  });

  it('"Criar regra" abre o editor já preenchido com o estabelecimento', async () => {
    setup({ name: 'Padaria Real', matchBy: 'merchant', others: 0, manual: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Criar regra a partir deste lançamento' }));
    const editor = await screen.findByRole('dialog', { name: 'Nova regra' });
    expect((within(editor).getByLabelText('Nome') as HTMLInputElement).value).toBe('Regra de "Padaria Real"');
    expect((within(editor).getByLabelText('Campo da condição 1') as HTMLSelectElement).value).toBe(
      'merchant',
    );
    expect((within(editor).getByLabelText('Valor da condição 1') as HTMLInputElement).value).toBe(
      'Padaria Real',
    );
  });

  it('pessoa: com outros do mesmo nome, "todas já importadas" e desfazer', async () => {
    const fetchMock = setup({
      name: 'Padaria Real',
      matchBy: 'merchant',
      others: 0,
      manual: 0,
      byField: { person: { others: 3, manual: 0 }, treatment: noField },
    });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Rosângela' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Pessoa'), { target: { value: 'p2' } });
    const group = await within(sheet).findByRole('group', { name: 'Escopo da troca de pessoa' });
    expect(sent(fetchMock, '/api/transactions/t1/same-name')).toEqual({
      version: 5,
      field: 'person',
      value: 'p2',
      scope: 'one',
    });
    fireEvent.click(within(group).getByRole('radio', { name: 'Todas já importadas (4)' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Aplicar' }));
    const status = await within(sheet).findByRole('status');
    expect(status.textContent).toMatch(/4 lançamentos alterados/);
    expect(sent(fetchMock, '/api/transactions/t1/same-name')).toEqual({
      version: 5,
      field: 'person',
      value: 'p2',
      scope: 'all',
    });
    fireEvent.click(within(status).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(sent(fetchMock, '/api/category-changes/op1/undo')).toBeNull());
  });
});

describe('revisão (TxSheet)', () => {
  function stateful() {
    let server = { ...detail, reviewStatus: 'pending', version: 5 } as TxDetail;
    const onClose = vi.fn();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(init.body as string) : {};
      if (url === '/api/transactions/t1' && init?.method === 'PATCH') {
        server = {
          ...server,
          reviewStatus: body.reviewed ? 'reviewed' : 'pending',
          version: server.version + 1,
        };
        return new Response('{}');
      }
      if (url === '/api/transactions/t1') return new Response(JSON.stringify(server));
      if (url === '/api/transactions/t1/category') {
        server = { ...server, categoryId: body.categoryId, version: server.version + 1 };
        return new Response(JSON.stringify({ changed: 1, opId: null, ruleId: null }));
      }
      if (url === '/api/transactions/t1/same-name')
        return new Response(
          JSON.stringify({
            name: 'Padaria Real',
            matchBy: 'merchant',
            others: 0,
            manual: 0,
            byField: { person: noField, treatment: noField },
          }),
        );
      if (url === '/api/categories') return new Response(JSON.stringify(cats));
      return new Response(JSON.stringify([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TxSheet id="t1" onClose={onClose} />
      </QueryClientProvider>,
    );
    const reviewed = () =>
      fetchMock.mock.calls
        .filter(([u, i]) => u === '/api/transactions/t1' && i?.method === 'PATCH')
        .map(([, i]) => JSON.parse(i!.body as string).reviewed);
    return { onClose, reviewed };
  }

  it('"Marcar como revisado" grava e fecha a folha', async () => {
    const { onClose, reviewed } = stateful();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar como revisado' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(reviewed()).toEqual([true]);
  });

  it('mudar um campo marca como revisado sem fechar; voltar ao que era devolve à revisão', async () => {
    const { onClose, reviewed } = stateful();
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    await waitFor(() => expect(reviewed()).toEqual([true]));
    await waitFor(() =>
      expect(within(sheet).queryByRole('button', { name: 'Marcar como revisado' })).toBeNull(),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: '' } });
    await waitFor(() => expect(reviewed()).toEqual([true, false]));
    expect(await within(sheet).findByRole('button', { name: 'Marcar como revisado' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('sugestão da IA (TxSheet)', () => {
  it('mostra a categoria sugerida e aceitar manda a decisão', async () => {
    const withAi = {
      ...detail,
      reviews: [
        {
          id: 'rv1',
          reason: 'ai_category_suggestion',
          status: 'open',
          version: 2,
          detail: {
            categoryId: 'k1',
            categoryName: 'Alimentação',
            confidence: 0.72,
            suggestionIds: ['s1'],
            count: 3,
          },
        },
      ],
    };
    const m = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 0, manual: 0 }, (url, init) => {
      if (url === '/api/transactions/t1' && init?.method === 'GET')
        return new Response(JSON.stringify(withAi));
      if (url === '/api/reviews/rv1/ai-category') return new Response('{}');
      return undefined;
    });
    const box = await screen.findByRole('group', { name: 'Sugestão da IA' });
    expect(box.textContent).toContain('Alimentação');
    expect(box.textContent).toContain('72% de confiança');
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: 'Aceitar' }));
    await waitFor(() =>
      expect(sent(m, '/api/reviews/rv1/ai-category')).toEqual({ version: 2, accept: true }),
    );
  });
});

describe('desmembramento (TxSheet)', () => {
  const parent = {
    ...detail,
    amountCents: 1_250,
    split: {
      parent: null,
      parts: [{ id: 't2', description: 'Padaria — parte da Bia', amountCents: 750 }],
      totalCents: 2_000,
    },
  };
  const part = {
    ...detail,
    id: 't2',
    version: 2,
    amountCents: 750,
    description: 'Padaria — parte da Bia',
    origin: 'manual',
    splitParentId: 't1',
    split: {
      parent: { id: 't1', description: 'PADARIA REAL', totalCents: 2_000, deleted: false },
      parts: [],
      totalCents: 2_000,
    },
  };
  function mount() {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/transactions/t1' && init?.method === 'GET')
        return new Response(JSON.stringify(parent));
      if (url === '/api/transactions/t2' && init?.method === 'GET') return new Response(JSON.stringify(part));
      if (url === '/api/transactions/t1/splits')
        return new Response(JSON.stringify({ id: 't3' }), { status: 201 });
      if (url.endsWith('/same-name'))
        return new Response(
          JSON.stringify({ byField: { person: noField, treatment: noField }, others: 0, manual: 0 }),
        );
      if (url === '/api/categories') return new Response(JSON.stringify(cats));
      return new Response(JSON.stringify([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TxSheet id="t1" onClose={() => {}} />
      </QueryClientProvider>,
    );
    return fetchMock;
  }

  it('o original lista as partes e o que fica nele; "Desmembrar mais" respeita o restante', async () => {
    const m = mount();
    const box = await screen.findByRole('region', { name: 'Desmembramento' });
    expect(within(box).getByText('Padaria — parte da Bia')).toBeTruthy();
    expect(within(box).getByText('Fica neste lançamento')).toBeTruthy();
    expect(within(box).getByText(/Total do lançamento: R\$\s20,00/)).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Desmembrar mais' }));
    fireEvent.change(within(box).getByLabelText('Valor da parte (R$)'), { target: { value: '12,51' } });
    expect(within(box).getByText('As partes não podem passar do total.')).toBeTruthy();
    expect((within(box).getByRole('button', { name: 'Criar parte' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.change(within(box).getByLabelText('Valor da parte (R$)'), { target: { value: '5' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Criar parte' }));
    await waitFor(() =>
      expect(sent(m, '/api/transactions/t1/splits')).toEqual({
        version: 5,
        amountCents: 500,
        description: 'PADARIA REAL',
      }),
    );
  });

  it('a parte mostra de onde veio, de leve, e leva de volta ao original', async () => {
    mount();
    const box = await screen.findByRole('region', { name: 'Desmembramento' });
    fireEvent.click(within(box).getByRole('button', { name: /Padaria — parte da Bia/ }));
    const link = await screen.findByRole('button', { name: /Parte de “PADARIA REAL” \(R\$\s20,00\)/ });
    expect(screen.queryByRole('region', { name: 'Desmembramento' })).toBeNull();
    expect(screen.getByText('Desmembrado de outro lançamento')).toBeTruthy();
    fireEvent.click(link);
    expect(await screen.findByRole('region', { name: 'Desmembramento' })).toBeTruthy();
  });
});
