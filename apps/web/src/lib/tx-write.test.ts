// @vitest-environment jsdom
import type { TxDetail } from '@ped/shared';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { writeTx } from './tx-write';

const tx = { id: 't1', version: 1, categoryId: 'a', notes: null, deleted: false } as unknown as TxDetail;

/** Servidor de mentira com a concorrência por versão do app. */
function server(current: Partial<TxDetail>) {
  const state = { ...tx, ...current };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Response(JSON.stringify(state));
      const { version, ...values } = JSON.parse(init.body as string);
      if (version !== state.version)
        return new Response(JSON.stringify({ error: 'alterado em outro lugar' }), { status: 409 });
      Object.assign(state, values, { version: state.version + 1 });
      return new Response('{}');
    }),
  );
  return state;
}
const write = (body: Partial<TxDetail>) =>
  writeTx(new QueryClient(), tx, Object.keys(body) as (keyof TxDetail)[], (version) =>
    api('/api/x', { method: 'POST', body: { ...body, version } }),
  );
afterEach(() => vi.unstubAllGlobals());

describe('writeTx', () => {
  it('versão velha por causa de outra gravação: tenta de novo com a atual', async () => {
    const s = server({ version: 3, notes: 'outra gravação' });
    await write({ categoryId: 'b' });
    expect(s).toMatchObject({ categoryId: 'b', notes: 'outra gravação', version: 4 });
  });

  it('o mesmo campo mudou em outro lugar: continua sendo conflito', async () => {
    const s = server({ version: 3, categoryId: 'z' });
    await expect(write({ categoryId: 'b' })).rejects.toThrow('alterado em outro lugar');
    expect(s.categoryId).toBe('z');
  });

  it('gravações do mesmo lançamento entram em fila', async () => {
    server({});
    const order: string[] = [];
    let release!: () => void;
    const qc = new QueryClient();
    const first = writeTx(qc, tx, [], async () => {
      await new Promise<void>((r) => (release = r));
      order.push('primeira');
    });
    const second = writeTx(qc, tx, [], async () => void order.push('segunda'));
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(order).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['primeira', 'segunda']);
  });
});
