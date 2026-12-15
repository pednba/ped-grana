import type { ReviewItem, ReviewList, RuleInfo, TransferLegInfo, TransferList } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewSheet } from './Review';
import { ownAccountRules, TransfersSheet } from './Transfers';

const leg = (
  id: string,
  description: string,
  direction: 'debit' | 'credit',
  where = 'Conta A',
): TransferLegInfo => ({
  id,
  date: '2026-11-20',
  description,
  amountCents: 50_000,
  direction,
  where,
  kind: direction === 'debit' ? 'transfer_out' : 'transfer_in',
  version: 1,
});
const LIST: TransferList = {
  suggested: [
    {
      id: 'L1',
      status: 'suggested',
      matchedBy: 'amount_date',
      version: 3,
      out: leg('o1', 'TED PEDRO P', 'debit'),
      in: leg('i1', 'TED RECEBIDA', 'credit', 'Conta B'),
    },
  ],
  confirmed: [],
  waiting: [{ ...leg('w1', 'FATURA PAGA Itau Black', 'debit'), kind: 'card_payment' }],
};
const OWN_RULE = {
  id: 'R1',
  name: 'Minha conta: "PEDRO P"',
  isSystem: false,
  conditions: { field: 'counterparty', op: 'equals', value: 'PEDRO P' },
  actions: [{ type: 'set_treatment', treatment: 'transfer' }],
  version: 2,
} as unknown as RuleInfo;

function setup(ui: ReactNode, reviews: ReviewItem[] = []) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/transfers') return new Response(JSON.stringify(LIST));
    if (url.endsWith('/transfer-candidates'))
      return new Response(JSON.stringify([leg('c1', 'Pagamento Efetuado', 'credit', 'Fatura Itau Black')]));
    if (url === '/api/rules') return new Response(JSON.stringify([OWN_RULE]));
    if (url === '/api/people')
      return new Response(
        JSON.stringify([
          { id: 'P1', name: 'Pedro', role: 'holder', active: true },
          { id: 'P2', name: 'Rosângela', role: 'third_party', active: true },
          { id: 'P3', name: 'Antiga', role: 'third_party', active: false },
        ]),
      );
    if (url.startsWith('/api/reviews?')) {
      const list: ReviewList = { items: reviews, open: reviews.length };
      return new Response(JSON.stringify(list));
    }
    return new Response(JSON.stringify({ ok: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return fetchMock;
}
const posts = (m: ReturnType<typeof setup>) =>
  m.mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([url, init]) => [init!.method, url, JSON.parse(String(init!.body))]);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TransfersSheet', () => {
  it('"Confirmar todas" manda as sugestões de uma vez', async () => {
    const extra = { ...LIST.suggested[0]!, id: 'L2', version: 5 };
    LIST.suggested.push(extra);
    try {
      const m = setup(<TransfersSheet onClose={() => {}} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Confirmar todas (2)' }));
      await waitFor(() =>
        expect(posts(m)).toContainEqual([
          'POST',
          '/api/transfers/confirm-bulk',
          {
            items: [
              { id: 'L1', version: 3 },
              { id: 'L2', version: 5 },
            ],
          },
        ]),
      );
    } finally {
      LIST.suggested.pop();
    }
  });

  it('confirma sugestão e vincula pagamento de fatura sem par', async () => {
    const m = setup(<TransfersSheet onClose={() => {}} />);
    const sug = screen.getByRole('region', { name: 'Sugestões' });
    await within(sug).findByText('TED RECEBIDA');
    fireEvent.click(within(sug).getByRole('button', { name: 'É transferência' }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual(['POST', '/api/transfers/L1/confirm', { version: 3 }]),
    );

    const wait = screen.getByRole('region', { name: 'Aguardando contraparte' });
    expect(within(wait).getByText('Pagamento de fatura')).toBeTruthy();
    fireEvent.click(within(wait).getByRole('button', { name: 'Vincular…' }));
    fireEvent.click(await within(wait).findByRole('button', { name: /Vincular a Pagamento Efetuado/ }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual(['POST', '/api/transfers', { outId: 'w1', inId: 'c1' }]),
    );
  });

  it('lista e adiciona contrapartes que são minhas contas', async () => {
    expect(ownAccountRules([OWN_RULE]).map((x) => x.name)).toEqual(['PEDRO P']);
    const m = setup(<TransfersSheet onClose={() => {}} />);
    const sec = screen.getByRole('region', { name: 'Contrapartes que são minhas contas' });
    await within(sec).findByText('PEDRO P');
    fireEvent.change(within(sec).getByLabelText('Contraparte'), { target: { value: 'PEDRO PAULO' } });
    fireEvent.click(within(sec).getByRole('button', { name: 'Adicionar' }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual([
        'POST',
        '/api/rules',
        expect.objectContaining({
          conditions: { field: 'counterparty', op: 'equals', value: 'PEDRO PAULO' },
          actions: [{ type: 'set_treatment', treatment: 'transfer' }],
        }),
      ]),
    );
  });
});

describe('revisão de Pix recebido e transferência', () => {
  const base = {
    status: 'open' as const,
    createdAt: '2026-12-01T00:00:00.000Z',
    statementId: null,
    accountId: null,
    card: null,
  };
  const pix: ReviewItem = {
    ...base,
    id: 'r1',
    reason: 'incoming_pix',
    version: 5,
    detail: null,
    transaction: {
      id: 't1',
      date: '2026-11-20',
      description: 'PIX TRANSF PEDRO P',
      amountCents: 20_000,
      direction: 'credit',
      categoryId: null,
      counterparty: 'PEDRO P',
      version: 1,
    },
  };
  const own: ReviewItem = {
    ...base,
    id: 'r2',
    reason: 'possible_own_transfer',
    version: 2,
    detail: { linkId: 'L1' },
    transaction: { ...pix.transaction!, id: 'o1', description: 'TED PEDRO P', direction: 'debit' },
  };

  it('transferência própria com "sempre que vier de" e confirmação do par sugerido', async () => {
    const m = setup(<ReviewSheet onClose={() => {}} />, [pix, own]);
    const pixGroup = await screen.findByRole('group', { name: 'Decisão do Pix recebido' });
    fireEvent.click(within(pixGroup).getByLabelText(/Sempre que vier de “PEDRO P”/));
    fireEvent.click(within(pixGroup).getByRole('button', { name: 'Transferência própria' }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual([
        'POST',
        '/api/reviews/r1/incoming-pix',
        { version: 5, choice: 'own_transfer', rule: true },
      ]),
    );

    const pair = await screen.findByRole('group', { name: 'Par sugerido' });
    expect(within(pair).getByText('TED RECEBIDA')).toBeTruthy();
    fireEvent.click(within(pair).getByRole('button', { name: 'Não é' }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual(['POST', '/api/transfers/L1/reject', { version: 3 }]),
    );
  });

  it('"De terceiro" pede a pessoa e pode virar regra', async () => {
    const m = setup(<ReviewSheet onClose={() => {}} />, [pix]);
    const pixGroup = await screen.findByRole('group', { name: 'Decisão do Pix recebido' });
    fireEvent.click(within(pixGroup).getByLabelText(/Sempre que vier de “PEDRO P”/));
    fireEvent.click(within(pixGroup).getByRole('button', { name: 'De terceiro' }));
    const who = await screen.findByRole('group', { name: 'Quem mandou o Pix' });
    await waitFor(() => expect(within(who).getByRole('button', { name: 'Rosângela' })).toBeTruthy());
    expect(within(who).queryByRole('button', { name: 'Antiga' })).toBeNull();
    expect(within(who).queryByRole('button', { name: 'Pedro' })).toBeNull();
    fireEvent.click(within(who).getByRole('button', { name: 'Rosângela' }));
    await waitFor(() =>
      expect(posts(m)).toContainEqual([
        'POST',
        '/api/reviews/r1/incoming-pix',
        { version: 5, choice: 'third_party', personId: 'P2', rule: true },
      ]),
    );
  });
});
