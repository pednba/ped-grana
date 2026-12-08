import type { CategoryTree, RuleInfo, RulePreview } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RulesSheet } from './Rules';

const cats: CategoryTree[] = [{ id: 'k1', name: 'Transporte', version: 1, children: [] }];
const mine: RuleInfo = {
  id: 'r1',
  name: 'Uber é transporte',
  kind: 'categorization',
  priority: 20,
  enabled: true,
  isSystem: false,
  conditions: { field: 'merchant', op: 'contains', value: 'uber' },
  actions: [{ type: 'set_category', categoryId: 'k1' }],
  applyMode: 'retroactive',
  effectiveFrom: null,
  justification: null,
  applied: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
  version: 2,
};
const system: RuleInfo = { ...mine, id: 'system:card_payment', name: 'Pagamento de fatura', isSystem: true };
const preview: RulePreview = {
  changed: 2,
  totalCents: 5_500,
  sample: [
    {
      id: 't1',
      date: '2026-11-03',
      description: 'UBER TRIP',
      amountCents: 2_500,
      changes: ['Categoria: Transporte'],
    },
  ],
};

function setup() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/rules' && (init?.method ?? 'GET') === 'GET')
      return new Response(JSON.stringify([mine, system]));
    if (url === '/api/rules/preview') return new Response(JSON.stringify(preview));
    if (url === '/api/rules') return new Response(JSON.stringify({ id: 'r2', changed: 2 }), { status: 201 });
    if (url === '/api/rules/r1/applications')
      return new Response(
        JSON.stringify([
          {
            id: 'a1',
            transactionId: 't1',
            date: '2026-11-03',
            description: 'UBER TRIP',
            amountCents: 2_500,
            action: 'set_category',
            before: null,
            after: 'k1',
            appliedAt: '2026-12-01T12:00:00.000Z',
            revertedAt: null,
            revertedBy: null,
          },
        ]),
      );
    if (url === '/api/categories') return new Response(JSON.stringify(cats));
    if (init?.method && init.method !== 'GET') return new Response(JSON.stringify({ ok: true }));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RulesSheet onClose={() => {}} />
    </QueryClientProvider>,
  );
  return fetchMock;
}
const sent = (m: ReturnType<typeof setup>, url: string, method: string) => {
  const call = m.mock.calls.find(([u, i]) => u === url && i?.method === method);
  return call ? JSON.parse(call[1]!.body as string) : undefined;
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Regras', () => {
  it('lista as suas e as do sistema; desativar manda a versão', async () => {
    const fetchMock = setup();
    await screen.findByText('Uber é transporte');
    const list = screen.getByRole('list', { name: 'Suas regras' });
    await within(list).findByText(/Estabelecimento contém "uber" → Definir categoria: Transporte/);
    expect(screen.getByRole('list', { name: 'Regras do sistema' }).textContent).toMatch(
      /Pagamento de fatura/,
    );
    fireEvent.click(screen.getByLabelText('Ativa: Uber é transporte'));
    await waitFor(() =>
      expect(sent(fetchMock, '/api/rules/r1', 'PATCH')).toEqual({ enabled: false, version: 2 }),
    );
  });

  it('nova regra: só salva depois de pré-visualizar o formulário atual', async () => {
    const fetchMock = setup();
    fireEvent.click(await screen.findByRole('button', { name: /Nova regra/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Nova regra' });
    fireEvent.change(within(sheet).getByLabelText('Nome'), { target: { value: 'Uber' } });
    fireEvent.change(within(sheet).getByLabelText('Campo da condição 1'), { target: { value: 'merchant' } });
    fireEvent.change(within(sheet).getByLabelText('Valor da condição 1'), { target: { value: 'uber' } });
    await within(sheet).findByRole('option', { name: 'Transporte' });
    fireEvent.change(within(sheet).getByLabelText('Valor da ação 1'), { target: { value: 'k1' } });

    const saveBtn = within(sheet).getByRole('button', { name: 'Salvar regra' }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pré-visualizar' }));
    expect((await within(sheet).findByRole('status')).textContent).toMatch(
      /2 lançamentos mudam · soma R\$\s55,00/,
    );
    const rule = {
      name: 'Uber',
      priority: 100,
      enabled: true,
      conditions: { field: 'merchant', op: 'contains', value: 'uber' },
      actions: [{ type: 'set_category', categoryId: 'k1' }],
      applyMode: 'retroactive',
      justification: null,
    };
    expect(sent(fetchMock, '/api/rules/preview', 'POST')).toEqual({ rule });
    expect(saveBtn.disabled).toBe(false);

    // Mudou o formulário: a pré-visualização deixa de valer.
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Só os próximos' }));
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole('radio', { name: 'Já importados e próximos' }));
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(sent(fetchMock, '/api/rules', 'POST')).toEqual(rule));
  });

  it('edita uma regra existente, mostra as aplicações e reverte uma', async () => {
    const fetchMock = setup();
    fireEvent.click(await screen.findByText('Uber é transporte'));
    const sheet = await screen.findByRole('dialog', { name: 'Editar regra' });
    expect((within(sheet).getByLabelText('Valor da condição 1') as HTMLInputElement).value).toBe('uber');
    const apps = await within(sheet).findByRole('list', { name: 'Aplicações da regra' });
    fireEvent.click(within(apps).getByRole('button', { name: 'Reverter' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => u === '/api/rules/r1/applications/a1/revert' && i?.method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('regra do sistema abre só para leitura', async () => {
    setup();
    fireEvent.click(await screen.findByText('Pagamento de fatura'));
    const sheet = await screen.findByRole('dialog', { name: 'Regra do sistema' });
    expect(within(sheet).queryByRole('button', { name: 'Salvar regra' })).toBeNull();
  });
});
