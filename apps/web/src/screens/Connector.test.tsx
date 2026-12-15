import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectApprovalSheet } from './Connector';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('aprovação do conector do Claude', () => {
  it('avisa, aprova com o escopo escolhido e volta para o claude.ai', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith('/approve')
        ? new Response(JSON.stringify({ redirect: 'https://claude.ai/volta?code=x' }))
        : new Response(JSON.stringify({ name: 'Claude' })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const go = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectApprovalSheet id="pedido-1" onClose={() => {}} go={go} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Só aprove se você acabou de clicar/)).toBeTruthy();
    fireEvent.click(screen.getByText('Só consultar'));
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('https://claude.ai/volta?code=x'));
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe('/api/mcp/requests/pedido-1/approve');
    expect(init!.body).toBe(JSON.stringify({ scope: 'read' }));
  });
});
