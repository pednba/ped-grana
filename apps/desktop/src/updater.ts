/**
 * Atualização sem reinstalar. O servidor publica os arquivos do app (o que fica em `resources/app`) com o
 * SHA-256 de cada um; aqui a versão nova é montada em `<userData>/updates/<versão>/`, arquivo por arquivo:
 * o que não mudou é copiado da versão em uso, o resto é baixado e conferido. Só com tudo conferido a pasta
 * ganha o nome final e o ponteiro `current.json` passa a apontar para ela (troca atômica, por rename).
 * Quem carrega a versão é o `boot.ts`, na próxima abertura. Sem Electron aqui, para dar para testar.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export interface UpdateManifest {
  version: string;
  electron: string;
  files: { path: string; sha256: string; size: number }[];
}

export interface UpdatePointer {
  version: string;
  /** Aberturas seguidas sem o app chegar a "funcionando"; o `boot.ts` desiste da versão em 3. */
  attempts: number;
}

export type UpdateResult =
  { kind: 'none' } | { kind: 'ready'; version: string } | { kind: 'needs_reinstall'; version: string };

export interface UpdaterDeps {
  /** Manifesto publicado (null se não houver). */
  fetchManifest: () => Promise<unknown>;
  fetchFile: (path: string) => Promise<Uint8Array>;
  /** Pasta da versão em uso (de onde copiar o que não mudou). */
  currentDir: string;
  currentVersion: string;
  electronVersion: string;
  /** `<userData>/updates`. */
  updatesDir: string;
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** 0.3.85 < 0.3.100. Formato inválido conta como 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : [0, 0, 0]);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

export function safeRelativePath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 300) return false;
  return p.split('/').every((s) => /^[A-Za-z0-9@._+-]+$/.test(s) && s !== '.' && s !== '..');
}

export function parseUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) return null;
  if (typeof m.electron !== 'string' || !Array.isArray(m.files) || m.files.length === 0) return null;
  const files: UpdateManifest['files'] = [];
  for (const f of m.files as Record<string, unknown>[]) {
    if (!f || !safeRelativePath(f.path)) return null;
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return null;
    if (typeof f.size !== 'number' || !Number.isInteger(f.size) || f.size < 0) return null;
    files.push({ path: f.path, sha256: f.sha256, size: f.size });
  }
  if (!files.some((f) => f.path === 'main.js') || !files.some((f) => f.path === 'package.json')) return null;
  return { version: m.version, electron: m.electron, files };
}

export function readPointer(updatesDir: string): UpdatePointer | null {
  try {
    const raw = JSON.parse(readFileSync(join(updatesDir, 'current.json'), 'utf8')) as Record<string, unknown>;
    if (typeof raw.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(raw.version)) return null;
    const attempts = typeof raw.attempts === 'number' && raw.attempts >= 0 ? Math.floor(raw.attempts) : 0;
    return { version: raw.version, attempts };
  } catch {
    return null;
  }
}

export function writePointer(updatesDir: string, pointer: UpdatePointer | null): void {
  const file = join(updatesDir, 'current.json');
  if (!pointer) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(pointer));
  renameSync(`${file}.tmp`, file);
}

function inside(root: string, rel: string): string {
  const full = resolve(root, ...rel.split('/'));
  if (!full.startsWith(resolve(root) + sep)) throw new Error('caminho fora da pasta');
  return full;
}

function readIfMatches(path: string, size: number, hash: string): Uint8Array | null {
  try {
    const data = readFileSync(path);
    return data.length === size && sha256(data) === hash ? data : null;
  } catch {
    return null;
  }
}

/**
 * Procura versão nova e, se houver, deixa pronta para a próxima abertura. Versão que pede outro Electron não
 * dá para trocar por arquivos: aí só avisa (`needs_reinstall`).
 */
export async function checkForUpdate(deps: UpdaterDeps): Promise<UpdateResult> {
  const manifest = parseUpdateManifest(await deps.fetchManifest());
  if (!manifest || compareVersions(manifest.version, deps.currentVersion) <= 0) return { kind: 'none' };
  if (manifest.electron !== deps.electronVersion)
    return { kind: 'needs_reinstall', version: manifest.version };

  const target = join(deps.updatesDir, manifest.version);
  const pointer = readPointer(deps.updatesDir);
  if (pointer?.version === manifest.version && existsSync(join(target, 'main.js'))) {
    return { kind: 'ready', version: manifest.version };
  }

  const staging = `${target}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    for (const file of manifest.files) {
      const dest = inside(staging, file.path);
      let data = readIfMatches(inside(deps.currentDir, file.path), file.size, file.sha256);
      if (!data) {
        data = await deps.fetchFile(file.path);
        if (data.length !== file.size || sha256(data) !== file.sha256) {
          throw new Error('arquivo baixado não confere');
        }
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  writePointer(deps.updatesDir, { version: manifest.version, attempts: 0 });
  pruneVersions(deps.updatesDir, [manifest.version, deps.currentVersion]);
  return { kind: 'ready', version: manifest.version };
}

/** Apaga as versões baixadas que não são a nova nem a em uso. */
export function pruneVersions(updatesDir: string, keep: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(updatesDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (/^\d+\.\d+\.\d+(\.partial)?$/.test(name) && !keep.includes(name)) {
      rmSync(join(updatesDir, name), { recursive: true, force: true });
    }
  }
}

/**
 * Qual pasta o `boot.ts` deve carregar: a versão baixada, se for mais nova que a do pacote, estiver inteira e
 * não tiver falhado 3 aberturas seguidas; senão, a do pacote. Conta a tentativa no ponteiro.
 */
export function chooseAppDir(bundledDir: string, bundledVersion: string, updatesDir: string): string {
  const pointer = readPointer(updatesDir);
  if (!pointer) return bundledDir;
  const dir = join(updatesDir, pointer.version);
  const usable =
    compareVersions(pointer.version, bundledVersion) > 0 &&
    pointer.attempts < 3 &&
    existsSync(join(dir, 'main.js')) &&
    existsSync(join(dir, 'package.json'));
  if (!usable) {
    // Versão velha (o zip instalado já é mais novo) ou que não abriu: volta à do pacote.
    writePointer(updatesDir, null);
    return bundledDir;
  }
  writePointer(updatesDir, { ...pointer, attempts: pointer.attempts + 1 });
  return dir;
}

/** O app abriu e funciona: zera as tentativas da versão baixada. */
export function markHealthy(updatesDir: string, version: string): void {
  const pointer = readPointer(updatesDir);
  if (pointer?.version === version && pointer.attempts !== 0)
    writePointer(updatesDir, { version, attempts: 0 });
}
