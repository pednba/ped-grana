import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupSheet } from './Backup';
import { LockScreen } from './LockScreen';

const list = {
  dir: '/srv/backups',
  autoEveryHours: 24,
  items: [
    {
      name: 'ped-grana-20261205-030000-auto.pedbak',
      kind: 'auto',
      createdAt: '2026-12-05T03:00:00Z',
      sizeBytes: 2_500_000,
    },
  ],
};

function setup(ui: ReactNode, status = 200) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/backups' && init?.method !== 'POST') return new Response(JSON.stringify(list));
    if (url === '/api/backups/restore')
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: 'senha' }), { status });
    if (url === '/api/data/wipe') return new Response(JSON.stringify({ ok: true }));
    return new Response(JSON.stringify({ name: 'x' }), { status: 201 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return fetchMock;
}

const restore = (password: string) => {
  fireEvent.change(screen.getByLabelText('Arquivo do backup (.pedbak)'), {
    target: { files: [new File(['PEDBAK1'], 'b.pedbak')] },
  });
  fireEvent.change(screen.getByLabelText('Senha do app na época do backup'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Substituir os dados atuais?' }));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Backup e dados', () => {
  it('lista os backups com download, faz um novo e exporta', async () => {
    const fetchMock = setup(<BackupSheet onClose={() => {}} onSignedOut={() => {}} />);
    const link = await screen.findByRole('link', { name: /Baixar backup/ });
    expect(link.getAttribute('href')).toBe('/api/backups/ped-grana-20261205-030000-auto.pedbak');
    expect(screen.getByText(/automático · 2\.4 MB/)).toBeTruthy();
    expect(screen.getByText(/em \/srv\/backups/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'JSON' }).getAttribute('href')).toBe('/api/export/json');
    fireEvent.click(screen.getByRole('button', { name: 'Fazer backup agora' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/backups' && i?.method === 'POST')).toBe(true),
    );
  });

  it('restaura enviando a senha no header e encerra a sessão', async () => {
    const out = vi.fn();
    const fetchMock = setup(<BackupSheet onClose={() => {}} onSignedOut={out} />);
    await screen.findByRole('link', { name: /Baixar backup/ });
    restore('sénha antiga 1');
    await waitFor(() => expect(out).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls.find(([u]) => u === '/api/backups/restore')!;
    const h = init!.headers as Record<string, string>;
    expect(h['x-ped-backup-password']).toBe(encodeURIComponent('sénha antiga 1'));
    expect(h['content-type']).toBe('application/octet-stream');
  });

  it('senha errada na restauração mostra o erro e não sai', async () => {
    const out = vi.fn();
    setup(<BackupSheet onClose={() => {}} onSignedOut={out} />, 401);
    await screen.findByRole('link', { name: /Baixar backup/ });
    restore('senha-errada-1');
    expect(await screen.findByText('Senha do backup incorreta.')).toBeTruthy();
    expect(out).not.toHaveBeenCalled();
  });

  it('apagar tudo exige senha e a frase exata', async () => {
    const out = vi.fn();
    const fetchMock = setup(<BackupSheet onClose={() => {}} onSignedOut={out} />);
    const btn = screen.getByRole('button', { name: 'Apagar tudo' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Senha do app'), { target: { value: 'senha-forte-123' } });
    fireEvent.change(screen.getByLabelText('Digite APAGAR TUDO'), { target: { value: 'apagar tudo' } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Digite APAGAR TUDO'), { target: { value: 'APAGAR TUDO' } });
    fireEvent.click(btn);
    fireEvent.click(screen.getByRole('button', { name: 'Apagar definitivamente?' }));
    await waitFor(() => expect(out).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls.find(([u]) => u === '/api/data/wipe')!;
    expect(JSON.parse(init!.body as string)).toEqual({
      password: 'senha-forte-123',
      confirm: 'APAGAR TUDO',
      deleteBackups: false,
    });
  });

  it('instalação nova oferece restaurar na tela inicial', async () => {
    const done = vi.fn();
    setup(<LockScreen initialized={false} onUnlocked={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Já tenho um backup: restaurar' }));
    restore('senha-antiga-99');
    await waitFor(() => expect(done).toHaveBeenCalled());
  });
});
