import type { ImportBatchInfo, ImportSummary, StatementInfo } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bills } from './Bills';

const statement: StatementInfo = {
  id: 's1',
  cardId: 'c1',
  cardName: 'Itaú Visa',
  referenceMonth: '2026-11',
  status: 'paid',
  closingDate: '2026-10-29',
  dueDate: '2026-11-05',
  bankTotalCents: 123_456,
  computedTotalCents: 123_456,
  paidCents: 123_456,
  integrity: 'ok',
  transactions: 42,
  version: 1,
};
const batches: ImportBatchInfo[] = [
  {
    id: 'b2',
    source: 'file',
    parser: 'itau-card-xlsx@1',
    fileName: 'fatura-nov.xlsx',
    status: 'committed',
    createdAt: '2026-11-06T12:00:00.000Z',
    version: 1,
    target: 'Itaú Visa · nov/26',
    counts: { lines: 42, new: 42, known: 0, changed: 0, moved: 0, missing: 0 },
    undoable: true,
  },
  {
    id: 'b1',
    source: 'file',
    parser: 'ofx@1',
    fileName: 'extrato.ofx',
    status: 'rolled_back',
    createdAt: '2026-11-01T12:00:00.000Z',
    version: 2,
    target: 'Conta corrente',
    counts: null,
    undoable: false,
  },
];

function summary(over: Partial<ImportSummary> = {}): ImportSummary {
  return {
    batchId: 'b3',
    committed: false,
    format: 'itau-card-xlsx',
    fileName: 'fatura-dez.xlsx',
    duplicateOf: null,
    card: {
      id: 'c1',
      name: 'Itaú Visa',
      last4: '1234',
      referenceMonth: '2026-12',
      status: 'closed',
      closingDate: '2026-11-29',
      dueDate: '2026-12-05',
      staleSnapshot: false,
    },
    account: null,
    totals: { bankCents: 5_000, computedCents: 5_000, integrity: 'ok' },
    balance: null,
    counts: { lines: 2, new: 2, known: 0, changed: 0, moved: 0, missing: 0 },
    reviews: [{ reason: 'unmatched_refund', count: 1 }],
    newPlastics: [],
    feesCents: 0,
    lines: [
      {
        row: 5,
        date: '2026-11-10',
        description: 'MERCADO X',
        amountCents: 6_000,
        kind: 'purchase',
        treatment: 'personal',
        installment: null,
        person: 'Pedro',
        plasticLast4: '1234',
        status: 'new',
        link: null,
        review: null,
      },
      {
        row: 6,
        date: '2026-11-12',
        description: 'ESTORNO Y',
        amountCents: -1_000,
        kind: 'refund',
        treatment: 'personal',
        installment: null,
        person: null,
        plasticLast4: null,
        status: 'new',
        link: null,
        review: 'unmatched_refund',
      },
    ],
    ...over,
  };
}

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown } | undefined;

function setup(handler: Handler = () => undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const r = handler(url, init);
    if (r) return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    if (url === '/api/statements') return new Response(JSON.stringify([statement]));
    if (url === '/api/imports') return new Response(JSON.stringify(batches));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Bills />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const file = () => new File(['conteúdo'], 'fatura-dez.xlsx');
const pickFile = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /Importar fatura ou extrato/ }));
  fireEvent.change(screen.getByLabelText('Arquivo da fatura ou do extrato'), { target: { files: [file()] } });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('aba Faturas', () => {
  it('lista a fatura com a conferência do total e os detalhes ao expandir', async () => {
    setup();
    const row = await screen.findByRole('button', { name: /nov\/26/i });
    expect(row.textContent).toMatch(/✓ Paga/);
    expect(row.textContent).toMatch(/venceu 05\/11/);
    expect(row.textContent).not.toMatch(/confere/);
    fireEvent.click(row);
    expect(screen.getByText('Conferência').nextSibling?.textContent).toBe('confere');
    expect(screen.getByText('Lançamentos').nextSibling?.textContent).toBe('42');
  });

  it('mostra os 3 meses mais recentes e "Ver mais" acrescenta os anteriores', async () => {
    const months = ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07'];
    setup((url) =>
      url === '/api/statements'
        ? { body: months.map((m, i) => ({ ...statement, id: `s${i}`, referenceMonth: m })) }
        : undefined,
    );
    expect(await screen.findByRole('region', { name: /set\/26/i })).toBeTruthy();
    expect(screen.queryByRole('region', { name: /ago\/26/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ver mais (2 meses)' }));
    expect(screen.getByRole('region', { name: /jul\/26/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Ver mais/ })).toBeNull();
  });

  it('a fatura aberta lista os lançamentos dela e cada um abre a edição', async () => {
    const fetchMock = setup((url) =>
      url === '/api/transactions?statementId=s1&limit=200'
        ? {
            body: {
              items: [
                {
                  id: 't1',
                  description: 'PADARIA',
                  counterparty: null,
                  amountCents: 1_500,
                  direction: 'debit',
                  date: '2026-11-02',
                  postingDate: null,
                  categoryName: 'Mercado',
                },
              ],
              nextCursor: null,
              summary: { count: 1, debitCents: 1_500, creditCents: 0 },
            },
          }
        : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: /nov\/26/i }));
    fireEvent.click(await screen.findByRole('button', { name: /PADARIA/ }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/transactions/t1')).toBe(true));
  });

  it('desfaz a importação mais recente com dois toques, enviando a versão', async () => {
    const fetchMock = setup((url, init) =>
      init?.method === 'POST' && url === '/api/imports/b2/undo' ? { body: { ok: true } } : undefined,
    );
    expect(await screen.findByText('desfeita')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer mesmo?' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/imports/b2/undo',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: 1 }) }),
      ),
    );
  });

  it('pré-visualiza o arquivo, mostra o que vai entrar e confirma', async () => {
    const fetchMock = setup((url) => {
      if (url === '/api/imports/preview') return { body: summary() };
      if (url === '/api/imports') return undefined;
      return undefined;
    });
    await pickFile();
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findByText('MERCADO X');
    expect(sheet.textContent).toMatch(/confere/);
    expect(sheet.textContent).toMatch(/estorno sem compra correspondente/);
    expect(within(sheet).getByText(/\+ R\$\s10,00/)).toBeTruthy();

    const [, init] = fetchMock.mock.calls.find(([u]) => u === '/api/imports/preview')!;
    const headers = init!.headers as Record<string, string>;
    expect(headers['x-file-name']).toBe('fatura-dez.xlsx');
    expect(headers['x-ped-request']).toBe('1');

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/imports' && init?.method === 'POST'
        ? new Response(JSON.stringify(summary({ committed: true })))
        : new Response(JSON.stringify([])),
    );
    fireEvent.click(within(sheet).getByRole('button', { name: /Confirmar importação \(2 novas\)/ }));
    expect(await screen.findByText('Importação concluída')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText(/gravadas/)).toBeTruthy();
  });

  it('não deixa confirmar um arquivo já importado', async () => {
    setup((url) =>
      url === '/api/imports/preview'
        ? { body: summary({ duplicateOf: { batchId: 'b2', createdAt: '2026-11-06T12:00:00.000Z' } }) }
        : undefined,
    );
    await pickFile();
    const btn = await screen.findByRole('button', { name: 'Arquivo já importado' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/já foi importado/);
  });

  it('extrato OFX de conta não associada: pede a conta e pré-visualiza de novo com ela', async () => {
    const ofx = (accountId: string | null) =>
      summary({
        format: 'ofx',
        card: null,
        totals: null,
        reviews: [],
        account: {
          id: accountId,
          name: accountId ? 'Conta corrente' : null,
          needsChoice: !accountId,
          candidates: accountId ? [] : [{ id: 'a1', name: 'Conta corrente', linked: false }],
          startDate: '2026-11-01',
          endDate: '2026-11-30',
        },
      });
    const fetchMock = setup((url) => {
      if (url === '/api/imports/preview') return { body: ofx(null) };
      if (url === '/api/imports/preview?accountId=a1') return { body: ofx('a1') };
      return undefined;
    });
    await pickFile();
    const confirm = await screen.findByRole('button', { name: /Confirmar importação/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('De qual conta é este extrato?'), { target: { value: 'a1' } });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => u === '/api/imports/preview?accountId=a1')).toBe(true),
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: /Confirmar importação/ }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });

  it('mostra a recusa do servidor', async () => {
    setup((url) =>
      url === '/api/imports/preview'
        ? { status: 422, body: { error: 'cartão final 9999 não cadastrado' } }
        : undefined,
    );
    await pickFile();
    expect((await screen.findByRole('alert')).textContent).toMatch(/não cadastrado/);
  });
});
