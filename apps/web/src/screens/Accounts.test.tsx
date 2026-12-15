import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Accounts } from './Accounts';

const card = {
  id: 'c1',
  institutionId: 'i1',
  institutionName: 'Itaú',
  name: 'Itaú Visa Infinite',
  brand: 'Visa',
  last4Main: '1234',
  limitCents: 1_250_000,
  dueDay: 5,
  closingDaysBeforeDue: 7,
  holderPersonId: 'p1',
  paymentAccountId: null,
  status: 'active',
  plastics: [
    {
      id: 'x1',
      cardId: 'c1',
      last4: '1234',
      kind: 'physical',
      personId: 'p1',
      label: null,
      active: true,
      version: 1,
    },
    {
      id: 'x2',
      cardId: 'c1',
      last4: '5678',
      kind: 'additional',
      personId: 'p2',
      label: null,
      active: true,
      version: 1,
    },
  ],
  next: { closingDate: '2026-12-29', dueDate: '2027-01-05', bestPurchaseDay: '2026-12-29', daysToPay: 37 },
  version: 1,
};
const data: Record<string, unknown> = {
  '/api/cards': [card],
  '/api/accounts': [],
  '/api/people': [
    { id: 'p1', name: 'Pedro', role: 'holder', active: true, version: 1 },
    { id: 'p2', name: 'Ana', role: 'dependent', active: true, version: 1 },
  ],
  '/api/institutions': [],
  '/api/transfers': { suggested: [], confirmed: [], waiting: [], marked: [] },
};

const account = {
  id: 'a1',
  institutionId: 'i1',
  institutionName: 'Itaú',
  name: 'Conta corrente',
  kind: 'checking',
  branch: '0001',
  numberMasked: '•••99',
  ownerPersonId: 'p1',
  active: true,
  version: 1,
};
const tx = (id: string, description: string, cents: number, direction: 'debit' | 'credit') => ({
  id,
  description,
  counterparty: null,
  amountCents: cents,
  direction,
  date: '2026-03-10',
  postingDate: '2026-03-10',
  categoryName: null,
});

function setup(extra: Record<string, unknown> = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET')
      return new Response(JSON.stringify({ error: 'final inválido' }), { status: 400 });
    const key = Object.keys(extra).find((k) => url.startsWith(k));
    return new Response(JSON.stringify(key ? extra[key] : (data[url] ?? [])), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Accounts />
    </QueryClientProvider>,
  );
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('tela Contas', () => {
  it('mostra o ciclo do cartão e os finais com quem usa', async () => {
    setup();
    const row = await screen.findByRole('button', { name: /Itaú Visa Infinite/ });
    expect(row.textContent).toMatch(/fecha 29\/12/);
    expect(row.textContent).toMatch(/vence 05\/01/);
    fireEvent.click(row);
    expect(screen.getByText(/37 dias para pagar/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /5678 · Adicional · Ana/ })).toBeTruthy();
    expect(screen.getByText('R$ 12.500,00')).toBeTruthy();
    expect(screen.getByText(/Nenhuma conta/)).toBeTruthy();
  });

  it('formulário de cartão envia a regra do ciclo e mostra o erro do servidor', async () => {
    const fetchMock = setup();
    fireEvent.click(await screen.findByRole('button', { name: /Cartão/ }));
    const dialog = screen.getByRole('dialog', { name: 'Novo cartão' });
    expect(dialog).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Instituição'), { target: { value: 'Nubank' } });
    fireEvent.change(screen.getByLabelText('Nome do cartão'), { target: { value: 'Roxinho' } });
    fireEvent.change(screen.getByLabelText('Final principal'), { target: { value: '43a21' } });
    fireEvent.change(screen.getByLabelText('Dia do vencimento'), { target: { value: '10' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('final inválido'));
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(init!.body as string)).toMatchObject({
      institutionName: 'Nubank',
      name: 'Roxinho',
      last4Main: '4321',
      dueDay: 10,
      closingDaysBeforeDue: 7,
      limitCents: null,
    });
  });

  it('conta: saldo, últimos lançamentos, extrato completo e transferências', async () => {
    const fetchMock = setup({
      '/api/accounts': [account],
      '/api/dashboard': {
        balances: [
          { accountId: 'a1', name: 'Conta corrente', balanceCents: 100_000, asOfDate: '2026-03-31' },
        ],
      },
      '/api/transactions?accountIds=a1&limit=8': {
        items: [tx('t1', 'REMUNERACAO SALARIO', 500_000, 'credit'), tx('t2', 'PAG BOLETO', 80_000, 'debit')],
        nextCursor: 'x',
        summary: { count: 9, debitCents: 80_000, creditCents: 500_000 },
      },
      '/api/transactions?accountIds=a1&limit=100': {
        items: [tx('t1', 'REMUNERACAO SALARIO', 500_000, 'credit')],
        nextCursor: null,
        summary: { count: 9, debitCents: 80_000, creditCents: 500_000 },
      },
      '/api/transfers': { suggested: [{}], confirmed: [], waiting: [{}, {}], marked: [] },
    });
    const row = await screen.findByRole('button', { name: /Conta corrente/ });
    await waitFor(() => expect(row.textContent).toMatch(/1\.000,00/));
    expect(row.textContent).toMatch(/em 31\/03/);
    const dash = fetchMock.mock.calls.map((c) => c[0]).find((u) => u.startsWith('/api/dashboard'))!;
    expect(dash).toMatch(/accountIds=a1/);

    fireEvent.click(row);
    expect((await screen.findByText('REMUNERACAO SALARIO')).closest('button')!.textContent).toMatch(
      /\+ R\$\s5\.000,00/,
    );
    expect(screen.getByText('PAG BOLETO').closest('button')!.textContent).toMatch(/− R\$\s800,00/);
    fireEvent.click(screen.getByRole('button', { name: 'Ver extrato completo' }));
    const sheet = await screen.findByRole('dialog', { name: 'Extrato · Conta corrente' });
    await waitFor(() => expect(sheet.textContent).toMatch(/9 lançamentos/));

    expect(screen.getByRole('button', { name: /Transferências entre contas/ }).textContent).toMatch(
      /1 sugeridas · 2 sem par/,
    );
  });

  it('conta de investimento do Itaú: escolhe as aplicações da última leitura, sem repetir as de outra conta', async () => {
    const inv = {
      ...account,
      id: 'a2',
      name: 'Investimentos',
      kind: 'investment',
      bankProducts: ['CDB Alfa'],
    };
    const other = {
      ...account,
      id: 'a3',
      name: 'Previdência',
      kind: 'investment',
      bankProducts: ['PGBL Beta'],
    };
    const fetchMock = setup({
      '/api/accounts': [inv, other],
      '/api/dashboard': { balances: [] },
      '/api/transactions': {
        items: [],
        nextCursor: null,
        summary: { count: 0, debitCents: 0, creditCents: 0 },
      },
      '/api/automation/investments/latest': {
        id: 'bp1',
        institution: 'itau',
        asOfDate: '2026-12-12',
        totalCents: 600_000,
        readAt: '2026-12-12T11:00:00.000Z',
        positions: [
          { group: 'Renda Fixa', product: 'CDB Alfa', cents: 100_000, accountId: 'a2' },
          { group: 'Renda Fixa', product: 'LCI Gama', cents: 200_000, accountId: null },
          { group: 'Previdência', product: 'PGBL Beta', cents: 300_000, accountId: 'a3' },
        ],
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Investimentos/ }));
    const box = await screen.findByRole('checkbox', { name: /LCI Gama/ });
    expect((screen.getByRole('checkbox', { name: /CDB Alfa/ }) as HTMLInputElement).checked).toBe(true);
    const taken = screen.getByRole('checkbox', { name: /PGBL Beta/ }) as HTMLInputElement;
    expect(taken.disabled).toBe(true);
    expect(taken.closest('label')!.textContent).toMatch(/em Previdência/);
    fireEvent.click(box);
    expect(screen.getByText(/Soma marcada: R\$\s3\.000,00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar produtos' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PATCH')).toBe(true));
    const [url, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'PATCH')!;
    expect(url).toBe('/api/accounts/a2');
    expect(JSON.parse(init!.body as string)).toEqual({ bankProducts: ['CDB Alfa', 'LCI Gama'], version: 1 });
  });

  it('acertar saldo: zerar e desfazer o acerto', async () => {
    const fetchMock = setup({
      '/api/accounts': [account],
      '/api/transactions': {
        items: [],
        nextCursor: null,
        summary: { count: 0, debitCents: 0, creditCents: 0 },
      },
      '/api/dashboard': {
        balances: [
          {
            accountId: 'a1',
            name: 'Conta corrente',
            balanceCents: 12_345,
            asOfDate: '2026-03-31',
            source: 'adjustment',
            adjustment: { id: 'b1', date: '2026-03-20' },
          },
        ],
      },
    });
    const row = await screen.findByRole('button', { name: /Conta corrente/ });
    await waitFor(() => expect(row.textContent).toMatch(/acertado em 20\/03/));
    fireEvent.click(row);
    fireEvent.click(screen.getByRole('button', { name: 'Acertar saldo' }));
    const sheet = screen.getByRole('dialog', { name: 'Acertar saldo · Conta corrente' });
    expect(sheet.textContent).toMatch(/123,45/);
    expect(screen.getByRole('button', { name: 'Desfazer acerto de 20/03' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Data do acerto'), { target: { value: '25/03/2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zerar saldo' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([u, i]) => i?.method === 'POST' && u === '/api/accounts/a1/balance',
      );
      expect(JSON.parse(post![1]!.body as string)).toEqual({ date: '2026-03-25', balanceCents: 0 });
    });
  });
});
