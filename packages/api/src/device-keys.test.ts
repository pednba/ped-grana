import { CSRF_HEADER, type Device, type DeviceCreated, type DeviceUnlockKey } from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

const PASSWORD = 'senha-forte-123';
let dir: string;
let app: FastifyInstance;
let cookie = '';

const h = (extra: Record<string, string> = {}) => ({ [CSRF_HEADER]: '1', ...extra });
async function call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, withCookie = true) {
  const res = await app.inject({ method, url, payload, headers: h(withCookie ? { cookie } : {}) });
  return { status: res.statusCode, body: res.body ? res.json() : null, res };
}
const sessionOf = (res: { cookies: { name: string; value: string }[] }) =>
  `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-bio-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const r = await call('POST', '/api/auth/setup', { password: PASSWORD }, false);
  cookie = sessionOf(r.res);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('desbloqueio por biometria (aparelho)', () => {
  let dev: DeviceCreated;
  let secret: string;

  it('ativar exige sessão e a senha; devolve o segredo uma vez e não o guarda', async () => {
    dev = (await call('POST', '/api/devices', { name: 'Galaxy S26' })).body as DeviceCreated;
    expect(
      (await call('POST', `/api/devices/${dev.id}/unlock-key`, { password: PASSWORD }, false)).status,
    ).toBe(401);
    expect(
      (await call('POST', `/api/devices/${dev.id}/unlock-key`, { password: 'senha-errada-99' })).status,
    ).toBe(401);
    const r = await call('POST', `/api/devices/${dev.id}/unlock-key`, { password: PASSWORD });
    expect(r.status).toBe(200);
    secret = (r.body as DeviceUnlockKey).secret;
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const file = join(dir, 'device-keys.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(secret);
    const list = (await call('GET', '/api/devices')).body as Device[];
    expect(list[0]!.biometricUnlock).toBe(true);
  });

  it('entra sem senha, inclusive depois de reiniciar o servidor (banco fechado)', async () => {
    await app.close();
    app = await buildServer({ dataDir: dir, autoBackup: false });
    const bad = await call(
      'POST',
      '/api/auth/device-unlock',
      { deviceId: dev.id, secret: 'A'.repeat(43) },
      false,
    );
    expect(bad.status).toBe(401);
    const ok = await call('POST', '/api/auth/device-unlock', { deviceId: dev.id, secret }, false);
    expect(ok.status).toBe(200);
    cookie = sessionOf(ok.res);
    expect((await call('GET', '/api/auth/state')).body).toMatchObject({ authenticated: true });
    expect((await call('GET', '/api/devices')).status).toBe(200);
  });

  it('revogar o aparelho apaga o envelope; a biometria deixa de entrar', async () => {
    expect((await call('DELETE', `/api/devices/${dev.id}`)).status).toBe(200);
    expect(existsSync(join(dir, 'device-keys.json'))).toBe(false);
    const r = await call('POST', '/api/auth/device-unlock', { deviceId: dev.id, secret }, false);
    expect(r.status).toBe(401);
    expect((await call('POST', `/api/devices/${dev.id}/unlock-key`, { password: PASSWORD })).status).toBe(
      404,
    );
  });
});
