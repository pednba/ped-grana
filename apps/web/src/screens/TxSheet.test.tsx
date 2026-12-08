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
  reviews: [],
  history: [],
} as unknown as TxDetail;
const cats: CategoryTree[] = [{ id: 'k1', name: 'Alimentação', version: 1, children: [] }];

const noField = { others: 0, manual: 0 };
function setup(info: Omit<SameNameInfo, 'byField'> & Partial<Pick<SameNameInfo, 'byField'>>) {
  const same: SameNameInfo = { byField: { person: noField, treatment: noField }, ...info };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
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
  const call = m.mock.calls.find(([u, i]) => u === url && i?.method === 'POST');
  return call ? (call[1]!.body ? JSON.parse(call[1]!.body as string) : null) : undefined;
};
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

  it('com outros, pergunta o escopo; "todas e as próximas" pode ser desfeito', async () => {
    const fetchMock = setup({ name: 'Padaria Real', matchBy: 'merchant', others: 2, manual: 1 });
    const sheet = await screen.findByRole('dialog', { name: 'Lançamento' });
    await within(sheet).findByRole('option', { name: 'Alimentação' });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1/same-name')).toBe(true),
    );
    fireEvent.change(within(sheet).getByLabelText('Categoria'), { target: { value: 'k1' } });
    const group = await within(sheet).findByRole('group', { name: 'Escopo da troca' });
    expect(group.textContent).toMatch(
      /Há 2 outros lançamentos de “Padaria Real” \(1 com categoria escolhida/,
    );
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
    fireEvent.click(within(status).getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(sent(fetchMock, '/api/category-changes/op1/undo')).toBeNull());
    await waitFor(() => expect(within(sheet).queryByRole('status')).toBeNull());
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
