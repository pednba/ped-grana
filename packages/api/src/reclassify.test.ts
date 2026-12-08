import { openDb, schema, withActor, type Db } from '@ped/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { reclassifyBankMemos } from './reclassify';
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
