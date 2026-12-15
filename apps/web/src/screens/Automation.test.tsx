import type { AutomationRun } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PedDesktopBridge } from '@/lib/desktop-bridge';
import { AutomationSection } from './Automation';

const RUNS: AutomationRun[] = [
  {
    id: 'r2',
    deviceId: 'd1',
    deviceName: 'Notebook',
    trigger: 'schedule',
    status: 'needs_human',
    step: 'login',
    reason: 'login_timeout',
    filesDownloaded: 0,
    filesImported: 0,
    startedAt: '2026-12-08T11:00:00.000Z',
    finishedAt: '2026-12-08T11:05:00.000Z',
  },
  {
    id: 'r1',
    deviceId: 'd1',
    deviceName: 'Notebook',
    trigger: 'manual',
    status: 'ok',
    step: 'done',
    reason: null,
    filesDownloaded: 3,
    filesImported: 2,
    startedAt: '2026-12-07T11:00:00.000Z',
    finishedAt: '2026-12-07T11:09:00.000Z',
  },
];

function mount(runs: AutomationRun[] = RUNS) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/devices' && init?.method === 'POST')
      return new Response(JSON.stringify({ id: 'd9', name: 'Notebook', token: 't'.repeat(43) }), {
        status: 201,
      });
    if (url === '/api/automation/runs') return new Response(JSON.stringify(runs));
    return new Response('[]');
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AutomationSection />
    </QueryClientProvider>,
  );
  return fetchMock;
}

function fakeBridge(over: Partial<PedDesktopBridge> = {}, paired = false) {
  let isPaired = paired;
  let schedule = { enabled: true, hour: 8 };
  const bridge: PedDesktopBridge = {
    isPaired: vi.fn(async () => isPaired),
    pair: vi.fn(async () => {
      isPaired = true;
    }),
    unpair: vi.fn(async () => {
      isPaired = false;
    }),
    runNow: vi.fn(async () => {}),
    getSchedule: vi.fn(async () => schedule),
    setSchedule: vi.fn(async (s) => {
      schedule = s;
    }),
    status: vi.fn(async () => ({ running: false, lastStatus: null, edgeFound: true })),
    ...over,
  };
  (window as unknown as { PedDesktop?: PedDesktopBridge }).PedDesktop = bridge;
  return bridge;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { PedDesktop?: unknown }).PedDesktop;
});

describe('automação (computador)', () => {
  it('no navegador: histórico legível, sem pareamento', async () => {
    mount();
    const list = await screen.findByRole('list', { name: 'Execuções' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('precisa de você')).toBeTruthy();
    expect(within(items[0]!).getByText('O login no banco não foi concluído a tempo.')).toBeTruthy();
    expect(within(items[0]!).getByText(/agendada/)).toBeTruthy();
    expect(within(items[1]!).getByText('concluída')).toBeTruthy();
    expect(within(items[1]!).getByText(/3 arquivos baixados · 2 importados/)).toBeTruthy();
    expect(screen.getByText('Último resultado:')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Este computador' })).toBeNull();
  });

  it('sem execuções avisa', async () => {
    mount([]);
    expect(await screen.findByText('Nenhuma execução ainda.')).toBeTruthy();
  });

  it('no app do computador: pareia como desktop e entrega o token à ponte', async () => {
    const bridge = fakeBridge();
    const fetchMock = mount();
    const box = await screen.findByRole('group', { name: 'Este computador' });
    fireEvent.change(within(box).getByLabelText('Nome do computador'), { target: { value: 'Notebook' } });
    fireEvent.click(await within(box).findByRole('button', { name: 'Parear este computador' }));
    await waitFor(() => expect(bridge.pair).toHaveBeenCalledWith('t'.repeat(43)));
    const post = fetchMock.mock.calls.find(([u, i]) => u === '/api/devices' && i?.method === 'POST');
    expect(JSON.parse(String(post![1]!.body))).toEqual({ name: 'Notebook', kind: 'desktop' });
    expect(await within(box).findByText('Este computador está pareado.')).toBeTruthy();
  });

  it('pareado: abrir com o Windows liga e desliga pela ponte', async () => {
    let on = false;
    const bridge = fakeBridge(
      {
        getOpenAtLogin: vi.fn(async () => on),
        setOpenAtLogin: vi.fn(async (v: boolean) => {
          on = v;
        }),
      },
      true,
    );
    mount();
    const box = await screen.findByRole('group', { name: 'Este computador' });
    const toggle = (await within(box).findByRole('checkbox', {
      name: /Abrir com o Windows/,
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(bridge.setOpenAtLogin).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(
        (within(box).getByRole('checkbox', { name: /Abrir com o Windows/ }) as HTMLInputElement).checked,
      ).toBe(true),
    );
  });

  it('pareado: buscar agora, agendador e desparear', async () => {
    const bridge = fakeBridge({}, true);
    mount();
    const box = await screen.findByRole('group', { name: 'Este computador' });
    fireEvent.click(await within(box).findByRole('button', { name: 'Buscar no Itaú agora' }));
    await waitFor(() => expect(bridge.runNow).toHaveBeenCalled());

    const hour = within(box).getByLabelText('A partir de') as HTMLSelectElement;
    await waitFor(() => expect(hour.value).toBe('8'));
    fireEvent.change(hour, { target: { value: '19' } });
    await waitFor(() => expect(bridge.setSchedule).toHaveBeenCalledWith({ enabled: true, hour: 19 }));
    await waitFor(() => expect((within(box).getByRole('checkbox') as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(within(box).getByRole('checkbox'));
    await waitFor(() => expect(bridge.setSchedule).toHaveBeenLastCalledWith({ enabled: false, hour: 19 }));

    await waitFor(() =>
      expect(
        (within(box).getByRole('button', { name: 'Desparear este computador' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(within(box).getByRole('button', { name: 'Desparear este computador' }));
    await waitFor(() => expect(bridge.unpair).toHaveBeenCalled());
    expect(await within(box).findByRole('button', { name: 'Parear este computador' })).toBeTruthy();
  });

  it('sem o Edge, não deixa buscar e avisa', async () => {
    fakeBridge({ status: vi.fn(async () => ({ running: false, lastStatus: null, edgeFound: false })) }, true);
    mount();
    const box = await screen.findByRole('group', { name: 'Este computador' });
    expect(await within(box).findByText('Microsoft Edge não encontrado neste computador.')).toBeTruthy();
    expect(
      (within(box).getByRole('button', { name: 'Buscar no Itaú agora' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('cartão não achado no Itaú', () => {
  it('mostra o nome do cartão pelo final (principal ou de um plástico); a versão antiga mostra a contagem', async () => {
    const { cardNotFoundLabel } = await import('./Automation');
    const cards = [
      { name: 'Black Teste', last4Main: '8137', plastics: [{ last4: '1323' }] },
    ] as unknown as Parameters<typeof cardNotFoundLabel>[1];
    expect(cardNotFoundLabel('cartao_nao_achado_1323_4444', cards)).toBe(
      'Não achado no Itaú: Black Teste (final 1323), final 4444. Confira o final principal em Contas.',
    );
    expect(cardNotFoundLabel('cartao_nao_achado_1', cards)).toBe(
      '1 cartão não foi achado no Itaú: confira o final em Contas.',
    );
    expect(cardNotFoundLabel('opcao_0_de_3', cards)).toBeNull();
  });
});
