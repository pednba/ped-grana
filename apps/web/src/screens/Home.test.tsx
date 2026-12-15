import type { Dashboard } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialHomeFilters, type HomeFilters } from '@/lib/home-filters';
import { FilterBar } from './FilterBar';
import { categoryPreset, Home, incomePreset } from './Home';

const dash: Dashboard = {
  from: '2026-03',
  to: '2026-03',
  spending: { totalCents: 93_990, cardCents: 13_990, dependentCents: 0, accountCents: 80_000 },
  previousSpendingCents: 14_490,
  incomeCents: 500_000,
  balances: [
    {
      accountId: 'a1',
      name: 'Conta corrente',
      institution: 'Itaú',
      investment: false,
      counted: true,
      balanceCents: 100_000,
      asOfDate: '2026-03-31',
      source: 'statement',
      adjustment: null,
    },
    {
      accountId: 'a2',
      name: 'Fundos de Investimentos',
      institution: 'Itaú',
      investment: true,
      counted: true,
      balanceCents: 23_500_919,
      asOfDate: '2026-03-31',
      source: 'adjustment',
      adjustment: null,
    },
    {
      accountId: 'a3',
      name: 'Previdência',
      institution: 'Itaú',
      investment: true,
      counted: false,
      balanceCents: 7_700_000,
      asOfDate: null,
      source: null,
      adjustment: null,
    },
  ],
  balanceTotalCents: 100_000,
  investmentTotalCents: 23_500_919,
  evolution: Array.from({ length: 12 }, (_, i) => ({
    month: `${i < 9 ? 2025 : 2026}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`,
    spendingCents: i === 11 ? 93_990 : i === 10 ? 14_490 : 0,
  })),
  byCategory: [
    { id: 'cat-moradia', name: 'Moradia', cents: 80_000 },
    { id: null, name: 'Sem categoria', cents: 13_990 },
  ],
  byOrigin: [
    { kind: 'account', id: 'a1', name: 'Conta corrente', cents: 80_000 },
    { kind: 'card', id: 'c1', name: 'Itaú Black', cents: 13_990 },
  ],
  cards: [
    {
      cardId: 'c1',
      name: 'Itaú Black',
      last4: '1234',
      lastClosed: {
        statementId: 's1',
        referenceMonth: '2026-03',
        dueDate: '2026-03-05',
        status: 'paid',
        paidCents: 15_728,
        chargesCents: 500,
        totalCents: 15_728,
        holderCents: 14_490,
        dependentCents: 1_238,
        othersCents: 0,
      },
      open: {
        statementId: 's2',
        referenceMonth: '2026-04',
        closingDate: '2026-03-29',
        dueDate: '2026-04-05',
        postedCents: 13_990,
        installmentsCents: 10_000,
        estimateRemainingCents: 1_738,
        forecast: { totalCents: 15_728, holderCents: 14_490, dependentCents: 1_238, othersCents: 0 },
      },
    },
  ],
  future: ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].map((month, i) => ({
    month,
    installmentsCents: i < 3 ? 10_000 : 0,
    otherCents: 4_490,
  })),
  futureInstallmentsAfterCents: 5_000,
  forecast: null,
  alerts: {
    charges: [{ cardId: 'c1', cardName: 'Itaú Black', referenceMonth: '2026-03', cents: 500 }],
    mismatches: 0,
  },
};

function Harness({
  onBills,
  onAccount,
  onTx,
}: {
  onBills: () => void;
  onAccount: (id: string) => void;
  onTx: (p: unknown) => void;
}) {
  const [f, setF] = useState<HomeFilters>(() => initialHomeFilters('2026-03'));
  return (
    <>
      <FilterBar filters={f} onChange={setF} />
      <Home
        filters={f}
        onFilters={setF}
        onOpenBills={onBills}
        onOpenAccount={onAccount}
        onOpenTransactions={onTx}
      />
    </>
  );
}

let goalsReply: unknown = [];
let dashReply: Dashboard = dash;

function setup() {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/goals') return new Response(JSON.stringify(goalsReply));
    if (url.startsWith('/api/dashboard')) return new Response(JSON.stringify(dashReply));
    if (url === '/api/accounts')
      return new Response(JSON.stringify([{ id: 'a1', name: 'Conta corrente', active: true }]));
    if (url === '/api/cards')
      return new Response(
        JSON.stringify([{ id: 'c1', name: 'Itaú Black', last4Main: '1234', status: 'active' }]),
      );
    if (url === '/api/categories')
      return new Response(
        JSON.stringify([
          { id: 'cat-moradia', name: 'Moradia', children: [{ id: 'sub-cond', name: 'Condomínio' }] },
        ]),
      );
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  const onBills = vi.fn();
  const onAccount = vi.fn();
  const onTx = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Harness onBills={onBills} onAccount={onAccount} onTx={onTx} />
    </QueryClientProvider>,
  );
  const lastDash = () =>
    new URLSearchParams(
      fetchMock.mock.calls
        .map((c) => c[0])
        .filter((u) => u.startsWith('/api/dashboard'))
        .at(-1)!
        .split('?')[1],
    );
  return { fetchMock, onBills, onAccount, onTx, lastDash };
}

afterEach(() => {
  goalsReply = [];
  dashReply = dash;
  cleanup();
  vi.unstubAllGlobals();
});

describe('Início', () => {
  it('mostra destaque, indicadores e despesas por categoria', async () => {
    const { lastDash, onAccount } = setup();
    expect(await screen.findByText('Despesas do mês · Titular')).toBeTruthy();
    expect(screen.getAllByText(/939,90/).length).toBeGreaterThan(0);
    expect(screen.getByText(/vs mês anterior/).textContent).toMatch(/549%/);
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(
      /Cartões R\$\s139,90, Direto da conta R\$\s800,00/,
    );
    expect(lastDash().get('from')).toBe('2026-03');
    expect(lastDash().get('to')).toBe('2026-03');
    expect(lastDash().get('person')).toBeNull();

    const saldo = screen.getByRole('button', { name: /Saldo em contas/ });
    // Por padrão só as contas correntes; investimentos aparecem ao expandir, à parte.
    expect(saldo.textContent).toMatch(/1\.000,00/);
    expect(screen.queryByText('Fundos de Investimentos')).toBeNull();
    fireEvent.click(saldo);
    expect(screen.getAllByText(/^em 31\/03/).length).toBe(2);
    expect(screen.getByText('Investimentos').nextSibling?.textContent).toMatch(/235\.009,19/);
    // Patrimônio total: tudo o que está na lista, inclusive as contas fora do Início.
    expect(screen.getByText('Patrimônio total').parentElement?.nextSibling?.textContent).toMatch(
      /313\.009,19/,
    );
    // Conta com "Exibir no Início" desmarcado: só na lista, à parte, sem somar.
    expect(screen.getByText('Fora do Início')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previdência: abrir conta' }).textContent).toMatch(
      /77\.000,00/,
    );
    expect(saldo.textContent).toMatch(/1\.000,00/);
    fireEvent.click(screen.getByRole('button', { name: 'Fundos de Investimentos: abrir conta' }));
    expect(onAccount).toHaveBeenCalledWith('a2');
  });

  it('mês futuro: só a previsão, com a origem de cada parte e as recorrentes', async () => {
    dashReply = {
      ...dash,
      from: '2099-01',
      to: '2099-01',
      evolution: [...dash.evolution, { month: '2099-01', spendingCents: 300_000, estimated: true }],
      forecast: {
        months: [
          {
            month: '2099-01',
            installmentsCents: 100_000,
            cardOtherCents: 50_000,
            recurringCents: 120_000,
            accountOtherCents: 30_000,
            totalCents: 300_000,
            incomeCents: 500_000,
          },
        ],
        recurring: [
          { id: 'r1', name: 'Aluguel', where: 'Conta corrente', dates: ['2099-01-10'], cents: 120_000 },
        ],
      },
    };
    setup();
    expect(await screen.findByText(/^Previsão · /)).toBeTruthy();
    expect(screen.getByText('Despesas previstas').nextSibling?.textContent).toMatch(/3\.000,00/);
    expect(screen.getByText('Parcelas já compradas (cartões)').nextSibling?.textContent).toMatch(/1\.000,00/);
    expect(screen.getByText('Sobra prevista').nextSibling?.textContent).toMatch(/2\.000,00/);
    expect(screen.getByText('Aluguel')).toBeTruthy();
    // Sem lançamentos reais: destaque, indicadores e categorias ficam de fora.
    expect(screen.queryByText(/^Despesas do mês/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Saldo em contas/ })).toBeNull();
    expect(screen.getByRole('button', { name: /previsto\. Ver este mês/ })).toBeTruthy();
  });

  it('Receitas: lista as entradas do mês, sem as contas fora do Início', () => {
    const f = initialHomeFilters('2026-03');
    expect(incomePreset(f, dash)).toEqual({
      month: '2026-03',
      direction: 'credit',
      treatments: ['income'],
      categoryIds: [],
      accountIds: ['a1', 'a2'],
      cardIds: ['c1'],
    });
    // Com filtro de origem, usa o filtro; período de vários meses vira "todo o período".
    expect(incomePreset({ ...f, span: 3, accountIds: ['a1'] }, dash)).toMatchObject({
      month: null,
      accountIds: ['a1'],
      cardIds: [],
    });
  });

  it('tocar numa categoria filtra; o chip remove o filtro', async () => {
    const { lastDash } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Filtrar por Moradia' }));
    await waitFor(() => expect(lastDash().get('categoryIds')).toBe('cat-moradia'));
    expect(screen.getByRole('button', { name: 'Categorias: Moradia' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remover filtro Moradia' }));
    await waitFor(() => expect(lastDash().get('categoryIds')).toBeNull());
  });

  it('card Despesas abre as Transações que compõem o total', async () => {
    const { onTx } = setup();
    fireEvent.click(await screen.findByRole('button', { name: /^Despesas .*: ver lançamentos$/ }));
    expect(onTx).toHaveBeenLastCalledWith({
      month: '2026-03',
      treatments: ['personal'],
      sort: 'amount_desc',
      categoryIds: [],
      accountIds: ['a1', 'a2'],
      cardIds: ['c1'],
    });
  });

  it('categoria filtrada: total e cada linha abrem as Transações com a categoria', async () => {
    const { lastDash, onTx } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Filtrar por Moradia' }));
    await waitFor(() => expect(lastDash().get('categoryIds')).toBe('cat-moradia'));
    fireEvent.click(await screen.findByRole('button', { name: /^Ver os lançamentos do total: .*939,90/ }));
    expect(onTx).toHaveBeenLastCalledWith({
      month: '2026-03',
      treatments: ['personal'],
      sort: 'amount_desc',
      categoryIds: ['cat-moradia'],
      // Como no Início: sem as contas fora dele.
      accountIds: ['a1', 'a2'],
      cardIds: ['c1'],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ver os lançamentos de Sem categoria' }));
    expect(onTx).toHaveBeenLastCalledWith(expect.objectContaining({ categoryIds: ['none'] }));
    expect(categoryPreset({ ...initialHomeFilters('2026-03'), span: 3 }, dash, ['x']).month).toBeNull();
    expect(
      categoryPreset({ ...initialHomeFilters('2026-03'), person: 'all' }, dash, ['x']).treatments,
    ).toEqual(['personal', 'dependent']);
  });

  it('tocar numa barra da evolução filtra aquele mês', async () => {
    const { lastDash } = setup();
    fireEvent.click(await screen.findByRole('button', { name: /^Fev\/26: .*Ver este mês/ }));
    await waitFor(() => {
      expect(lastDash().get('from')).toBe('2026-02');
      expect(lastDash().get('to')).toBe('2026-02');
      // O gráfico continua nos mesmos 12 meses.
      expect(lastDash().get('evolutionTo')).toBe('2026-03');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Meses anteriores' }));
    fireEvent.click(screen.getByRole('button', { name: 'Meses anteriores' }));
    await waitFor(() => expect(lastDash().get('evolutionTo')).toBe('2026-01'));
    expect(lastDash().get('from')).toBe('2026-02');
    // Filtro global além da janela: o gráfico acompanha.
    fireEvent.click(screen.getByRole('button', { name: 'Próximo período' }));
    await waitFor(() => expect(lastDash().get('to')).toBe('2026-03'));
    expect(lastDash().get('evolutionTo')).toBeNull();
  });

  it('folha de filtros: pessoa, visão, período, contas e subcategoria', async () => {
    const { lastDash } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Mais filtros' }));
    const sheet = screen.getByRole('dialog', { name: 'Filtros' });
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Todos' }));
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Por fatura' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Conta corrente' }));
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Moradia' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Condomínio' }));
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Personalizado' }));
    fireEvent.change(within(sheet).getByLabelText('De'), { target: { value: '01/2026' } });
    await waitFor(() => {
      const q = lastDash();
      expect(q.get('person')).toBe('all');
      expect(q.get('view')).toBe('statement');
      expect(q.get('accountIds')).toBe('a1');
      expect(q.get('cardIds')).toBeNull();
      expect(q.get('categoryIds')).toBe('sub-cond');
      expect(q.get('from')).toBe('2026-01');
      expect(q.get('to')).toBe('2026-03');
    });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Ver resultado' }));
    expect(screen.getByRole('button', { name: 'Mais filtros (3 ativos)' })).toBeTruthy();
    expect(screen.getAllByText('Jan/26–Mar/26')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Limpar' }));
    await waitFor(() => expect([...lastDash().keys()]).toEqual(['from', 'to']));
  });

  it('futuras faturas: linha do cartão abre a composição da previsão', async () => {
    const { onBills } = setup();
    const row = await screen.findByRole('button', { name: /Itaú Black •1234/ });
    expect(row.textContent).toMatch(/vence 05\/04/);
    // Filtro padrão (titular): a linha mostra a parte do titular na previsão.
    expect(row.textContent).toMatch(/144,90/);
    expect(screen.getByText('previsão · Titular')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.getByText('Parcelas incluídas').nextSibling?.textContent).toMatch(/100,00/);
    expect(screen.getByText('Estimativa até o fechamento').nextSibling?.textContent).toMatch(/17,38/);
    expect(screen.getByText(/Última fatura · Mar\/26/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Ver faturas' }).at(-1)!);
    expect(onBills).toHaveBeenCalled();
  });

  it('futuras faturas: total previsto, dívida em parcelas e só as parcelas', async () => {
    setup();
    const bars = await screen.findByRole('list', { name: 'Previsão das próximas faturas' });
    const abr = () => within(bars).getAllByRole('listitem')[0]!.getAttribute('aria-label');
    expect(abr()).toMatch(/^Abr\/26: R\$\s144,90/);
    expect(screen.getByText('Total previsto nestes 6 meses').nextSibling?.textContent).toMatch(/569,40/);
    expect(screen.getByText('Dívida em parcelas já compradas').nextSibling?.textContent).toMatch(/350,00/);
    expect(screen.getByText(/Inclui R\$\s50,00 de parcelas depois de Set\/26/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Só parcelas' }));
    expect(abr()).toMatch(/^Abr\/26: R\$\s100,00/);
    expect(screen.queryByText('Total previsto nestes 6 meses')).toBeNull();
    expect(screen.queryByText('Demais gastos (estimativa)')).toBeNull();
  });

  it('futuras faturas seguem o filtro de pessoa', async () => {
    const { lastDash } = setup();
    const cardRow = () =>
      screen
        .getAllByRole('button', { name: /Itaú Black •1234/ })
        .find((b) => b.hasAttribute('aria-expanded'))!;
    await screen.findByRole('button', { name: /Itaú Black •1234/ });
    fireEvent.click(screen.getByRole('button', { name: 'Mais filtros' }));
    const sheet = screen.getByRole('dialog', { name: 'Filtros' });
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Dependente' }));
    await waitFor(() => expect(lastDash().get('person')).toBe('dependent'));
    await waitFor(() => expect(cardRow().textContent).toMatch(/12,38/));
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Todos' }));
    await waitFor(() => expect(cardRow().textContent).toMatch(/157,28/));
  });

  it('mostra o indicador das metas do ciclo no destaque, na receita e na categoria', async () => {
    const goal = (o: Record<string, unknown>) => ({
      categoryIds: [],
      amountCents: 0,
      adjusted: false,
      originalCents: null,
      history: [],
      version: 1,
      ...o,
    });
    goalsReply = {
      cycle: { month: '2026-03', from: '2026-03-01', to: '2026-03-31', days: 31, elapsed: 10 },
      goals: [
        goal({
          id: 'g1',
          kind: 'spending_total',
          name: 'Despesa total',
          targetCents: 100_000,
          actualCents: 93_990,
          projectedCents: 290_000,
          state: 'critical',
        }),
        goal({
          id: 'g2',
          kind: 'income',
          name: 'Receita',
          targetCents: 1_000_000,
          actualCents: 500_000,
          projectedCents: 1_500_000,
          state: 'ok',
        }),
        goal({
          id: 'g3',
          kind: 'category',
          name: 'Moradia',
          categoryIds: ['cat-moradia'],
          targetCents: 160_000,
          actualCents: 80_000,
          projectedCents: 120_000,
          state: 'ok',
        }),
      ],
    };
    setup();
    const total = await screen.findByRole('link', {
      name: /Meta Despesa total: 94% de R\$\s1\.000,00 \(Crítico\)/,
    });
    expect(total.textContent).toMatch(/▲ 94%/);
    expect(screen.getByLabelText(/Meta Receita: 50%/).textContent).toMatch(/▲ 50%/);
    expect(screen.getByLabelText(/Meta Moradia: 50%/).textContent).toMatch(/▼ 50%/);
  });
});
