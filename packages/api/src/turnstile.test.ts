import { CSRF_HEADER } from '@ped/shared';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './server';

const PASS = 'senha-forte-123';
const SITE = '0x4AAAAAAAsiteKeyExemplo';
const SECRET = '0x4AAAAAAAsecretExemplo';
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Cloudflare simulada: aceita só o token "bom", gerado para "localhost", com a secret certa. */
function fakeCloudflare(opts: { down?: boolean } = {}) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    if (opts.down) throw new Error('offline');
    const p = new URLSearchParams(String(init.body));
    const ok = p.get('secret') === SECRET && p.get('response')?.startsWith('bom');
    return new Response(
      JSON.stringify({ success: ok, hostname: p.get('response') === 'bom-outro' ? 'x.com' : 'localhost' }),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ped-ts-'));
  dirs.push(dataDir);
  const app = await buildServer({ dataDir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: PASS },
    headers: { [CSRF_HEADER]: '1' },
  });
  const cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  return { app, cookie, dataDir };
}
const unlock = (app: Awaited<ReturnType<typeof setup>>['app'], turnstileToken?: string) =>
  app.inject({
    method: 'POST',
    url: '/api/auth/unlock',
    payload: { password: PASS, ...(turnstileToken ? { turnstileToken } : {}) },
    headers: { [CSRF_HEADER]: '1' },
  });

describe('Cloudflare Turnstile no login', () => {
  it('só ativa com um token válido das chaves novas; depois o desbloqueio exige o token', async () => {
    fakeCloudflare();
    const { app, cookie, dataDir } = await setup();
    const put = (body: object) =>
      app.inject({
        method: 'PUT',
        url: '/api/security/turnstile',
        payload: body,
        headers: { [CSRF_HEADER]: '1', cookie },
      });
    expect((await app.inject({ url: '/api/auth/state' })).json().turnstileSiteKey).toBeUndefined();
    // Secret errada ou token de outro domínio: não ativa.
    expect(
      (await put({ siteKey: SITE, secretKey: '0x4AAAAAAAsecretErradaXX', token: 'bom' })).statusCode,
    ).toBe(422);
    expect((await put({ siteKey: SITE, secretKey: SECRET, token: 'bom-outro' })).statusCode).toBe(422);
    expect((await unlock(app)).statusCode).toBe(200);

    const on = await put({ siteKey: SITE, secretKey: SECRET, token: 'bom' });
    expect(on.json()).toEqual({ enabled: true, siteKey: SITE });
    const file = join(dataDir, 'turnstile.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await app.inject({ url: '/api/auth/state' })).json().turnstileSiteKey).toBe(SITE);
    // A secret nunca volta para o navegador.
    expect((await app.inject({ url: '/api/security/turnstile', headers: { cookie } })).body).not.toContain(
      SECRET,
    );

    expect((await unlock(app)).statusCode).toBe(403);
    expect((await unlock(app, 'ruim')).statusCode).toBe(403);
    expect((await unlock(app, 'bom')).statusCode).toBe(200);

    const off = await app.inject({
      method: 'DELETE',
      url: '/api/security/turnstile',
      headers: { [CSRF_HEADER]: '1', cookie },
    });
    expect(off.json().enabled).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect((await unlock(app)).statusCode).toBe(200);
    const log = readFileSync(join(dataDir, 'events.log'), 'utf8');
    expect(log).toMatch(/turnstile_on/);
    expect(log).toMatch(/turnstile_off/);
    expect(log).not.toContain(SECRET);
    await app.close();
  });

  it('Cloudflare fora do ar: recusa com 503 em vez de liberar', async () => {
    fakeCloudflare();
    const { app, cookie } = await setup();
    await app.inject({
      method: 'PUT',
      url: '/api/security/turnstile',
      payload: { siteKey: SITE, secretKey: SECRET, token: 'bom' },
      headers: { [CSRF_HEADER]: '1', cookie },
    });
    fakeCloudflare({ down: true });
    expect((await unlock(app, 'bom')).statusCode).toBe(503);
    await app.close();
  });
});
