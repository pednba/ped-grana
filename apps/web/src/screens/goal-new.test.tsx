import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewGoalSheet } from './Goals';

const TREE = [
  {
    id: 'alim',
    name: 'Alimentação',
    children: [
      { id: 'merc', name: 'Mercado' },
      { id: 'rest', name: 'Restaurante' },
      { id: 'pad', name: 'Padaria' },
    ],
  },
];

function setup() {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/categories') return new Response(JSON.stringify(TREE));
    if (url === '/api/goals' && init?.method === 'POST') return new Response(JSON.stringify({ id: 'g1' }));
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewGoalSheet recent={[]} onClose={() => {}} />
    </QueryClientProvider>,
  );
  const posted = () => {
    const c = fetchMock.mock.calls.find((x) => x[0] === '/api/goals' && x[1]?.method === 'POST');
    return c ? (JSON.parse(String(c[1]!.body)) as { categoryIds: string[] }) : null;
  };
  return { posted };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Nova meta: categorias e subcategorias', () => {
  it('com a categoria marcada, tocar numa subcategoria tira só ela; marcar todas volta à categoria', async () => {
    const { posted } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Alimentação' }));
    const sub = (n: string) => screen.getByRole('button', { name: n });
    expect(sub('Mercado').getAttribute('aria-pressed')).toBe('true');
    expect((sub('Mercado') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(sub('Padaria'));
    expect(sub('Padaria').getAttribute('aria-pressed')).toBe('false');
    expect(sub('Mercado').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Alimentação' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.change(screen.getByLabelText('Limite por ciclo (R$)'), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar meta' }));
    await waitFor(() => expect(posted()).not.toBeNull());
    expect(posted()!.categoryIds.sort()).toEqual(['merc', 'rest']);
  });

  it('subcategorias uma a uma: marcar todas vira a categoria inteira', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Alimentação' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alimentação' }));
    const sub = (n: string) => screen.getByRole('button', { name: n });
    expect(sub('Mercado').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(sub('Mercado'));
    fireEvent.click(sub('Restaurante'));
    expect(screen.getByRole('button', { name: 'Alimentação' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(sub('Padaria'));
    expect(screen.getByRole('button', { name: 'Alimentação' }).getAttribute('aria-pressed')).toBe('true');
  });
});
