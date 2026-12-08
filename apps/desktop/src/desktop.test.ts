import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTrustedSender } from './ipc.js';
import { isDue, localDay, Scheduler, shouldRunNow } from './scheduler.js';
import { DEFAULT_SERVER_URL, loadSettings, saveSettings } from './settings.js';
import { InsecureStorageError, TokenStore, type SafeStorageLike } from './token-store.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ped-desktop-teste-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const at = (iso: string) => new Date(iso);

describe('agendador', () => {
  const schedule = { enabled: true, hour: 8 };

  it('só depois da hora escolhida e no máximo uma vez por dia', () => {
    expect(isDue(at('2026-12-08T07:59:00'), schedule, null)).toBe(false);
    expect(isDue(at('2026-12-08T08:00:00'), schedule, null)).toBe(true);
    expect(isDue(at('2026-12-08T15:00:00'), schedule, '2026-12-08')).toBe(false);
    expect(isDue(at('2026-12-09T08:30:00'), schedule, '2026-12-08')).toBe(true);
    expect(isDue(at('2026-12-08T09:00:00'), { enabled: false, hour: 8 }, null)).toBe(false);
  });

  it('espera inatividade com a sessão desbloqueada, ou o desbloqueio', () => {
    const base = { now: at('2026-12-08T09:00:00'), schedule, lastRunDay: null };
    expect(shouldRunNow({ ...base, idleState: 'active' })).toBe(false);
    expect(shouldRunNow({ ...base, idleState: 'locked' })).toBe(false);
    expect(shouldRunNow({ ...base, idleState: 'idle' })).toBe(true);
    expect(shouldRunNow({ ...base, idleState: 'locked', unlocked: true })).toBe(true);
  });

  it('Scheduler chama run e quem roda grava o dia', () => {
    let lastRunDay: string | null = null;
    const run = vi.fn(() => {
      lastRunDay = localDay(at('2026-12-08T09:00:00'));
    });
    const scheduler = new Scheduler({
      now: () => at('2026-12-08T09:00:00'),
      schedule: () => schedule,
      lastRunDay: () => lastRunDay,
      idleState: () => 'idle',
      run,
    });
    expect(scheduler.tick()).toBe(true);
    expect(scheduler.tick()).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

function fakeStorage(available = true, backend?: string): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (text) => Buffer.from(`enc:${Buffer.from(text).toString('base64')}`),
    decryptString: (data) => Buffer.from(data.toString().slice(4), 'base64').toString(),
    ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
  };
}

describe('TokenStore', () => {
  const token = 'abcDEF0123456789-token';

  it('guarda cifrado, nunca em texto puro', () => {
    const store = new TokenStore(join(dir, 'device-token.bin'), fakeStorage(), 'win32');
    store.save(token);
    expect(readFileSync(join(dir, 'device-token.bin'), 'utf8')).not.toContain(token);
    expect(store.load()).toBe(token);
    store.clear();
    expect(store.load()).toBeNull();
  });

  it('recusa guardar sem criptografia do sistema', () => {
    expect(() => new TokenStore(join(dir, 't'), fakeStorage(false), 'win32').save(token)).toThrow(
      InsecureStorageError,
    );
    expect(() =>
      new TokenStore(join(dir, 't'), fakeStorage(true, 'basic_text'), 'linux').save(token),
    ).toThrow(InsecureStorageError);
  });

  it('recusa token com formato estranho', () => {
    expect(() => new TokenStore(join(dir, 't'), fakeStorage(), 'win32').save('curto')).toThrow();
  });
});

describe('configurações e ponte', () => {
  it('campos inválidos voltam ao padrão', () => {
    const file = join(dir, 'settings.json');
    writeFileSync(
      file,
      JSON.stringify({
        serverUrl: 'http://evil.example',
        schedule: { enabled: true, hour: 30 },
        lastRunDay: 'x',
      }),
    );
    const settings = loadSettings(file);
    expect(settings.serverUrl).toBe(DEFAULT_SERVER_URL);
    expect(settings.schedule).toEqual({ enabled: false, hour: 8 });
    expect(settings.lastRunDay).toBeNull();
    saveSettings(file, { ...settings, schedule: { enabled: true, hour: 9 } });
    expect(loadSettings(file).schedule).toEqual({ enabled: true, hour: 9 });
  });

  it('a ponte só atende a origem do servidor', () => {
    const origin = 'https://grana.example.com:8443';
    expect(isTrustedSender('https://grana.example.com:8443/mais', origin)).toBe(true);
    expect(isTrustedSender('https://grana.example.com/mais', origin)).toBe(false);
    expect(isTrustedSender('https://evil.example/', origin)).toBe(false);
    expect(isTrustedSender(undefined, origin)).toBe(false);
  });
});
