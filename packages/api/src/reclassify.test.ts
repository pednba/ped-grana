import { openDb, schema, withActor, type Db } from '@ped/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { reclassifyBankMemos, reclassifyFeeCardPayments } from './reclassify';
import { pairOwnTransfers } from './transfer-pairing';

const t = schema.transactions;
let db: Db;
let n = 0;

function add(description: string, direction: 'debit' | 'credit', extra: Partial<typeof t.$inferInsert> = {}) {
  const id = `T${++n}`;
  withActor(db, 'import:B1', (tx) =>
    tx
      .insert(t)
      .values({
        id,
        kind: direction === 'debit' ? 'debit' : 'other',
        direction,
        amountCents: 10_000,
        competenceDate: '2026-12-01',
        descriptionRaw: description,
        accountId: 'A1',
        importBatchId: 'B1',
        treatment: direction === 'debit' ? 'personal' : 'income',
        ...extra,
      })
      .run(),
  );
  return id;
}
const get = (id: string) => db.select().from(t).where(eq(t.id, id)).get()!;

beforeEach(() => {
  db = openDb({ path: ':memory:' });
  withActor(db, 'user', (tx) => {
    tx.insert(schema.people).values({ id: 'P1', name: 'Maria Exemplo Silva', role: 'holder' }).run();
    tx.insert(schema.institutions).values({ id: 'I1', name: 'Nubank', kind: 'bank' }).run();
    tx.insert(schema.accounts)
      .values({ id: 'A1', institutionId: 'I1', name: 'NuConta', kind: 'checking', ownerPersonId: 'P1' })
      .run();
    tx.insert(schema.importBatches).values({ id: 'B1', source: 'ofx', status: 'committed' }).run();
  });
});

describe('reclassifyBankMemos', () => {
  it('reconhece os textos da NuConta importados antes do classificador saber deles', () => {
    const pix = add(
      'Transferência enviada pelo Pix - Maria Exemplo Silva - •••.123.456-•• - BANCO X',
      'debit',
    );
    const rdb = add('Aplicação RDB', 'debit');
    const other = add('Transferência enviada pelo Pix - Outra Pessoa - •••.111.222-••', 'debit');
    const mine = add('Aplicação RDB', 'debit', {
      treatment: 'dependent',
      treatmentSource: 'user',
      treatmentLocked: true,
    });

    expect(reclassifyBankMemos(db)).toBe(3);
    expect(get(rdb)).toMatchObject({ kind: 'investment_contribution', treatment: 'investment' });
    expect(get(pix)).toMatchObject({ kind: 'pix_out', counterparty: 'Maria Exemplo Silva' });
    expect(get(other)).toMatchObject({
      kind: 'pix_out',
      counterparty: 'Outra Pessoa',
      treatment: 'personal',
    });
    // O que o usuário decidiu fica.
    expect(get(mine)).toMatchObject({ kind: 'debit', treatment: 'dependent' });

    // Com a contraparte, o Pix para o próprio titular vira transferência.
    pairOwnTransfers(db);
    expect(get(pix).treatment).toBe('transfer');
    expect(get(other).treatment).toBe('personal');

    // Rastreável: a mudança fica no histórico pelo ator do sistema; e não repete.
    const audit = db.$client
      .prepare(`SELECT actor FROM audit_log WHERE entity_id = ? AND action = 'update'`)
      .all(rdb) as { actor: string }[];
    expect(audit.map((a) => a.actor)).toContain('system');
    expect(reclassifyBankMemos(db)).toBe(0);
  });
});

describe('reclassifyFeeCardPayments', () => {
  it('débito automático da fatura que entrou como tarifa vira pagamento da fatura de mesmo valor', () => {
    withActor(db, 'user', (tx) => {
      const card = { institutionId: 'I1', dueDay: 5, closingDaysBeforeDue: 7 };
      tx.insert(schema.cards)
        .values({ id: 'C1', name: 'Personnalite Infinite Visa', last4Main: '1111', ...card })
        .run();
      tx.insert(schema.cards)
        .values({ id: 'C2', name: 'Uniclass Black', last4Main: '2222', ...card })
        .run();
      tx.insert(schema.statements)
        .values({
          id: 'S1',
          cardId: 'C1',
          referenceMonth: '2026-12',
          status: 'paid',
          dueDate: '2026-12-05',
          bankTotalCents: 123_456,
        })
        .run();
    });
    const fee = {
      kind: 'tariff',
      treatment: 'personal',
      amountCents: 123_456,
      competenceDate: '2026-12-05',
    } as const;
    const pay = add('PERS INFINIT 1234 5678', 'debit', fee);
    const other = add('PERS INFINIT 1234 5678', 'debit', { ...fee, amountCents: 50_000 });
    const real = add('SEGURO CARTAO', 'debit', { ...fee, amountCents: 1_990 });
    const mine = add('PERS INFINIT 1234 5678', 'debit', {
      ...fee,
      treatmentSource: 'user',
      treatmentLocked: true,
    });

    expect(reclassifyFeeCardPayments(db)).toBe(2);
    expect(get(pay)).toMatchObject({
      kind: 'card_payment',
      treatment: 'transfer',
      cardId: 'C1',
      statementId: 'S1',
    });
    // Valor diferente (pagamento parcial): fica na única fatura daquele cartão no vencimento.
    expect(get(other)).toMatchObject({
      kind: 'card_payment',
      treatment: 'transfer',
      cardId: 'C1',
      statementId: 'S1',
    });
    expect(get(real)).toMatchObject({ kind: 'tariff', treatment: 'personal' });
    expect(get(mine)).toMatchObject({ kind: 'tariff', treatment: 'personal' });
    expect(reclassifyFeeCardPayments(db)).toBe(0);
  });
});
