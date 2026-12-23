import { ulid } from '@ped/core';
import { openDb, schema, withActor, type Db } from '@ped/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { importInvestmentReturns, investmentReturns } from './investment-returns';

// Todos os valores são inventados.
const TEXT = [
  'Rentabilidade e saldo do mês vigente atualizados até 21/12/2026',
  'Mês\tAjustada\tEfetiva\tCDI\t% do CDI',
  'dezembro 2026\t0.50\t0.50\t0.80\t62.5',
  'novembro 2026\t0.90\t0.90\t01.00\t90',
  'Mês\tRendeu\tSaldo Bruto\tSaldo Líquido',
  'dezembro 2026\tR$ 1.500,00\tR$ 301.500,00\tR$ 290.000,00',
  'novembro 2026\tR$ 900,00\tR$ 100.900,00\tR$ 90.000,00',
].join('\n');

describe('histórico de rentabilidade do Itaú (#25)', () => {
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
          bankProductsJson: '["F"]',
        })
        .run();
    });
  });
  const position = (date: string, cents: number) =>
    withActor(db, 'device:t', (tx) => {
      tx.insert(schema.bankPositions)
        .values({
          id: ulid(),
          institution: 'itau',
          asOfDate: date,
          totalCents: cents,
          payloadJson: JSON.stringify([{ group: 'Fundos', product: 'F', cents }]),
        })
        .run();
    });

  it('importa, e importar de novo atualiza em vez de duplicar', () => {
    expect(importInvestmentReturns(db, { text: TEXT })).toMatchObject({ months: 2, created: 2, updated: 0 });
    expect(importInvestmentReturns(db, { text: TEXT })).toMatchObject({ created: 0, updated: 2 });
    const r = investmentReturns(db);
    expect(r.months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(r.months[1]).toMatchObject({ check: 'partial', partialUntil: '2026-12-21', pctOfCdi: 62.5 });
    expect(r.months[0]).toMatchObject({ partialUntil: null, yieldCents: 90_000, grossCents: 10_090_000 });
  });

  it('recusa texto sem tabela', () => {
    expect(() => importInvestmentReturns(db, { text: 'nada aqui' })).toThrow(/tabela de rentabilidade/);
  });

  it('confere o fechamento do mês com a leitura diária', () => {
    importInvestmentReturns(db, { text: TEXT });
    // Novembro oficial: R$ 900,00. Leituras 31/10 → 30/11 sem aporte.
    position('2026-10-31', 10_000_000);
    position('2026-11-30', 10_090_100);
    const nov = investmentReturns(db).months[0]!;
    expect(nov).toMatchObject({ estimatedYieldCents: 90_100, diffCents: 100, check: 'ok' });
  });

  it('aponta diferença grande e a falta de leitura', () => {
    importInvestmentReturns(db, { text: TEXT });
    expect(investmentReturns(db).months[0]).toMatchObject({ check: 'none', estimatedYieldCents: null });
    position('2026-10-31', 10_000_000);
    position('2026-11-30', 10_300_000);
    expect(investmentReturns(db).months[0]).toMatchObject({ check: 'diff', diffCents: 210_000 });
  });
});
