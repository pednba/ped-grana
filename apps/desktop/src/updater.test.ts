import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkForUpdate,
  chooseAppDir,
  compareVersions,
  markHealthy,
  parseUpdateManifest,
  readPointer,
  type UpdaterDeps,
} from './updater.js';

let dir: string;
let current: string;
let updates: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ped-updater-'));
  current = join(dir, 'app');
  updates = join(dir, 'updates');
  mkdirSync(join(current, 'node_modules', 'pw'), { recursive: true });
  writeFileSync(join(current, 'main.js'), 'velho');
  writeFileSync(join(current, 'package.json'), '{"version":"0.3.85"}');
  writeFileSync(join(current, 'node_modules', 'pw', 'index.js'), 'pw');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const entry = (path: string, content: string) => ({
  path,
  sha256: sha(content),
  size: Buffer.byteLength(content),
});
const remote: Record<string, string> = {
  'main.js': 'novo',
  'package.json': '{"version":"0.3.86"}',
  'node_modules/pw/index.js': 'pw',
};
const manifest = {
  version: '0.3.86',
  electron: '45.6.1',
  files: Object.entries(remote).map(([p, c]) => entry(p, c)),
};

function deps(over: Partial<UpdaterDeps> = {}, fetched: string[] = []): UpdaterDeps {
  return {
    fetchManifest: async () => manifest,
    fetchFile: async (path) => {
      fetched.push(path);
      return new TextEncoder().encode(remote[path]);
    },
    currentDir: current,
    currentVersion: '0.3.85',
    electronVersion: '45.6.1',
    updatesDir: updates,
    ...over,
  };
}

describe('atualização do app do computador', () => {
  it('compara versões como números', () => {
    expect(compareVersions('0.3.100', '0.3.85')).toBeGreaterThan(0);
    expect(compareVersions('0.3.85', '0.3.85')).toBe(0);
    expect(compareVersions('lixo', '0.0.1')).toBeLessThan(0);
  });

  it('manifesto: recusa caminho que sai da pasta, sha inválido ou sem main.js', () => {
    expect(parseUpdateManifest(manifest)).toEqual(manifest);
    const bad = (files: unknown) => parseUpdateManifest({ ...manifest, files });
    expect(bad([...manifest.files, { path: '../x', sha256: sha(''), size: 0 }])).toBeNull();
    expect(bad([...manifest.files, { path: 'a/./b', sha256: sha(''), size: 0 }])).toBeNull();
    expect(bad([{ ...manifest.files[0], sha256: 'abc' }, manifest.files[1]])).toBeNull();
    expect(bad(manifest.files.slice(1))).toBeNull();
    expect(parseUpdateManifest(null)).toBeNull();
  });

  it('baixa só o que mudou, confere e aponta para a versão nova', async () => {
    const fetched: string[] = [];
    expect(await checkForUpdate(deps({}, fetched))).toEqual({ kind: 'ready', version: '0.3.86' });
    expect(fetched.sort()).toEqual(['main.js', 'package.json']);
    expect(readFileSync(join(updates, '0.3.86', 'main.js'), 'utf8')).toBe('novo');
    expect(readFileSync(join(updates, '0.3.86', 'node_modules', 'pw', 'index.js'), 'utf8')).toBe('pw');
    expect(readPointer(updates)).toEqual({ version: '0.3.86', attempts: 0 });
    // De novo: nada a baixar.
    const again: string[] = [];
    expect(await checkForUpdate(deps({}, again))).toEqual({ kind: 'ready', version: '0.3.86' });
    expect(again).toEqual([]);
  });

  it('mesma versão ou sem manifesto: nada; outro Electron: pede reinstalar', async () => {
    expect(await checkForUpdate(deps({ currentVersion: '0.3.86' }))).toEqual({ kind: 'none' });
    expect(await checkForUpdate(deps({ fetchManifest: async () => null }))).toEqual({ kind: 'none' });
    expect(await checkForUpdate(deps({ electronVersion: '44.0.0' }))).toEqual({
      kind: 'needs_reinstall',
      version: '0.3.86',
    });
    expect(existsSync(updates)).toBe(false);
  });

  it('arquivo adulterado no caminho: nada fica pela metade e o ponteiro não muda', async () => {
    const tampered = deps({ fetchFile: async () => new TextEncoder().encode('xxxx') });
    await expect(checkForUpdate(tampered)).rejects.toThrow('não confere');
    expect(existsSync(join(updates, '0.3.86'))).toBe(false);
    expect(existsSync(join(updates, '0.3.86.partial'))).toBe(false);
    expect(readPointer(updates)).toBeNull();
  });

  it('abertura: usa a baixada; 3 aberturas sem funcionar voltam ao zip; zip mais novo vence', async () => {
    await checkForUpdate(deps());
    const downloaded = join(updates, '0.3.86');
    expect(chooseAppDir(current, '0.3.85', updates)).toBe(downloaded);
    markHealthy(updates, '0.3.86');
    expect(readPointer(updates)?.attempts).toBe(0);
    for (let i = 0; i < 3; i++) expect(chooseAppDir(current, '0.3.85', updates)).toBe(downloaded);
    expect(chooseAppDir(current, '0.3.85', updates)).toBe(current);
    expect(readPointer(updates)).toBeNull();

    await checkForUpdate(deps());
    expect(chooseAppDir(current, '0.3.90', updates)).toBe(current);
  });
});
