import type { Lead3tPreview, Lead3tStatus } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Lead3tSheet } from './Lead3t';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const off: Lead3tStatus = {
  connected: false,
  destination: { name: 'Console Lead3T', host: 'app.lead3t.com' },
  choice: null,
  waiting: 0,
  pending: 0,
  queuedSince: null,
  lastError: null,
  log: [],
};
const credit = { date: '2026-12-18', description: 'PIX', account: 'Conta PJ', released: false, sent: false };
const preview: Lead3tPreview = {
  go: [{ ...credit, id: 'a', amountCents: 175000, payer: 'Casa Ipê', hold: null }],
  stay: [
    { ...credit, id: 'b', amountCents: 200000, payer: 'Fulano Teste', hold: 'self' },
    { ...credit, id: 'c', amountCents: 18000, payer: null, hold: 'unknown' },
  ],
  goCents: 175000,
  others: 0,
};

function stub(status: Lead3tStatus) {
  let now = status;
  const calls: [string, string, unknown][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET')
        calls.push([method, url, init?.body ? JSON.parse(init.body as string) : undefined]);
      let out: unknown = now;
      if (url === '/api/accounts')
        out = [{ id: 'pj', name: 'Conta PJ', institutionName: 'Banco', kind: 'checking', active: true }];
      else if (url.endsWith('/connect')) out = now = { ...now, connected: true };
      else if (url.endsWith('/preview')) out = preview;
      else if (url.endsWith('/choice'))
        out = now = {
          ...now,
          choice: { accountIds: ['pj'], since: '2026-12-01' },
          waiting: 1,
          log: [
            {
              id: '1',
              at: '2026-12-24T12:00:00.000Z',
              created: 1,
              updated: 0,
              removed: 0,
              first: true,
              queuedSince: null,
            },
          ],
        };
      else if (method === 'DELETE') {
        now = off;
        out = { ok: true, revoked: true };
      }
      return new Response(JSON.stringify(out));
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Lead3tSheet onClose={() => {}} />
    </QueryClientProvider>,
  );
  return calls;
}

describe('conector Lead3T', () => {
  it('cola o código, escolhe, confere a prévia e só então envia', async () => {
    const calls = stub(off);
    fireEvent.change(await screen.findByLabelText('Código de conexão'), {
      target: { value: 'L3T-AAAA-BBBB-CCCC' },
    });
    fireEvent.click(screen.getByText('Continuar'));

    const next = (await screen.findByText('Ver a prévia')) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect((screen.getByLabelText(/Despesas/) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Créditos/));
    fireEvent.click(await screen.findByLabelText(/Conta PJ/));
    expect(next.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('A partir de'), { target: { value: '01/12/2026' } });
    fireEvent.blur(screen.getByLabelText('A partir de'));
    await vi.waitFor(() => expect(next.disabled).toBe(false));
    fireEvent.click(next);

    expect(await screen.findByText('Casa Ipê')).toBeTruthy();
    fireEvent.click(screen.getByText('Ficam (2)'));
    expect(screen.getByText(/em seu nome, nunca vai/)).toBeTruthy();
    // Só o sem pagador pode ser liberado; o do titular, nunca.
    expect(screen.getAllByText('Liberar')).toHaveLength(1);
    fireEvent.click(screen.getByText('Liberar'));
    await vi.waitFor(() =>
      expect(calls).toContainEqual(['PUT', '/api/lead3t/credits/c/release', { released: true }]),
    );
    expect(calls.some(([, url]) => url.endsWith('/choice'))).toBe(false);
    await vi.waitFor(() =>
      expect((screen.getByText('Conectar e enviar') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByText('Conectar e enviar'));

    expect(await screen.findByText('Ligado ao Console Lead3T')).toBeTruthy();
    expect(calls).toContainEqual(['PUT', '/api/lead3t/choice', { accountIds: ['pj'], since: '2026-12-01' }]);
    expect(screen.getByText('primeiro envio')).toBeTruthy();
    expect(screen.getByText('1 crédito espera você liberar')).toBeTruthy();
  });

  it('desconectar pede dois toques e diz o que acontece', async () => {
    const calls = stub({ ...off, connected: true, choice: { accountIds: ['pj'], since: '2026-12-01' } });
    fireEvent.click(await screen.findByText('Desconectar'));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByText('Toque de novo para desconectar'));
    expect(await screen.findByText('Desconectado')).toBeTruthy();
    expect(calls[0]!.slice(0, 2)).toEqual(['DELETE', '/api/lead3t']);
    fireEvent.click(screen.getByText('Conectar de novo'));
    expect(await screen.findByLabelText('Código de conexão')).toBeTruthy();
  });
});
