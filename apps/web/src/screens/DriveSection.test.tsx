import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DriveStatus } from '@ped/shared';
import { DriveSection } from './DriveSection';

const base: DriveStatus = {
  configured: false,
  clientId: null,
  connected: false,
  connectedAt: null,
  folderName: 'PED Grana - backups',
  folderUrl: null,
  redirectUri: 'https://grana.exemplo.com:8443/api/drive/callback',
  lastUploadAt: null,
  lastUploadName: null,
  lastError: null,
};

function setup(status: Partial<DriveStatus>, result: string | null = null) {
  let current: DriveStatus = { ...base, ...status };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/drive/connect')
      return new Response(JSON.stringify({ url: 'https://accounts.google.com/x' }));
    if (url === '/api/drive/config') current = { ...current, configured: true, clientId: 'id' };
    if (url === '/api/drive/disconnect') current = { ...current, connected: false };
    if (url === '/api/drive/folder')
      current = { ...current, ...(JSON.parse(init!.body as string) as { folderName: string }) };
    return new Response(JSON.stringify(current));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DriveSection result={result} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Google Drive', () => {
  it('sem configuração: mostra a URI de redirecionamento e salva Client ID, secret e pasta', async () => {
    const fetchMock = setup({});
    expect(await screen.findByText(base.redirectUri)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Client ID'), {
      target: { value: '1-a.apps.googleusercontent.com' },
    });
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'segredo' } });
    expect(screen.getByText(/não consegue usar uma pasta que já existe/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Nome da pasta no Drive'), {
      target: { value: 'Finanças backups' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/drive/config')).toBe(true));
    const [, init] = fetchMock.mock.calls.find(([u]) => u === '/api/drive/config')!;
    expect(init!.method).toBe('PUT');
    expect(JSON.parse(init!.body as string)).toEqual({
      clientId: '1-a.apps.googleusercontent.com',
      clientSecret: 'segredo',
      folderName: 'Finanças backups',
    });
    expect(await screen.findByRole('button', { name: 'Conectar ao Google Drive' })).toBeTruthy();
  });

  it('conectar leva para a autorização do Google', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    setup({ configured: true, clientId: 'id' });
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar ao Google Drive' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/x'));
  });

  it('conectado: mostra o resultado da volta, o último envio e desconecta', async () => {
    const fetchMock = setup(
      {
        configured: true,
        clientId: 'id',
        connected: true,
        connectedAt: '2026-12-06T10:00:00Z',
        folderUrl: 'https://drive.google.com/drive/folders/abc',
      },
      'connected',
    );
    expect(await screen.findByText(/Google Drive conectado/)).toBeTruthy();
    expect(screen.getByText(/pasta “PED Grana - backups” do seu Drive/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir a pasta no Drive' }).getAttribute('href')).toBe(
      'https://drive.google.com/drive/folders/abc',
    );
    // Trocar o nome renomeia a pasta.
    fireEvent.change(screen.getByLabelText('Nome da pasta no Drive'), { target: { value: 'Grana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Renomear' }));
    expect(await screen.findByText(/pasta “Grana” do seu Drive/)).toBeTruthy();
    expect(screen.getByText('Nenhum envio ainda.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar o último backup agora' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === '/api/drive/upload')).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Desconectar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Desconectar o Drive?' }));
    expect(await screen.findByRole('button', { name: 'Conectar ao Google Drive' })).toBeTruthy();
  });
});
