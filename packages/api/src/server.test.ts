import { CSRF_HEADER } from '@ped/shared';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './server';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function server(dataDir = mkdtempSync(join(tmpdir(), 'ped-api-'))) {
  dirs.push(dataDir);
  return { app: await buildServer({ dataDir }), dataDir };
}

const post = (url: string, payload?: object, cookie?: string) => ({
  method: 'POST' as const,
  url,
  payload,
  headers: { [CSRF_HEADER]: '1', ...(cookie ? { cookie } : {}) },
});
const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;

describe('autenticação', () => {
  it('cria a senha, desbloqueia depois de reiniciar e protege as rotas', async () => {
    const { app, dataDir } = await server();
    expect((await app.inject({ url: '/api/auth/state' })).json()).toMatchObject({
      initialized: false,
      authenticated: false,
    });
    expect((await app.inject({ url: '/api/categories' })).statusCode).toBe(401);
    expect((await app.inject(post('/api/auth/setup', { password: 'curta' }))).statusCode).toBe(400);

    const setup = await app.inject(post('/api/auth/setup', { password: 'senha-forte-123' }));
    expect(setup.statusCode).toBe(200);
    const c = setup.cookies.find((x) => x.name === 'ped_session')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(c.secure).toBe(true);

    const cats = await app.inject({ url: '/api/categories', headers: { cookie: cookieOf(setup) } });
    expect(cats.statusCode).toBe(200);
    expect(cats.json().map((n: { name: string }) => n.name)).toContain('Mercado');
    expect((await app.inject(post('/api/auth/setup', { password: 'outra-senha-123' }))).statusCode).toBe(409);
    await app.close();

    const again = (await server(dataDir)).app;
    expect((await again.inject({ url: '/api/auth/state' })).json().initialized).toBe(true);
    expect((await again.inject(post('/api/auth/unlock', { password: 'senha-errada-99' }))).statusCode).toBe(
      401,
    );
    const ok = await again.inject(post('/api/auth/unlock', { password: 'senha-forte-123' }));
    expect(ok.statusCode).toBe(200);
    const cookie = cookieOf(ok);
    expect((await again.inject({ url: '/api/categories', headers: { cookie } })).statusCode).toBe(200);

    await again.inject(post('/api/auth/lock', undefined, cookie));
    expect((await again.inject({ url: '/api/categories', headers: { cookie } })).statusCode).toBe(401);
    await again.close();
  });

  it('recusa escrita sem o header anti-CSRF', async () => {
    const { app } = await server();
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { password: 'senha-forte-123' },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it('segura tentativas repetidas de senha', async () => {
    const { app } = await server();
    await app.inject(post('/api/auth/setup', { password: 'senha-forte-123' }));
    const codes: number[] = [];
    for (let i = 0; i < 7; i++)
      codes.push((await app.inject(post('/api/auth/unlock', { password: 'errada-errada' }))).statusCode);
    expect(codes.slice(0, 6)).toEqual([401, 401, 401, 401, 401, 401]);
    expect(codes[6]).toBe(429);
    await app.close();
  });
});

describe('páginas públicas', () => {
  it('serve a política de privacidade sem login e com a CSP que libera só a Cloudflare', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ped-api-'));
    const webDir = mkdtempSync(join(tmpdir(), 'ped-web-'));
    dirs.push(dataDir, webDir);
    writeFileSync(join(webDir, 'index.html'), '<html>app</html>');
    writeFileSync(join(webDir, 'privacidade.html'), '<html>Política de privacidade</html>');
    writeFileSync(join(webDir, 'privacy.html'), '<html>Privacy policy</html>');
    const app = await buildServer({ dataDir, webDir });
    const res = await app.inject({ url: '/privacidade' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Política de privacidade');
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain('frame-src https://challenges.cloudflare.com');
    expect((await app.inject({ url: '/privacy' })).body).toContain('Privacy policy');
    await app.close();
  });
});
