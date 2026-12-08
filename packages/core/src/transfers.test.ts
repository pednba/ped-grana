import { describe, expect, it } from 'vitest';
import { pairTransfers, type TransferLeg } from './transfers';

const leg = (over: Partial<TransferLeg> & Pick<TransferLeg, 'id'>): TransferLeg => ({
  accountId: 'a1',
  ownerId: 'p1',
  direction: 'debit',
  amountCents: 10_000,
  date: '2026-11-02',
  known: false,
  ...over,
});

describe('pairTransfers', () => {
  it('pareia saída e entrada do mesmo valor em contas do mesmo titular', () => {
    const pairs = pairTransfers([
      leg({ id: 'o' }),
      leg({ id: 'i', accountId: 'a2', direction: 'credit', date: '2026-11-03' }),
    ]);
    expect(pairs).toEqual([{ outId: 'o', inId: 'i', sure: false }]);
  });

  it('confirma quando a contraparte é conhecida', () => {
    const pairs = pairTransfers([
      leg({ id: 'o', known: true }),
      leg({ id: 'i', accountId: 'a2', direction: 'credit' }),
    ]);
    expect(pairs[0]?.sure).toBe(true);
  });

  it('respeita conta, titular, valor e o limite de 2 dias úteis', () => {
    const o = leg({ id: 'o', date: '2026-11-06' }); // sexta
    const base = { direction: 'credit' as const, accountId: 'a2' };
    expect(pairTransfers([o, leg({ id: 'x', ...base, accountId: 'a1' })])).toEqual([]);
    expect(pairTransfers([o, leg({ id: 'x', ...base, ownerId: 'p2', date: '2026-11-06' })])).toEqual([]);
    expect(pairTransfers([o, leg({ id: 'x', ...base, amountCents: 10_001 })])).toEqual([]);
    // sexta → terça = 2 dias úteis; quarta = 3
    expect(pairTransfers([o, leg({ id: 'x', ...base, date: '2026-11-10' })])).toHaveLength(1);
    expect(pairTransfers([o, leg({ id: 'x', ...base, date: '2026-11-11' })])).toEqual([]);
    // titular desconhecido casa com qualquer um
    expect(pairTransfers([o, leg({ id: 'x', ...base, ownerId: null, date: '2026-11-06' })])).toHaveLength(1);
  });

  it('não pareia quando há ambiguidade ou o par foi recusado', () => {
    const o = leg({ id: 'o' });
    const i1 = leg({ id: 'i1', accountId: 'a2', direction: 'credit' });
    const i2 = leg({ id: 'i2', accountId: 'a3', direction: 'credit' });
    expect(pairTransfers([o, i1, i2])).toEqual([]);
    const o2 = leg({ id: 'o2', accountId: 'a3' });
    expect(pairTransfers([o, o2, i1])).toEqual([]);
    expect(pairTransfers([o, i1], new Set(['o|i1']))).toEqual([]);
  });
});
