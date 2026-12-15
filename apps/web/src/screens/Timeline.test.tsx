import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimelineSheet, WhereWereYou } from './Timeline';

const EXTRA = { hasPlacesKey: false, placesNamed: 0, placesPending: 0, useInAi: false };
const EMPTY = { visits: 0, from: null, to: null, places: 0, named: 0, importedAt: null, ...EXTRA };
const SAVED = {
  visits: 2,
  from: '2026-03-03',
  to: '2026-03-04',
  places: 2,
  named: 0,
  importedAt: null,
  ...EXTRA,
  placesPending: 2,
};

function mount(ui: ReactNode, routes: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      const body = routes[`${init?.method ?? 'GET'} ${path}`];
      return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Linha do tempo', () => {
  it('lê o arquivo, mostra o resumo e só grava ao confirmar', async () => {
    const calls = mount(<TimelineSheet onClose={() => {}} />, {
      'GET /api/timeline': EMPTY,
      'POST /api/timeline/preview': { ...SAVED, token: 'tk', already: 0 },
      'POST /api/timeline/confirm': { added: 2, status: SAVED },
    });
    const input = await screen.findByLabelText('Arquivo da Linha do tempo (.json)');
    fireEvent.change(input, { target: { files: [new File(['[]'], 'Linha do Tempo.json')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Ler o arquivo' }));
    expect(await screen.findByText('2 visitas, de 03/03/2026 a 04/03/2026.')).toBeTruthy();
    expect(calls).not.toContain('POST /api/timeline/confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Gravar' }));
    expect(await screen.findByText('2 visitas novas gravadas.')).toBeTruthy();
    expect(calls).toContain('POST /api/timeline/confirm');
  });

  it('nome dos lugares: salva a chave, busca e liga o uso na IA', async () => {
    const withKey = { ...SAVED, hasPlacesKey: true };
    const calls = mount(<TimelineSheet onClose={() => {}} />, {
      'GET /api/timeline': SAVED,
      'PUT /api/timeline/places-key': withKey,
      'POST /api/timeline/places/fetch': {
        fetched: 1,
        notFound: 1,
        status: { ...withKey, placesNamed: 1, placesPending: 0 },
      },
      'PUT /api/timeline/settings': { ...withKey, useInAi: true },
    });
    const key = await screen.findByLabelText('Chave da Places API do Google');
    fireEvent.change(key, { target: { value: 'AIzaFAKE-CHAVE-DE-TESTE-0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar chave' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Buscar nomes (até 2)' }));
    expect(await screen.findByText('1 lugar ganhou nome. 1 o Google não achou.')).toBeTruthy();
    expect(calls).toContain('POST /api/timeline/places/fetch');
    fireEvent.click(screen.getByLabelText('Usar os lugares do dia nas sugestões da IA'));
    await waitFor(() => expect(calls).toContain('PUT /api/timeline/settings'));
  });

  it('no lançamento, as visitas do dia com link para o mapa; fora do período, nada', async () => {
    mount(<WhereWereYou day="2026-03-03" />, {
      'GET /api/timeline': SAVED,
      'GET /api/timeline/day/2026-03-03': [
        {
          id: 'v1',
          startTime: '2026-03-03T09:10:00.000-03:00',
          endTime: '2026-03-03T09:50:00.000-03:00',
          day: '2026-03-03',
          placeId: 'P1',
          semanticType: 'Unknown',
          name: null,
          address: null,
          kind: null,
          lat: -10.1,
          lng: -20.2,
        },
      ],
    });
    expect(await screen.findByText('09:10–09:50')).toBeTruthy();
    expect(screen.getByText('Lugar sem nome')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ver no mapa' }).getAttribute('href')).toContain(
      'query_place_id=P1',
    );
    cleanup();
    const calls = mount(<WhereWereYou day="2026-05-01" />, { 'GET /api/timeline': SAVED });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(['GET /api/timeline']);
  });
});
