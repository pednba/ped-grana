import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoalsSignal } from './Goals';

function setup(goals: { kind: string; state: string }[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ goals, archived: [] }))),
  );
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <GoalsSignal />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('sinaleira no ícone de Metas', () => {
  it('vermelha com a contagem quando alguma estourou; receitas não contam', async () => {
    setup([
      { kind: 'category', state: 'over' },
      { kind: 'category', state: 'attention' },
      { kind: 'total', state: 'ok' },
      { kind: 'income', state: 'attention' },
    ]);
    const dot = await screen.findByRole('img', { name: '1 meta estourou, 1 meta em atenção' });
    expect(dot.textContent).toBe('2');
    expect(dot.className).toContain('bg-desp');
  });

  it('amarela só com atenção; nada quando todas estão no ritmo', async () => {
    setup([{ kind: 'category', state: 'attention' }]);
    expect((await screen.findByRole('img', { name: '1 meta em atenção' })).className).toContain('bg-warn');
    cleanup();
    const { container } = setup([
      { kind: 'category', state: 'ok' },
      { kind: 'total', state: 'met' },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
