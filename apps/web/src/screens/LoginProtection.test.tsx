import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginProtectionSheet } from './LoginProtection';
import { LockScreen } from './LockScreen';

const SITE = '0x4AAAAAAAsiteKeyExemplo';
let tokens = 0;

beforeEach(() => {
  tokens = 0;
  // Turnstile falso: resolve na hora com um token novo a cada widget.
  window.turnstile = {
    render: (_el: HTMLElement, o: Record<string, unknown>) => {
      setTimeout(() => (o.callback as (t: string) => void)(`tok-${++tokens}`), 0);
      return `w${tokens}`;
    },
    remove: vi.fn(),
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.turnstile;
});

function show(ui: ReactNode, handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return fetchMock;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });

describe('Proteção do login', () => {
  it('desbloqueio envia o token e, após erro, pede uma nova verificação', async () => {
    let first = true;
    const fetchMock = show(<LockScreen initialized turnstileSiteKey={SITE} onUnlocked={() => {}} />, () => {
      if (first) {
        first = false;
        return json({ error: 'senha incorreta' }, 401);
      }
      return json({ ok: true });
    });
    const btn = screen.getByRole('button', { name: 'Entrar' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'senha-forte-123' } });
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    expect(await screen.findByText('Senha incorreta.')).toBeTruthy();
    expect(btn.disabled).toBe(true);
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const sent = fetchMock.mock.calls.map(([, i]) => JSON.parse(i!.body as string).turnstileToken);
    expect(sent).toEqual(['tok-1', 'tok-2']);
  });

  it('sem proteção, o login não carrega a Cloudflare', () => {
    show(<LockScreen initialized onUnlocked={() => {}} />, () => json({ ok: true }));
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'senha-forte-123' } });
    expect((screen.getByRole('button', { name: 'Entrar' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('ativar testa as chaves com uma verificação real antes de salvar', async () => {
    const fetchMock = show(<LoginProtectionSheet onClose={() => {}} />, (url, init) =>
      init?.method === 'PUT'
        ? json({ enabled: true, siteKey: SITE })
        : json({ enabled: false, siteKey: null }),
    );
    fireEvent.change(await screen.findByLabelText('Site key'), { target: { value: SITE } });
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: '0x4AAAAAAAsecretExemplo' } });
    const btn = screen.getByRole('button', { name: 'Ativar' }) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    expect(await screen.findByText(/Ativa\. O desbloqueio/)).toBeTruthy();
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(JSON.parse(init!.body as string)).toEqual({
      siteKey: SITE,
      secretKey: '0x4AAAAAAAsecretExemplo',
      token: 'tok-1',
    });
  });
});
