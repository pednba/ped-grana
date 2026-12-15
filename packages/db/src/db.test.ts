import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, isNull } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, seedCategories, withActor, WrongKeyError, schema } from './index';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'ped-db-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('banco', () => {
  it('fica cifrado em disco e recusa chave errada', () => {
    const path = join(tmp(), 'ped.db');
    const key = randomBytes(32);
    const db = openDb({ path, key });
    seedCategories(db);
    db.$client.pragma('wal_checkpoint(TRUNCATE)');
    db.$client.close();

    const bytes = readFileSync(path);
    expect(bytes.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');
    expect(bytes.includes(Buffer.from('Supermercado'))).toBe(false);

    expect(() => openDb({ path, key: randomBytes(32) })).toThrow(WrongKeyError);
    const again = openDb({ path, key });
    expect(again.select().from(schema.categories).all().length).toBeGreaterThan(30);
    again.$client.close();
  });

  it('semeia categorias uma única vez', () => {
    const db = openDb({ path: ':memory:' });
    const n = seedCategories(db);
    expect(n).toBeGreaterThan(30);
    expect(seedCategories(db)).toBe(0);
    const roots = db.select().from(schema.categories).where(isNull(schema.categories.parentId)).all();
    expect(roots.map((r) => r.name)).toContain('Saúde');
  });

  it('audita toda escrita com o ator', () => {
    const db = openDb({ path: ':memory:' });
    withActor(db, 'user', (tx) => {
      tx.insert(schema.people).values({ id: 'P1', name: 'Titular', role: 'holder' }).run();
      tx.update(schema.people).set({ name: 'Titular 2' }).where(eq(schema.people.id, 'P1')).run();
    });
    db.insert(schema.tags).values({ id: 'T1', name: 'viagem' }).run();
    const log = db.select().from(schema.auditLog).all();
    expect(log.map((l) => [l.entity, l.action, l.actor])).toEqual([
      ['people', 'insert', 'user'],
      ['people', 'update', 'user'],
      ['tags', 'insert', 'system'],
    ]);
    expect(JSON.parse(log[1]!.beforeJson!).name).toBe('Titular');
    expect(JSON.parse(log[1]!.afterJson!).name).toBe('Titular 2');
  });

  it('não deixa alterar nem apagar o audit_log e os registros brutos', () => {
    const db = openDb({ path: ':memory:' });
    db.insert(schema.tags).values({ id: 'T1', name: 'x' }).run();
    expect(() => db.$client.exec('UPDATE audit_log SET actor = 1')).toThrow(/imutável/);
    expect(() => db.$client.exec('DELETE FROM audit_log')).toThrow(/imutável/);
    db.insert(schema.rawRecords)
      .values({ id: 'R1', source: 'manual', receivedAt: '2026-12-04T00:00:00Z', fingerprint: 'f1' })
      .run();
    expect(() => db.$client.exec(`UPDATE raw_records SET source = 'x'`)).toThrow(/imutável/);
    expect(() => db.$client.exec('DELETE FROM raw_records')).toThrow(/imutável/);
  });
});
