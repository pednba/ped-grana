import { openDb, schema, withActor, type Db } from '@ped/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildDashboard } from './dashboard';
import { buildReport } from './reports';

const t = schema.transactions;
let db: Db;
let n = 0;

function add(date: string, amountCents: number, extra: Partial<typeof t.$inferInsert> = {}): string {
  const id = `T${String(++n).padStart(4, '0')}`;
  withActor(db, 'import:B1', (tx) =>
    tx
      .insert(t)
      .values({
        id,
        kind: 'purchase',
        direction: 'debit',
        amountCents,
        purchaseDate: date,
        competenceDate: date,
        descriptionRaw: 'COMPRA',
        cardId: 'C1',
        personId: 'P1',
        treatment: 'personal',
        ...extra,
      })
      .run(),
  );
  return id;
}

beforeEach(() => {
  n = 0;
  db = openDb({ path: ':memory:' });
  withActor(db, 'user', (tx) => {
    tx.insert(schema.people).values({ id: 'P1', name: 'Titular Exemplo', role: 'holder' }).run();
    tx.insert(schema.people).values({ id: 'P2', name: 'Dependente Exemplo', role: 'dependent' }).run();
    tx.insert(schema.people).values({ id: 'P3', name: 'Terceiro Exemplo', role: 'third_party' }).run();
    tx.insert(schema.institutions).values({ id: 'I1', name: 'Banco Teste', kind: 'bank' }).run();
    tx.insert(schema.accounts)
      .values({ id: 'A1', institutionId: 'I1', name: 'Conta', kind: 'checking' })
      .run();
    tx.insert(schema.accounts)
      .values({ id: 'A2', institutionId: 'I1', name: 'Oculta', kind: 'checking', showOnHome: false })
      .run();
    tx.insert(schema.accounts)
      .values({ id: 'A3', institutionId: 'I1', name: 'Investimento', kind: 'investment' })
      .run();
    tx.insert(schema.cards)
      .values({
        id: 'C1',
        name: 'Cartão',
        institutionId: 'I1',
        last4Main: '0000',
        closingDaysBeforeDue: 7,
        dueDay: 10,
      })
      .run();
    tx.insert(schema.categories).values({ id: 'ALIM', name: 'Alimentação' }).run();
    tx.insert(schema.categories).values({ id: 'MERC', name: 'Mercado', parentId: 'ALIM' }).run();
    tx.insert(schema.categories).values({ id: 'LAZER', name: 'Lazer' }).run();
    tx.insert(schema.merchants).values({ id: 'M1', name: 'Mercado Exemplo' }).run();
    tx.insert(schema.merchants).values({ id: 'M2', name: 'Cinema Exemplo' }).run();
  });
});

function seed() {
  // Out: 3 compras no mercado (subcategoria soma no pai), 1 cinema e um estorno.
  add('2026-10-03', 10000, { categoryId: 'MERC', merchantId: 'M1' });
  add('2026-10-15', 5000, { categoryId: 'MERC', merchantId: 'M1' });
  add('2026-10-20', 4000, { categoryId: 'LAZER', merchantId: 'M2' });
  add('2026-10-22', 1000, { categoryId: 'LAZER', merchantId: 'M2', direction: 'credit', kind: 'refund' });
  // Nov: dependente, sem categoria, terceiro e coisas que nunca são despesa.
  add('2026-11-05', 20000, { categoryId: 'MERC', merchantId: 'M1' });
  add('2026-11-06', 3000, { categoryId: 'LAZER', personId: 'P2', treatment: 'dependent' });
  add('2026-11-07', 2500);
  add('2026-11-08', 7000, { personId: 'P3', treatment: 'third_party', merchantId: 'M2' });
  add('2026-11-09', 90000, { kind: 'card_payment', treatment: 'personal' });
  add('2026-11-10', 50000, { cardId: null, accountId: 'A2', kind: 'debit' });
  add('2026-11-11', 40000, { cardId: null, accountId: 'A3', kind: 'debit' });
  add('2026-11-12', 8000, { treatment: 'transfer', cardId: null, accountId: 'A1', kind: 'pix_out' });
  add('2026-11-13', 6000, { treatment: 'excluded' });
}

describe('buildReport', () => {
  it('categoria × mês, média e desvio com os critérios do Início', () => {
    seed();
    const r = buildReport(db, { from: '2026-10', to: '2026-11' });
    expect(r.months).toEqual(['2026-10', '2026-11']);
    const byId = Object.fromEntries(r.categories.map((c) => [String(c.categoryId), c]));
    expect(byId.ALIM).toMatchObject({
      name: 'Alimentação',
      months: [15000, 20000],
      totalCents: 35000,
      averageCents: 15000,
      currentCents: 20000,
      deviationCents: 5000,
    });
    expect(byId.ALIM!.deviationPct).toBeCloseTo(1 / 3);
    expect(byId.LAZER!.months).toEqual([3000, 3000]);
    expect(byId.null).toMatchObject({ name: null, months: [0, 2500] });
    expect(r.monthTotals).toEqual([18000, 25500]);
    expect(r.baseMonths).toEqual(['2026-10']);
    expect(r).toMatchObject({ averageCents: 18000, currentCents: 25500, totalCents: 43500 });
    // Bate com o Início (Todos = pessoal + dependente).
    for (const [i, m] of r.months.entries())
      expect(buildDashboard(db, { from: m, to: m, person: 'all' }).spending.totalCents).toBe(
        r.monthTotals[i],
      );
  });

  it('maiores estabelecimentos, tratamento e pessoa', () => {
    seed();
    const r = buildReport(db, { from: '2026-10', to: '2026-11' });
    expect(r.merchants.slice(0, 2)).toEqual([
      { key: 'm:M1', name: 'Mercado Exemplo', count: 3, totalCents: 35000 },
      { key: 'd:COMPRA', name: 'COMPRA', count: 2, totalCents: 5500 },
    ]);
    // O cinema: 4000 − 1000 de estorno; a compra de terceiro não entra.
    expect(r.merchants.find((m) => m.key === 'm:M2')).toMatchObject({ count: 1, totalCents: 3000 });
    expect(r.byTreatment).toEqual([
      { treatment: 'personal', totalCents: 40500, count: 6 },
      { treatment: 'dependent', totalCents: 3000, count: 1 },
      { treatment: 'others', totalCents: 7000, count: 1 },
    ]);
    expect(r.byPerson.map((p) => [p.name, p.personalCents, p.dependentCents, p.othersCents])).toEqual([
      ['Titular Exemplo', 40500, 0, 0],
      ['Terceiro Exemplo', 0, 0, 7000],
      ['Dependente Exemplo', 0, 3000, 0],
    ]);
  });

  it('filtra pela pessoa, limita a 12 meses e usa os 3 anteriores quando o período é um mês só', () => {
    seed();
    const dep = buildReport(db, { from: '2026-11', to: '2026-11', personId: 'P2' });
    expect(dep.totalCents).toBe(3000);
    expect(dep.byPerson).toHaveLength(1);
    // Sem gasto dela antes: sem meses de comparação.
    expect(dep.baseMonths).toEqual([]);
    expect(dep.categories[0]!.deviationPct).toBeNull();

    const one = buildReport(db, { from: '2026-11', to: '2026-11' });
    // Os 3 meses antes de novembro, desde o primeiro gasto (outubro).
    expect(one.baseMonths).toEqual(['2026-10']);
    expect(one.averageCents).toBe(18000);

    const long = buildReport(db, { from: '2024-01', to: '2026-11' });
    expect(long.months).toHaveLength(12);
    expect(long.from).toBe('2025-12');
    expect(() => buildReport(db, { from: '2026-12', to: '2026-11' })).toThrow();
  });
});
