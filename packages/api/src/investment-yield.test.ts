import { ulid } from '@ped/core';
import { openDb, schema, withActor, type Db } from '@ped/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { investmentYield } from './investment-yield';

describe('rendimento dos investimentos (#22)', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb({ path: ':memory:' });
    withActor(db, 'user', (tx) => {
      tx.insert(schema.institutions).values({ id: 'I1', name: 'Itaú', code: '341', kind: 'bank' }).run();
      tx.insert(schema.accounts)
        .values({
          id: 'INV',
          institutionId: 'I1',
          name: 'Fundos',
          kind: 'investment',
          bankProductsJson: JSON.stringify(['Fundo X']),
        })
        .run();
      tx.insert(schema.accounts)
        .values({ id: 'CC', institutionId: 'I1', name: 'Corrente', kind: 'checking' })
        .run();
    });
  });

  const position = (date: string, fundo: number, cdb: number) =>
    withActor(db, 'device:t', (tx) => {
      const positions = [
        { group: 'Fundos de Investimento', product: 'Fundo X', cents: fundo },
        { group: 'CDB', product: 'CDB Y', cents: cdb },
      ];
      tx.insert(schema.bankPositions)
        .values({
          id: ulid(),
          institution: 'itau',
          asOfDate: date,
          totalCents: fundo + cdb,
          payloadJson: JSON.stringify(positions),
        })
        .run();
    });
  const aporte = (date: string, cents: number, direction: 'debit' | 'credit' = 'debit') =>
    withActor(db, 'user', (tx) => {
      tx.insert(schema.transactions)
        .values({
          id: ulid(),
          kind: direction === 'debit' ? 'investment_contribution' : 'investment_redemption',
          direction,
          amountCents: cents,
          postingDate: date,
          competenceDate: date,
          accountId: 'CC',
          descriptionRaw: 'aplicação',
          treatment: 'investment',
        })
        .run();
    });

  it('sem leitura, não há nada para mostrar', () => {
    const y = investmentYield(db);
    expect(y.asOfDate).toBeNull();
    expect(y.groups).toEqual([]);
    expect(y.series).toEqual([]);
  });

  it('rendimento é a variação menos o aporte; por aplicação, só a variação', () => {
    position('2026-11-30', 100_000, 50_000);
    aporte('2026-12-10', 10_000);
    position('2026-12-20', 101_000, 60_500);
    const y = investmentYield(db);
    expect(y.asOfDate).toBe('2026-12-20');
    expect(y.totalCents).toBe(161_500);
    expect(y.month).toMatchObject({
      fromDate: '2026-11-30',
      startCents: 150_000,
      flowCents: 10_000,
      yieldCents: 1_500,
      shortHistory: false,
    });
    expect(y.month!.yieldPct).toBeCloseTo(1, 5);
    // 12 meses: o histórico é de 1 mês; começa na primeira leitura e avisa.
    expect(y.year).toMatchObject({ fromDate: '2026-11-30', shortHistory: true, yieldCents: 1_500 });
    const cdb = y.groups.flatMap((g) => g.items).find((i) => i.product === 'CDB Y')!;
    expect(cdb.month).toMatchObject({ startCents: 50_000, changeCents: 10_500 });
    const fundo = y.groups.flatMap((g) => g.items).find((i) => i.product === 'Fundo X')!;
    expect(fundo.accountId).toBe('INV');
    expect(fundo.month.changeCents).toBe(1_000);
    expect(fundo.month.changePct).toBeCloseTo(1, 5);
    expect(y.groups.map((g) => g.group)).toEqual(['Fundos de Investimento', 'CDB']);
    expect(y.series).toEqual([
      { month: '2026-11', totalCents: 150_000, contributedCents: 150_000, yieldCents: 0 },
      { month: '2026-12', totalCents: 161_500, contributedCents: 160_000, yieldCents: 1_500 },
    ]);
  });

  it('resgate entra com sinal negativo no fluxo', () => {
    position('2026-11-30', 100_000, 50_000);
    aporte('2026-12-05', 20_000, 'credit');
    position('2026-12-20', 80_500, 50_500);
    const y = investmentYield(db);
    // 131.000 − 150.000 = −19.000; o resgate de 20.000 saiu do total, então rendeu 1.000.
    expect(y.month).toMatchObject({ flowCents: -20_000, yieldCents: 1_000 });
  });

  it('um aporte antes da primeira leitura não entra', () => {
    aporte('2026-10-01', 99_000);
    position('2026-11-30', 100_000, 50_000);
    position('2026-12-20', 100_000, 50_000);
    expect(investmentYield(db).since).toMatchObject({ flowCents: 0, yieldCents: 0, shortHistory: false });
  });
});
