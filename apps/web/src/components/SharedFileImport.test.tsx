import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedFileImport } from './SharedFileImport';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { PedAndroid?: unknown }).PedAndroid;
});

function setup(queue: string[]) {
  const take = vi.fn(() => queue.shift() ?? '');
  (window as unknown as { PedAndroid: unknown }).PedAndroid = { takeSharedFile: take };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
    url === '/api/imports/inbox'
      ? new Response('[]')
      : new Response(JSON.stringify({ error: 'formato não reconhecido' }), { status: 422 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SharedFileImport />
    </QueryClientProvider>,
  );
  return { take, fetchMock };
}

const shared = JSON.stringify({ name: 'extrato.ofx', data: btoa('OFXHEADER:100') });

describe('arquivo compartilhado pelo Android', () => {
  it('abre a importação já na pré-visualização com o arquivo recebido', async () => {
    const { fetchMock } = setup([shared]);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    const call = await vi.waitFor(() => {
      const c = fetchMock.mock.calls.find(([u]) => u === '/api/imports/preview');
      expect(c).toBeTruthy();
      return c!;
    });
    const init = call[1] as unknown as RequestInit;
    expect(decodeURIComponent((init.headers as Record<string, string>)['x-file-name'] ?? '')).toBe(
      'extrato.ofx',
    );
    expect((init.body as File).size).toBe(13);
    expect((init.body as File).name).toBe('extrato.ofx');
  });

  it('não abre nada sem arquivo e reage ao aviso do app', async () => {
    const queue: string[] = [];
    const { take } = setup(queue);
    expect(screen.queryByRole('dialog')).toBeNull();
    queue.push(shared);
    act(() => {
      window.dispatchEvent(new Event('ped-share'));
    });
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(take).toHaveBeenCalledTimes(2);
  });
});

describe('vários arquivos compartilhados de uma vez', () => {
  it('pré-visualiza cada um e importa os prontos com um toque', async () => {
    const files = ['nu-01.ofx', 'nu-02.ofx', 'nu-03.ofx'].map((name) => ({
      name,
      data: btoa('OFXHEADER:100'),
    }));
    let served = false;
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      takeSharedFiles: () => (served ? '' : ((served = true), JSON.stringify(files))),
    };
    const summary = (name: string, dup = false) => ({
      fileName: name,
      committed: false,
      duplicateOf: dup ? { id: 'x', importedAt: '2026-12-01T00:00:00Z' } : null,
      counts: { new: 2, known: 0, changed: 0, moved: 0 },
      lines: [],
    });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/imports/inbox') return new Response('[]');
      const name = decodeURIComponent((init?.headers as Record<string, string>)['x-file-name'] ?? '');
      return new Response(JSON.stringify(summary(name, name === 'nu-02.ofx')));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SharedFileImport />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: 'Importar todos (2)' });
    expect(screen.getByText('já importado antes')).toBeTruthy();
    act(() => button.click());
    await vi.waitFor(() => expect(screen.getAllByText('importado: 2 novas')).toHaveLength(2));
    const commits = fetchMock.mock.calls.filter(([u]) => u === '/api/imports');
    expect(commits.map(([, i]) => (i!.body as File).name)).toEqual(['nu-01.ofx', 'nu-03.ofx']);
  });
});
