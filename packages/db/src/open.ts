import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditTriggerSql } from './audit';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export interface OpenOptions {
  /** Caminho do arquivo ou ':memory:'. */
  path: string;
  /** Chave de 32 bytes do SQLCipher. Obrigatória para arquivo em disco. */
  key?: Buffer;
  migrationsFolder?: string;
}

const DEFAULT_MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));

export class WrongKeyError extends Error {
  constructor() {
    super('chave do banco incorreta');
  }
}

/** Quantas migrações o app conhece (para recusar backup de uma versão mais nova do banco). */
export function knownMigrations(folder: string = DEFAULT_MIGRATIONS): number {
  const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: unknown[];
  };
  return journal.entries.length;
}

/** Quantas migrações já foram aplicadas neste banco. */
export function appliedMigrations(db: Db): number {
  try {
    return (db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
  } catch {
    return 0;
  }
}

export function openDb(opts: OpenOptions): Db {
  const client = new Database(opts.path);
  try {
    if (opts.key) {
      if (opts.key.length !== 32) throw new Error('a chave do banco deve ter 32 bytes');
      client.pragma(`cipher='sqlcipher'`);
      client.pragma(`legacy=4`);
      client.pragma(`key="x'${opts.key.toString('hex')}'"`);
    } else if (opts.path !== ':memory:') {
      throw new Error('banco em disco exige chave (SQLCipher)');
    }
    try {
      client.prepare('SELECT count(*) FROM sqlite_master').get();
    } catch {
      throw new WrongKeyError();
    }
    client.pragma('journal_mode = WAL');
    client.pragma('foreign_keys = ON');
    client.pragma('busy_timeout = 5000');

    const db = drizzle({ client, schema }) as Db;
    migrate(db, { migrationsFolder: opts.migrationsFolder ?? DEFAULT_MIGRATIONS });
    installTriggers(client);
    return db;
  } catch (e) {
    client.close();
    throw e;
  }
}

function installTriggers(client: Database.Database): void {
  const tx = client.transaction(() => {
    const existing = client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'audit_%' OR name LIKE 'immutable_%')`,
      )
      .all() as { name: string }[];
    for (const { name } of existing) client.exec(`DROP TRIGGER "${name}"`);
    for (const stmt of auditTriggerSql()) client.exec(stmt);
  });
  tx();
}

/**
 * Executa `fn` numa transação com o ator registrado para os triggers de auditoria.
 * Ator: 'user', 'rule:<id>', 'import:<id>' ou 'system'.
 */
export function withActor<T>(db: Db, actor: string, fn: (tx: Db) => T): T {
  const client = db.$client;
  return client.transaction(() => {
    client
      .prepare(
        'INSERT INTO audit_context (id, actor) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET actor = excluded.actor',
      )
      .run(actor);
    try {
      return fn(db);
    } finally {
      client.prepare('DELETE FROM audit_context WHERE id = 1').run();
    }
  })();
}
