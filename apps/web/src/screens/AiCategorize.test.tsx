import type { AiStatus, ReviewItem } from '@ped/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiCategorizeSheet, lastRunText } from './AiCategorize';
import { AiSuggestionActions } from './AiSuggestion';

const OFF: AiStatus = {
  enabled: false,
  threshold: '0.9',
  hasKey: false,
  model: 'claude-opus-5-5',
  pending: null,
  lastRun: null,
  lastError: null,
  month: '2026-12',
  monthCostUsd: 0,
  candidates: 2,
  openSuggestions: 0,
  preview: [{ descricao: 'PAG*CAFETERIAFLOR', valor: -23.5 }],
};

function mount(ui: ReactNode, status: AiStatus = OFF, next: AiStatus = OFF) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/ai'))
      return new Response(JSON.stringify(init?.method && init.method !== 'GET' ? next : status));
    return new Response(JSON.stringify({ changed: 1 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {ui}
    </QueryClientProvider>,
  );
  return fetchMock;
}
const bodyOf = (m: ReturnType<typeof mount>, url: string, method: string) => {
  const call = m.mock.calls.find(([u, i]) => u === url && i?.method === method);
  return call ? (JSON.parse(String(call[1]!.body ?? 'null')) as unknown) : undefined;
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('categorização por IA', () => {
  it('resumo do último lote', () => {
    const at = '2026-12-06T07:00:00.000Z';
    expect(lastRunText({ at, sent: 0, applied: 0, asked: 0, discarded: 0 })).toMatch(/nada sem categoria/);
    expect(lastRunText({ at, sent: 3, applied: 4, asked: 1, discarded: 1 })).toMatch(
      /3 estabelecimentos enviados · 4 lançamentos sugeridos · 1 para revisar · 1 descartado\.$/,
    );
  });

  it('desligada: mostra o que é enviado, pede a chave e só liga depois dela', async () => {
    const m = mount(<AiCategorizeSheet onClose={() => {}} />, OFF, { ...OFF, hasKey: true });
    const sent = await screen.findByRole('region', { name: 'O que é enviado' });
    expect(within(sent).getByText(/"descricao":"PAG\*CAFETERIAFLOR","valor":-23.5/)).toBeTruthy();
    expect(within(sent).getByText(/2 estabelecimentos sem categoria/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Categorizar com IA' }) as HTMLInputElement).disabled).toBe(
      true,
    );
    const save = screen.getByRole('button', { name: 'Salvar chave' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Chave da API da Anthropic'), { target: { value: 'abc' } });
    expect(save.disabled).toBe(true);
    const key = `sk-ant-api03-${'x'.repeat(30)}`;
    fireEvent.change(screen.getByLabelText('Chave da API da Anthropic'), { target: { value: key } });
    fireEvent.click(save);
    await waitFor(() => expect(bodyOf(m, '/api/ai/key', 'PUT')).toEqual({ apiKey: key }));
    expect(await screen.findByText(/Chave cadastrada/)).toBeTruthy();
  });

  it('ligada: troca o limite, mostra custo e lote pendente e busca o resultado', async () => {
    const on: AiStatus = {
      ...OFF,
      enabled: true,
      hasKey: true,
      monthCostUsd: 0.4321,
      pending: { batchId: 'b1', submittedAt: '2026-12-06T07:00:00.000Z', count: 5 },
      lastError: 'limite de uso da API atingido; tento de novo mais tarde',
    };
    const m = mount(<AiCategorizeSheet onClose={() => {}} />, on, on);
    expect(await screen.findByText('US$ 0,43')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/com 5 estabelecimentos, aguardando/);
    expect(screen.getByText(/Último erro: limite de uso/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Sempre me perguntar' }));
    await waitFor(() => expect(bodyOf(m, '/api/ai', 'PATCH')).toEqual({ threshold: 'always' }));
    fireEvent.click(screen.getByRole('button', { name: 'Buscar resultado agora' }));
    await waitFor(() =>
      expect(m).toHaveBeenCalledWith('/api/ai/run', expect.objectContaining({ method: 'POST' })),
    );
  });

  it('na revisão, aceitar a sugestão da IA manda a decisão', async () => {
    const item = {
      id: 'r9',
      reason: 'ai_category_suggestion',
      status: 'open',
      version: 2,
      createdAt: '2026-12-06T07:00:00.000Z',
      detail: {
        categoryId: 'c1',
        categoryName: 'Saúde › Farmácia',
        confidence: 0.62,
        suggestionIds: ['s1'],
        count: 3,
      },
      transaction: null,
      statementId: null,
      accountId: null,
      card: null,
    } as unknown as ReviewItem;
    const m = mount(<AiSuggestionActions item={item} />);
    const g = screen.getByRole('group', { name: 'Sugestão da IA' });
    expect(within(g).getByText('Saúde › Farmácia')).toBeTruthy();
    expect(within(g).getByText(/62% de confiança · vale para os 3 lançamentos/)).toBeTruthy();
    fireEvent.click(within(g).getByRole('button', { name: 'Aceitar' }));
    await waitFor(() =>
      expect(bodyOf(m, '/api/reviews/r9/ai-category', 'POST')).toEqual({ version: 2, accept: true }),
    );
  });
});
