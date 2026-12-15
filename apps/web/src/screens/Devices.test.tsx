import type { CaptureLinkState, CaptureList, Device } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { androidApkHint, AndroidAppSheet, BiometricSheet, DevicesSheet } from './Devices';

const DEV: Device = {
  id: 'd1',
  name: 'Galaxy S24',
  kind: 'android',
  createdAt: '2026-12-06T10:00:00.000Z',
  lastSeenAt: '2026-12-06T12:00:00.000Z',
  revokedAt: null,
  captures: 2,
  robotFiles: 0,
  biometricUnlock: false,
};
const CAPS: CaptureList = {
  counts: { purchase: 1, pix_out: 0, pix_in: 0, unrecognized: 1, ignored: 0 },
  items: [
    {
      id: 'c1',
      deviceName: 'Galaxy S24',
      packageName: 'com.samsung.android.spay',
      appLabel: 'Samsung Wallet',
      postedAt: '2026-12-06T15:00:00.000Z',
      title: 'Compra aprovada',
      text: 'Compra de R$ 42,90 em PADARIA',
      status: 'purchase',
      parser: 'generic',
      parserVersion: 1,
      amountCents: 4290,
      merchant: 'PADARIA',
      cardLast4: '1234',
      cardLabel: null,
      institution: null,
      booked: true,
    },
  ],
};
const LINKS: CaptureLinkState = {
  pixAccounts: {},
  cardLabels: {},
  cardApps: {},
  cardAppsSeen: [],
  pixApps: [
    { packageName: 'com.samsung.android.spay', appLabel: 'Samsung Wallet', pending: 1, autoAccountId: null },
  ],
  cardLabelsSeen: [],
};
const ACCOUNTS = [
  { id: 'a1', institutionName: 'Itaú', name: 'Conta corrente', kind: 'checking', active: true },
  { id: 'a2', institutionName: 'Nubank', name: 'Conta', kind: 'checking', active: true },
];

const APK = {
  available: true,
  versionName: '0.2.7',
  versionCode: 7,
  size: 7340032,
  sha256: 'ab',
  builtAt: '2026-12-06T08:00:00.000Z',
};

function mount(devices: Device[], ui = <DevicesSheet onClose={() => {}} />) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/devices' && init?.method === 'POST')
      return new Response(JSON.stringify({ id: 'd2', name: 'Meu celular', token: 't'.repeat(43) }), {
        status: 201,
      });
    if (url === '/api/devices/d1/unlock-key' && init?.method === 'POST')
      return new Response(JSON.stringify({ secret: 's'.repeat(43) }));
    if (url === '/api/devices/d1/unlock-key') return new Response(JSON.stringify({ ok: true }));
    if (url.startsWith('/api/devices')) return new Response(JSON.stringify(devices));
    if (url === '/api/android') return new Response(JSON.stringify(APK));
    if (url === '/api/automation/runs') return new Response('[]');
    if (url === '/api/captures/links' && init?.method === 'PUT')
      return new Response(JSON.stringify({ ...LINKS, ...JSON.parse(String(init.body)) }));
    if (url === '/api/captures/links') return new Response(JSON.stringify(LINKS));
    if (url === '/api/accounts') return new Response(JSON.stringify(ACCOUNTS));
    if (url === '/api/cards') return new Response('[]');
    return new Response(JSON.stringify(CAPS));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return fetchMock;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { PedAndroid?: unknown }).PedAndroid;
});

describe('celular e capturas', () => {
  it('escolher a conta do Pix da carteira grava o vínculo', async () => {
    const fetchMock = mount([DEV]);
    const region = await screen.findByRole('region', { name: 'Destino das capturas' });
    expect(within(region).getByText(/1 aguardando/)).toBeTruthy();
    const select = within(region).getByLabelText(/Pix avisado por Samsung Wallet/) as HTMLSelectElement;
    await within(region).findByRole('option', { name: 'Itaú · Conta corrente' });
    fireEvent.change(select, { target: { value: 'a1' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            u === '/api/captures/links' &&
            i?.method === 'PUT' &&
            JSON.parse(String(i.body)).pixAccounts['com.samsung.android.spay'] === 'a1',
        ),
      ).toBe(true),
    );
  });

  it('no navegador: lista aparelhos e capturas, sem botão de parear', async () => {
    mount([DEV]);
    const devs = await screen.findByRole('region', { name: 'Aparelhos' });
    expect(await within(devs).findByText('Galaxy S24')).toBeTruthy();
    expect(within(devs).getByText(/2 capturas/)).toBeTruthy();
    const caps = screen.getByRole('region', { name: 'Capturas' });
    expect(await within(caps).findByText(/R\$\s?42,90 · PADARIA/)).toBeTruthy();
    expect(within(caps).getByText('Compra reconhecida')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Parear este celular' })).toBeNull();
  });

  it('no navegador oferece o download; no app na mesma versão, não', async () => {
    mount([], <AndroidAppSheet onClose={() => {}} />);
    const sec = await screen.findByRole('region', { name: 'App Android' });
    expect(await within(sec).findByText(/Versão 0\.2\.7 · 7,0 MB/)).toBeTruthy();
    expect(within(sec).getByRole('link', { name: 'Baixar o app' }).getAttribute('href')).toBe(
      '/api/android/apk',
    );
    cleanup();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 wv PedGranaAndroid/0.2.7');
    mount([], <AndroidAppSheet onClose={() => {}} />);
    const sec2 = await screen.findByRole('region', { name: 'App Android' });
    expect(await within(sec2).findByText(/é a que você está usando/)).toBeTruthy();
    expect(within(sec2).queryByRole('link')).toBeNull();
    vi.restoreAllMocks();
  });

  it('dica do item no menu Mais', () => {
    expect(androidApkHint({ available: false }, null)).toBe('ainda não publicado');
    expect(androidApkHint(APK as never, null)).toBe('baixar a versão 0.2.7');
    expect(androidApkHint(APK as never, '0.2.7')).toBe('versão 0.2.7, a mais recente');
    expect(androidApkHint(APK as never, '0.2.5')).toBe('atualização 0.2.7 disponível');
  });

  it('dentro do APK: pareia e entrega o token à ponte', async () => {
    const pair = vi.fn();
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      deviceName: () => 'Meu celular',
      pairedDeviceId: () => '',
      pair,
    };
    const m = mount([]);
    fireEvent.click(await screen.findByRole('button', { name: 'Parear este celular' }));
    await waitFor(() => expect(pair).toHaveBeenCalledWith('d2', 't'.repeat(43)));
    const post = m.mock.calls.find(([u, i]) => u === '/api/devices' && i?.method === 'POST');
    expect(JSON.parse(String(post![1]!.body))).toEqual({ name: 'Meu celular' });
  });

  it('biometria: confirma a senha, entrega o segredo ao app e, se cancelada, desfaz no servidor', async () => {
    const enableBiometric = vi.fn((secret: string) => {
      expect(secret).toBe('s'.repeat(43));
      queueMicrotask(() =>
        window.dispatchEvent(
          new CustomEvent('ped-biometric', { detail: { action: 'enable', ok: false, reason: 'canceled' } }),
        ),
      );
    });
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      deviceName: () => 'Galaxy S26',
      pair: vi.fn(),
      pairedDeviceId: () => 'd1',
      biometricAvailable: () => true,
      biometricEnabled: () => false,
      enableBiometric,
      disableBiometric: vi.fn(),
      biometricUnlock: vi.fn(),
    };
    const fetchMock = mount([{ ...DEV, id: 'd1' }], <BiometricSheet onClose={() => {}} />);
    const group = await screen.findByRole('group', { name: 'Entrada por biometria' });
    fireEvent.change(within(group).getByLabelText('Senha do app'), { target: { value: 'senha-forte-123' } });
    fireEvent.click(within(group).getByRole('button', { name: 'Ativar biometria' }));
    expect(await within(group).findByText('Cancelado: a biometria não foi ativada.')).toBeTruthy();
    expect(enableBiometric).toHaveBeenCalledOnce();
    const calls = fetchMock.mock.calls.filter(([u]) => u === '/api/devices/d1/unlock-key');
    expect(calls.map(([, i]) => i?.method)).toEqual(['POST', 'DELETE']);
    expect(JSON.parse(calls[0]![1]!.body as string)).toEqual({ password: 'senha-forte-123' });
  });

  it('captura: guia o acesso às notificações, marca os apps e mostra a fila', async () => {
    let selected: string[] = [];
    const setCaptureApps = vi.fn((json: string) => {
      selected = JSON.parse(json) as string[];
    });
    const openNotificationAccess = vi.fn();
    const openAppInfo = vi.fn();
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      deviceName: () => 'Galaxy S26',
      pair: vi.fn(),
      pairedDeviceId: () => 'd1',
      captureStatus: () =>
        JSON.stringify({
          listenerEnabled: false,
          selected,
          seen: [{ packageName: 'br.com.exemplo.banco', label: 'Banco Exemplo', lastSeenAt: 1 }],
          queued: 3,
          lastSentAt: null,
          revoked: false,
          batteryUnrestricted: true,
          restrictedSettings: true,
        }),
      setCaptureApps,
      openNotificationAccess,
      openAppInfo,
      openBatterySettings: vi.fn(),
      sendCapturesNow: vi.fn(),
    };
    mount([{ ...DEV, id: 'd1' }]);
    const group = await screen.findByRole('group', { name: 'Leitura de notificações' });
    expect(within(group).getByText('desligada')).toBeTruthy();
    fireEvent.click(within(group).getByRole('button', { name: 'Abrir configuração' }));
    expect(openNotificationAccess).toHaveBeenCalledOnce();
    fireEvent.click(within(group).getByRole('button', { name: 'Abrir informações do app' }));
    expect(openAppInfo).toHaveBeenCalledOnce();
    // Os conhecidos e os que mostraram notificação aparecem para escolher.
    fireEvent.click(within(group).getByLabelText('Samsung Wallet'));
    expect(setCaptureApps).toHaveBeenLastCalledWith(JSON.stringify(['com.samsung.android.spay']));
    // O que não é banco nem carteira fica recolhido em "Outros apps".
    expect(within(group).getByText('Outros apps (1)')).toBeTruthy();
    fireEvent.click(within(group).getByLabelText('Banco Exemplo'));
    expect(selected).toEqual(['com.samsung.android.spay', 'br.com.exemplo.banco']);
    expect((within(group).getByLabelText('Samsung Wallet') as HTMLInputElement).checked).toBe(true);
    expect(within(group).getByText(/3 aguardando envio/)).toBeTruthy();
    expect(within(group).queryByText(/economia de bateria/)).toBeNull();
  });

  it('captura: se o app falha ao ler o estado, avisa em vez de sumir', async () => {
    (window as unknown as { PedAndroid: unknown }).PedAndroid = {
      deviceName: () => 'Galaxy S26',
      pair: vi.fn(),
      pairedDeviceId: () => 'd1',
      captureStatus: () => {
        throw new Error('Java exception was raised during method invocation');
      },
    };
    mount([{ ...DEV, id: 'd1' }]);
    const group = await screen.findByRole('group', { name: 'Leitura de notificações' });
    expect(within(group).getByText(/Não consegui ler o estado.*Java exception/)).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });
});
