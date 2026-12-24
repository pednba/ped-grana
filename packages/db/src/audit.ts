/**
 * Auditoria (documento interno 1.1, princípio 5): toda escrita em tabela de negócio gera uma linha em audit_log
 * com o ator (user, rule:<id>, import:<id>, system). Os triggers são recriados a cada abertura a partir do
 * schema, então ficam sempre em dia com as colunas.
 */
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from './schema';

/**
 * place_visits e places: a localização não é copiada linha a linha para o log imutável (senão nunca mais sairia de
 * lá); a importação e a exclusão registram uma linha de resumo (timeline.ts).
 */
const NOT_AUDITED = new Set(['audit_log', 'audit_context', 'secrets', 'place_visits', 'places']);
/** Nunca podem ser alteradas nem apagadas. */
const IMMUTABLE = ['audit_log', 'raw_records'];

function tables(): SQLiteTable[] {
  return (Object.values(schema) as unknown[]).filter(
    (v): v is SQLiteTable => typeof v === 'object' && v !== null && Symbol.for('drizzle:IsDrizzleTable') in v,
  );
}

function entityIdExpr(row: 'NEW' | 'OLD', cols: string[], pk: string[]): string {
  if (cols.includes('id')) return `${row}.id`;
  if (cols.includes('key')) return `${row}.key`;
  return pk.map((c) => `${row}.${c}`).join(` || ':' || `);
}

export function auditTriggerSql(): string[] {
  const out: string[] = [];
  const actor = `COALESCE((SELECT actor FROM audit_context WHERE id = 1), 'system')`;
  for (const t of tables()) {
    const cfg = getTableConfig(t);
    if (NOT_AUDITED.has(cfg.name)) continue;
    const cols = cfg.columns.map((c) => c.name);
    const pk = (cfg.primaryKeys[0]?.columns ?? cfg.columns.filter((c) => c.primary)).map((c) => c.name);
    const json = (row: 'NEW' | 'OLD') => `json_object(${cols.map((c) => `'${c}', ${row}.${c}`).join(', ')})`;
    const ins = (action: string, before: string, after: string, row: 'NEW' | 'OLD') =>
      `INSERT INTO audit_log (entity, entity_id, action, before_json, after_json, actor) VALUES ('${cfg.name}', ${entityIdExpr(row, cols, pk)}, '${action}', ${before}, ${after}, ${actor});`;
    out.push(
      `CREATE TRIGGER audit_${cfg.name}_ins AFTER INSERT ON ${cfg.name} BEGIN ${ins('insert', 'NULL', json('NEW'), 'NEW')} END`,
      `CREATE TRIGGER audit_${cfg.name}_upd AFTER UPDATE ON ${cfg.name} BEGIN ${ins('update', json('OLD'), json('NEW'), 'NEW')} END`,
      `CREATE TRIGGER audit_${cfg.name}_del AFTER DELETE ON ${cfg.name} BEGIN ${ins('delete', json('OLD'), 'NULL', 'OLD')} END`,
    );
  }
  for (const name of IMMUTABLE) {
    out.push(
      `CREATE TRIGGER immutable_${name}_upd BEFORE UPDATE ON ${name} BEGIN SELECT RAISE(ABORT, '${name} é imutável'); END`,
      `CREATE TRIGGER immutable_${name}_del BEFORE DELETE ON ${name} BEGIN SELECT RAISE(ABORT, '${name} é imutável'); END`,
    );
  }
  return out;
}
