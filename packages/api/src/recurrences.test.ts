import { openDb, schema, withActor, type Db } from '@ped/db';
import { CSRF_HEADER, type RecurrenceList, type TxPage } from '@ped/shared';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it } from 'vitest';
import { installErrorHandler } from './errors';
import { listRecurrences, registerRecurrences, syncRecurrences } from './recurrences';
import { registerTransactions } from './transactions';

const t = schema.transactions;
const TODAY = '2026-12-08';
let db: Db;
let n = 0;

function add(
  date: string,
  amountCents: number,
  merchantId: string | null,
  extra: Partial<typeof t.$inferInsert> = {},
): string {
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
        descriptionRaw: merchantId ? `COMPRA ${merchantId}` : 'DEBITO AUTOMATICO LUZ',
        merchantId,
        cardId: 'C1',
        treatment: 'personal',
        ...extra,
      })
      .run(),
  );
  return id;
}
const recOf = (id: string) => db.select({ r: t.recurrenceId }).from(t).where(eq(t.id, id)).get()!.r;
const all = () => listRecurrences(db, TODAY).items;

beforeEach(() => {
  n = 0;
  db = openDb({ path: ':memory:' });
  withActor(db, 'user', (tx) => {
    tx.insert(schema.institutions).values({ id: 'I1', name: 'Banco Teste', kind: 'bank' }).run();
    tx.insert(schema.accounts)
      .values({ id: 'A1', institutionId: 'I1', name: 'Conta Teste', kind: 'checking' })
      .run();
    tx.insert(schema.cards)
      .values({
        id: 'C1',
        name: 'Cartão Teste',
        institutionId: 'I1',
        last4Main: '0000',
        closingDaysBeforeDue: 7,
        dueDay: 10,
      })
      .run();
    for (const [id, name] of [
      ['STREAM', 'Streaming Exemplo'],
      ['MERCADO', 'Mercado Exemplo'],
      ['ACADEMIA', 'Academia Exemplo'],
      ['DOMINIO', 'Domínio Exemplo'],
      ['LOJA', 'Loja Exemplo'],
    ] as const)
      tx.insert(schema.merchants).values({ id, name }).run();
  });
});

describe('detecção', () => {
  it('sugere a mensal com 3 cobranças parecidas, liga os lançamentos e prevê a próxima', () => {
    const ids = [
      add('2026-09-05', 3990, 'STREAM'),
      add('2026-10-05', 3990, 'STREAM'),
      add('2026-11-04', 4190, 'STREAM'),
    ];
    // Compra avulsa no mesmo estabelecimento com valor muito diferente não entra.
    const avulsa = add('2026-10-20', 25000, 'STREAM');
    expect(syncRecurrences(db, TODAY)).toEqual({ created: 1, linked: 3 });
    const [r] = all();
    expect(r).toMatchObject({
      name: 'Streaming Exemplo',
      cadence: 'monthly',
      status: 'suggested',
      source: 'detected',
      amountCents: 3990,
      lastDate: '2026-11-04',
      nextDate: '2026-12-04',
      occurrences: 3,
      where: 'Cartão Teste',
      alerts: [],
    });
    for (const id of ids) expect(recOf(id)).toBe(r!.id);
    expect(recOf(avulsa)).toBeNull();
    // Idempotente.
    expect(syncRecurrences(db, TODAY)).toEqual({ created: 0, linked: 0 });
  });

  it('não sugere com 2 mensais, valores fora de 15%, intervalos irregulares, parcelas ou série antiga', () => {
    add('2026-10-05', 3990, 'STREAM');
    add('2026-11-05', 3990, 'STREAM');
    add('2026-09-01', 10000, 'MERCADO');
    add('2026-10-01', 13000, 'MERCADO');
    add('2026-11-01', 10000, 'MERCADO');
    add('2026-09-01', 5000, 'LOJA');
    add('2026-09-20', 5000, 'LOJA');
    add('2026-11-15', 5000, 'LOJA');
    for (const d of ['2026-09-10', '2026-10-10', '2026-11-10'])
      add(d, 20000, 'ACADEMIA', { kind: 'installment', installmentNumber: 1, installmentTotal: 3 });
    for (const d of ['2025-01-03', '2025-02-03', '2025-03-03']) add(d, 7000, 'DOMINIO');
    expect(syncRecurrences(db, TODAY).created).toBe(0);
  });

  it('reconhece semanal, anual com 2 ocorrências e débito em conta sem estabelecimento', () => {
    for (const d of ['2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01']) add(d, 6000, 'ACADEMIA');
    add('2025-12-01', 9900, 'DOMINIO');
    add('2026-11-28', 10500, 'DOMINIO');
    for (const d of ['2026-09-15', '2026-10-15', '2026-11-16'])
      add(d, 18000, null, { kind: 'debit', cardId: null, accountId: 'A1' });
    expect(syncRecurrences(db, TODAY).created).toBe(3);
    const byName = Object.fromEntries(all().map((r) => [r.name, r]));
    expect(byName['Academia Exemplo']).toMatchObject({ cadence: 'weekly', nextDate: '2026-12-08' });
    expect(byName['Domínio Exemplo']).toMatchObject({ cadence: 'yearly', nextDate: '2027-11-28' });
    expect(byName['DEBITO AUTOMATICO LUZ']).toMatchObject({ cadence: 'monthly', where: 'Conta Teste' });
  });
});

describe('acompanhamento', () => {
  it('liga a cobrança nova, atualiza datas e acende "mudou" e "não veio"', () => {
    for (const d of ['2026-07-05', '2026-08-05', '2026-09-05']) add(d, 3990, 'STREAM');
    syncRecurrences(db, '2026-09-10');
    const id = all()[0]!.id;
    withActor(db, 'user', (tx) =>
      tx.update(schema.recurrences).set({ status: 'active' }).where(eq(schema.recurrences.id, id)).run(),
    );
    // Reajuste: 30% a mais; entra na recorrência e acende o aviso.
    const nova = add('2026-10-06', 5190, 'STREAM');
    expect(syncRecurrences(db, '2026-10-10').linked).toBe(1);
    expect(recOf(nova)).toBe(id);
    let r = listRecurrences(db, '2026-10-10').items[0]!;
    expect(r).toMatchObject({ lastDate: '2026-10-06', nextDate: '2026-11-06', lastAmountCents: 5190 });
    expect(r.alerts).toEqual(['changed']);
    // Passou da próxima data + 7 dias sem cobrança.
    r = listRecurrences(db, '2026-11-20').items[0]!;
    expect(r.alerts).toEqual(['late', 'changed']);
    // Mês sem cobrança e a seguinte chega dois meses depois: ainda é a mesma.
    add('2026-12-06', 5190, 'STREAM');
    syncRecurrences(db, '2026-12-08');
    r = listRecurrences(db, '2026-12-08').items[0]!;
    expect(r).toMatchObject({ lastDate: '2026-12-06', amountCents: 5190, occurrences: 5, alerts: [] });
  });

  it('a ignorada não volta nem recebe cobranças; a encerrada para de receber', () => {
    for (const d of ['2026-08-05', '2026-09-05', '2026-10-05']) add(d, 3990, 'STREAM');
    for (const d of ['2026-08-10', '2026-09-10', '2026-10-10']) add(d, 12000, 'ACADEMIA');
    syncRecurrences(db, '2026-10-12');
    const [a, b] = all();
    withActor(db, 'user', (tx) => {
      tx.update(schema.recurrences).set({ status: 'ignored' }).where(eq(schema.recurrences.id, a!.id)).run();
      tx.update(schema.recurrences).set({ status: 'ended' }).where(eq(schema.recurrences.id, b!.id)).run();
    });
    const n1 = add('2026-11-05', 3990, 'STREAM');
    const n2 = add('2026-11-10', 12000, 'ACADEMIA');
    expect(syncRecurrences(db, '2026-11-12')).toEqual({ created: 0, linked: 0 });
    expect(recOf(n1)).toBeNull();
    expect(recOf(n2)).toBeNull();
    expect(all()).toHaveLength(2);
  });
});

describe('rotas', () => {
  let app: FastifyInstance;
  const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1' } });
    return { status: res.statusCode, body: res.json() };
  };
  beforeEach(async () => {
    app = Fastify();
    installErrorHandler(app);
    registerRecurrences(
      app,
      () => db,
      async () => {},
    );
    registerTransactions(
      app,
      () => db,
      async () => {},
    );
    await app.ready();
  });

  it('confirma, renomeia, encerra com versão e registra o ator na auditoria', async () => {
    const tx = ['2026-09-05', '2026-10-05', '2026-11-05'].map((d) => add(d, 3990, 'STREAM'));
    syncRecurrences(db, TODAY);
    let list = (await call('GET', '/api/recurrences')).body as RecurrenceList;
    const r = list.items[0]!;
    expect(list.monthlyActiveCents).toBe(0);
    // Sugerida ainda não marca o lançamento como recorrente.
    let page = (await call('GET', '/api/transactions?limit=10')).body as TxPage;
    expect(page.items.find((i) => i.id === tx[2])!.recurrenceId).toBeNull();

    expect(
      (
        await call('PATCH', `/api/recurrences/${r.id}`, {
          version: r.version,
          action: 'confirm',
          name: 'Streaming',
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('PATCH', `/api/recurrences/${r.id}`, { version: r.version, action: 'end' })).status,
    ).toBe(409);
    list = (await call('GET', '/api/recurrences')).body as RecurrenceList;
    expect(list.items[0]).toMatchObject({ name: 'Streaming', status: 'active', version: r.version + 1 });
    expect(list.monthlyActiveCents).toBe(3990);
    page = (await call('GET', '/api/transactions?limit=10')).body as TxPage;
    expect(page.items.find((i) => i.id === tx[2])!.recurrenceId).toBe(r.id);

    const audit = db
      .select({ actor: schema.auditLog.actor })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entity, 'recurrences'))
      .all()
      .map((a) => a.actor);
    expect(audit).toEqual(['system:recurrence', 'user']);
  });

  it('marca a partir de um lançamento, com as cobranças anteriores parecidas', async () => {
    const old = add('2026-10-10', 15000, 'ACADEMIA');
    const other = add('2026-10-20', 60000, 'ACADEMIA');
    const self = add('2026-11-10', 15500, 'ACADEMIA');
    const res = await call('POST', '/api/recurrences', { transactionId: self });
    expect(res.status).toBe(200);
    const r = all()[0]!;
    expect(r).toMatchObject({
      id: res.body.id,
      name: 'Academia Exemplo',
      status: 'active',
      source: 'user',
      cadence: 'monthly',
      lastDate: '2026-11-10',
      nextDate: '2026-12-10',
      occurrences: 2,
    });
    expect(recOf(old)).toBe(r.id);
    expect(recOf(other)).toBeNull();
    expect((await call('POST', '/api/recurrences', { transactionId: 'NADA' })).status).toBe(404);
    // Marcar de novo reaproveita a mesma.
    expect((await call('POST', '/api/recurrences', { transactionId: old })).body.id).toBe(r.id);
  });
});
