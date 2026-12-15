import type { NotificationList } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationBell, NotificationsSheet } from './Notifications';

const data: NotificationList = {
  unread: 1,
  items: [
    {
      key: 'late_fee:review_queue:r1',
      kind: 'late_fee',
      title: 'Encargos na fatura Mar/26 · Itaú Black',
      detail: 'R$ 5,00 de juros, multa ou IOF por atraso',
      at: '2026-03-10T00:00:00.000Z',
      read: false,
      target: { screen: 'bills', cardId: 'c1' },
    },
    {
      key: 'review:review_reason:incoming_pix',
      kind: 'review',
      title: 'Pix recebido',
      detail: '2 itens para revisar',
      at: '2026-03-01T00:00:00.000Z',
      read: true,
      target: { screen: 'review', reason: 'incoming_pix' },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('sino de notificações', () => {
  it('conta as não lidas; tocar no item marca como lido e navega', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(data)));
    vi.stubGlobal('fetch', fetchMock);
    const onGo = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NotificationBell onOpen={() => {}} />
        <NotificationsSheet onClose={() => {}} onGo={onGo} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Notificações: 1 não lida' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Encargos na fatura Mar\/26/ }));
    expect(onGo).toHaveBeenCalledWith({ screen: 'bills', cardId: 'c1' });
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => c[0] === '/api/notifications/read');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ keys: ['late_fee:review_queue:r1'] });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Marcar todas como lidas' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((c) => c[0] === '/api/notifications/read' && c[1]?.body === '{}'),
      ).toBe(true),
    );
  });
});
