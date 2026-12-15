import type { CategoryTree } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CategoryQuickAdd, parentOf } from './CategoryQuickAdd';

const TREE: CategoryTree[] = [
  { id: 'c1', name: 'Casa', version: 1, children: [{ id: 'c1a', name: 'Luz', version: 1 }] },
  { id: 'c2', name: 'Lazer', version: 1, children: [] },
] as never;

describe('CategoryQuickAdd', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mãe sugerida é a da categoria escolhida', () => {
    expect(parentOf(TREE, 'c1a')).toBe('c1');
    expect(parentOf(TREE, 'c2')).toBe('c2');
    expect(parentOf(TREE, null)).toBe('');
  });

  it('cria subcategoria e devolve o id para o campo', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'novo' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CategoryQuickAdd tree={TREE} current="c1a" onCreated={onCreated} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Nova categoria/ }));
    expect((screen.getByLabelText('Dentro de') as HTMLSelectElement).value).toBe('c1');
    fireEvent.change(screen.getByLabelText('Nome da nova categoria'), { target: { value: ' Água ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar e usar' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('novo'));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/categories');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'Água', parentId: 'c1' });
    expect(screen.queryByLabelText('Nome da nova categoria')).toBeNull();
  });

  it('sem nome, avisa e não chama o servidor', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CategoryQuickAdd tree={TREE} onCreated={() => {}} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Nova categoria/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Criar e usar' }));
    expect(screen.getByText('Dê um nome à categoria.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
