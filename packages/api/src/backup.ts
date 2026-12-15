/**
 * Backup, restauração, exportação e "apagar tudo" (marco 1.7, documento interno seção 5).
 *
 * Arquivo `.pedbak`: `PEDBAK1\n` + cabeçalho JSON numa linha + a cópia do banco feita por `VACUUM INTO`.
 * A cópia continua cifrada pelo SQLCipher com a chave do banco, e o cabeçalho leva o envelope dessa chave
 * (o mesmo do keyring.json, protegido pela senha do app). Só quem sabe a senha da época do backup consegue
 * abri-lo; nada sai em claro. A exportação JSON/CSV, ao contrário, é texto legível, a pedido do titular.
 *
 * Comprovantes (marco 4.5): os arquivos de `<dataDir>/attachments`, já cifrados com a chave que mora no
 * próprio banco, vão logo depois da cópia do banco, um atrás do outro, com nome, tamanho e sha256 no
 * cabeçalho (`attachments`). Backups antigos, sem esse campo, continuam abrindo.
 */
import { appliedMigrations, knownMigrations, openDb, type Db } from '@ped/db';
import type { BackupCheck, BackupInfo } from '@ped/shared';
import { strToU8, zipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { attachmentsDirOf, isAttachmentFile } from './attachments';
import { HttpError } from './errors';
import { sha256 } from './imports/common';
import { unlockKeyringText } from './keyring';

const MAGIC = 'PEDBAK1\n';
export const BACKUP_KINDS = ['auto', 'manual', 'safety'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
/** Quantos guardar de cada tipo na pasta de backups (os mais novos). */
export const KEEP: Record<BackupKind, number> = { auto: 14, manual: 5, safety: 5 };
/** Intervalo do backup automático. */
export const AUTO_EVERY_MS = 24 * 3600_000;
const NAME_RE = /^ped-grana-(\d{8})-(\d{6})-(auto|manual|safety)\.pedbak$/;

interface Header {
  v: 1;
  createdAt: string;
  kind: BackupKind;
  migrations: number;
  keyring: string;
  dbBytes: number;
  sha256: string;
  /** Comprovantes cifrados que seguem o banco, na ordem. Ausente em backups anteriores à 4.5. */
  attachments?: { file: string; bytes: number; sha256: string }[];
}

export const isBackupName = (name: string) => NAME_RE.test(name);
/** Tipo do backup pelo nome do arquivo; null se não é um backup do app. */
export const kindOf = (name: string): BackupKind | null => (NAME_RE.exec(name)?.[3] as BackupKind) ?? null;

/** Cria um backup na pasta e apaga os mais antigos do mesmo tipo. */
export function createBackup(
  db: Db,
  keyringPath: string,
  dir: string,
  kind: BackupKind,
  now = new Date(),
): BackupInfo {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const name = `ped-grana-${stamp}-${kind}.pedbak`;
  const tmpDb = join(dir, `.tmp-${randomUUID()}.db`);
  let bytes: Buffer;
  try {
    db.$client.exec(`VACUUM INTO '${tmpDb.replaceAll("'", "''")}'`);
    bytes = readFileSync(tmpDb);
  } finally {
    rmSync(tmpDb, { force: true });
  }
  // Os comprovantes ficam ao lado do chaveiro, na pasta de dados (inclusive os removidos, que são lógicos).
  const attDir = attachmentsDirOf(dirname(keyringPath));
  const attachments = attachmentFiles(db)
    .filter((f) => existsSync(join(attDir, f)))
    .map((file) => {
      const b = readFileSync(join(attDir, file));
      return { file, bytes: b.length, sha256: sha256(b) };
    });
  const header: Header = {
    v: 1,
    createdAt: now.toISOString(),
    kind,
    migrations: appliedMigrations(db),
    keyring: readFileSync(keyringPath, 'utf8'),
    dbBytes: bytes.length,
    sha256: sha256(bytes),
    ...(attachments.length ? { attachments } : {}),
  };
  const tmpOut = join(dir, `.tmp-${randomUUID()}.pedbak`);
  writeFileSync(tmpOut, Buffer.concat([Buffer.from(MAGIC + JSON.stringify(header) + '\n'), bytes]), {
    mode: 0o600,
  });
  // Um arquivo de cada vez, para não juntar todos na memória.
  for (const f of attachments) appendFileSync(tmpOut, readFileSync(join(attDir, f.file)));
  renameSync(tmpOut, join(dir, name));
  rotate(dir);
  return { name, kind, createdAt: header.createdAt, sizeBytes: statSync(join(dir, name)).size };
}

export function listBackups(dir: string): BackupInfo[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => {
      const m = NAME_RE.exec(name);
      if (!m) return null;
      const [, d, t, kind] = m as unknown as [string, string, string, BackupKind];
      const createdAt = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`;
      const check = readChecks(dir)[name];
      return {
        name,
        kind,
        createdAt,
        sizeBytes: statSync(join(dir, name)).size,
        ...(check ? { check } : {}),
      };
    })
    .filter((b): b is BackupInfo => !!b)
    .sort((a, b) => b.name.localeCompare(a.name));
}

function rotate(dir: string): void {
  const all = listBackups(dir);
  for (const kind of BACKUP_KINDS) {
    for (const old of all.filter((b) => b.kind === kind).slice(KEEP[kind])) rmSync(join(dir, old.name));
  }
  const checks = readChecks(dir);
  const alive = new Set(listBackups(dir).map((b) => b.name));
  if (Object.keys(checks).some((n) => !alive.has(n)))
    writeChecks(dir, Object.fromEntries(Object.entries(checks).filter(([n]) => alive.has(n))));
}

/** Conferências guardadas ao lado dos backups (só datas, situação e contagens; nada do conteúdo). */
const CHECKS_FILE = '.checks.json';
function readChecks(dir: string): Record<string, BackupCheck> {
  try {
    return JSON.parse(readFileSync(join(dir, CHECKS_FILE), 'utf8')) as Record<string, BackupCheck>;
  } catch {
    return {};
  }
}
function writeChecks(dir: string, checks: Record<string, BackupCheck>): void {
  const tmp = join(dir, `.tmp-${randomUUID()}.json`);
  writeFileSync(tmp, JSON.stringify(checks), { mode: 0o600 });
  renameSync(tmp, join(dir, CHECKS_FILE));
}

/**
 * Confere um backup de verdade, sem tocar no banco atual: integridade do arquivo (tamanhos e sha256), e o banco
 * de dentro dele aberto numa cópia temporária, anexada à conexão atual com a mesma chave (o `VACUUM INTO` do
 * backup usa a chave do banco). Passa pelo `quick_check` e conta lançamentos, contas e comprovantes. Backup de
 * antes de uma troca de senha (outro envelope) não abre com a chave atual: `other_password`. Guarda o
 * resultado para a tela.
 */
export function verifyBackup(db: Db, keyringPath: string, dir: string, name: string): BackupCheck {
  const path = backupPath(dir, name);
  const checkedAt = new Date().toISOString();
  let result: BackupCheck;
  let parsed: ReturnType<typeof parseBackup> | null = null;
  try {
    parsed = parseBackup(readFileSync(path));
  } catch {
    result = { checkedAt, status: 'damaged' };
  }
  if (parsed && parsed.header.keyring !== readFileSync(keyringPath, 'utf8')) {
    result = { checkedAt, status: 'other_password' };
  } else if (parsed) {
    const tmp = join(dir, `.verify-${randomUUID()}.db`);
    writeFileSync(tmp, parsed.bytes, { mode: 0o600 });
    const c = db.$client;
    let attached = false;
    try {
      c.prepare('ATTACH DATABASE ? AS bak').run(tmp);
      attached = true;
      const ok = c.pragma('bak.quick_check', { simple: true });
      const count = (sql: string) => (c.prepare(sql).get() as { n: number }).n;
      result =
        ok === 'ok'
          ? {
              checkedAt,
              status: 'ok',
              transactions: count('SELECT count(*) AS n FROM bak.transactions WHERE deleted_at IS NULL'),
              accounts: count('SELECT count(*) AS n FROM bak.accounts'),
              attachments: parsed.attachments.length,
            }
          : { checkedAt, status: 'damaged' };
    } catch {
      result = { checkedAt, status: 'damaged' };
    } finally {
      if (attached) c.exec('DETACH DATABASE bak');
      for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`, `${tmp}-journal`]) rmSync(f, { force: true });
    }
  }
  writeChecks(dir, { ...readChecks(dir), [name]: result! });
  return result!;
}

export function backupPath(dir: string, name: string): string {
  if (!isBackupName(name) || !existsSync(join(dir, name))) throw new HttpError(404, 'backup não encontrado');
  return join(dir, name);
}

/** Arquivos cifrados referidos pela tabela de anexos (ativos e removidos). */
function attachmentFiles(db: Db): string[] {
  const rows = db.$client.prepare('SELECT path_encrypted AS f FROM attachments').all() as { f: string }[];
  return rows.map((r) => r.f).filter(isAttachmentFile);
}

function parseBackup(buf: Buffer): {
  header: Header;
  bytes: Buffer;
  attachments: { file: string; bytes: Buffer }[];
} {
  const bad = () => new HttpError(422, 'arquivo de backup inválido ou corrompido');
  if (buf.subarray(0, MAGIC.length).toString('latin1') !== MAGIC) throw bad();
  const nl = buf.indexOf(0x0a, MAGIC.length);
  if (nl < 0) throw bad();
  let header: Header;
  try {
    header = JSON.parse(buf.subarray(MAGIC.length, nl).toString('utf8')) as Header;
  } catch {
    throw bad();
  }
  const body = buf.subarray(nl + 1);
  const list = header.attachments ?? [];
  if (
    header.v !== 1 ||
    typeof header.keyring !== 'string' ||
    !Array.isArray(list) ||
    !list.every((f) => isAttachmentFile(f?.file) && Number.isInteger(f.bytes) && f.bytes >= 0) ||
    body.length !== header.dbBytes + list.reduce((s, f) => s + f.bytes, 0)
  )
    throw bad();
  const bytes = body.subarray(0, header.dbBytes);
  if (sha256(bytes) !== header.sha256) throw bad();
  let at = header.dbBytes;
  const attachments = list.map((f) => {
    const b = body.subarray(at, at + f.bytes);
    at += f.bytes;
    if (sha256(b) !== f.sha256) throw bad();
    return { file: f.file, bytes: b };
  });
  return { header, bytes, attachments };
}

export interface PreparedRestore {
  /** Banco restaurado, já conferido e migrado, pronto para tomar o lugar do atual. */
  tmpPath: string;
  /** Pasta com os comprovantes do backup, pronta para tomar o lugar de `<dataDir>/attachments`. */
  attachmentsTmpDir: string;
  keyring: string;
  createdAt: string;
}

/**
 * Confere o backup sem tocar no banco atual: senha da época do backup, integridade e versão. Lança
 * WrongPasswordError se a senha não abre o envelope.
 */
export async function prepareRestore(
  buf: Buffer,
  password: string,
  dataDir: string,
  migrationsFolder?: string,
): Promise<PreparedRestore> {
  const { header, bytes, attachments } = parseBackup(buf);
  if (header.migrations > knownMigrations(migrationsFolder)) {
    throw new HttpError(422, 'o backup é de uma versão mais nova do app; atualize o app antes de restaurar');
  }
  const key = await unlockKeyringText(header.keyring, password);
  const tmpPath = join(dataDir, 'ped.db.restore');
  for (const f of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) rmSync(f, { force: true });
  writeFileSync(tmpPath, bytes, { mode: 0o600 });
  try {
    const restored = openDb({ path: tmpPath, key, migrationsFolder });
    const ok = restored.$client.pragma('quick_check', { simple: true });
    restored.$client.pragma('wal_checkpoint(TRUNCATE)');
    restored.$client.close();
    if (ok !== 'ok') throw new HttpError(422, 'o banco dentro do backup está danificado');
  } catch (e) {
    for (const f of [tmpPath, `${tmpPath}-wal`, `${tmpPath}-shm`]) rmSync(f, { force: true });
    if (e instanceof HttpError) throw e;
    throw new HttpError(422, 'não foi possível abrir o banco do backup');
  } finally {
    key.fill(0);
  }
  const attachmentsTmpDir = `${attachmentsDirOf(dataDir)}.restore`;
  rmSync(attachmentsTmpDir, { recursive: true, force: true });
  mkdirSync(attachmentsTmpDir, { recursive: true, mode: 0o700 });
  for (const f of attachments) writeFileSync(join(attachmentsTmpDir, f.file), f.bytes, { mode: 0o600 });
  return { tmpPath, attachmentsTmpDir, keyring: header.keyring, createdAt: header.createdAt };
}

/** Tabelas exportadas: todas as do app, menos as internas. */
function exportTables(db: Db): string[] {
  return (
    db.$client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((n) => !['audit_context', '__drizzle_migrations', 'secrets'].includes(n));
}

const rowsOf = (db: Db, table: string) =>
  db.$client.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all() as Record<string, unknown>[];

export function exportJson(db: Db, now = new Date()): string {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const t of exportTables(db)) tables[t] = rowsOf(db, t);
  return JSON.stringify({ app: 'PED Grana', exportedAt: now.toISOString(), tables }, null, 1);
}

const csvCell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\r\n;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** Um CSV por tabela (UTF-8 com BOM, para o Excel reconhecer os acentos), num .zip. */
export function exportCsvZip(db: Db): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const t of exportTables(db)) {
    const rows = rowsOf(db, t);
    const cols = rows.length
      ? Object.keys(rows[0]!)
      : (db.$client.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
    const lines = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
    files[`${t}.csv`] = strToU8('﻿' + lines.join('\r\n') + '\r\n');
  }
  return zipSync(files, { level: 6 });
}

/**
 * Registro de eventos de dados (backup manual, restauração, exportação, apagar tudo) fora do banco, para
 * continuar rastreável mesmo depois de restaurar ou apagar. Só tipo, data e metadados; nenhum dado bancário.
 */
export function logDataEvent(dataDir: string, event: string, detail: Record<string, unknown> = {}): void {
  appendFileSync(
    join(dataDir, 'events.log'),
    JSON.stringify({ at: new Date().toISOString(), event, ...detail }) + '\n',
    { mode: 0o600 },
  );
}
