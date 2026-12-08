import { CSRF_HEADER } from '@ped/shared';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './server';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CLIENT = '123-abc.apps.googleusercontent.com';
const REFRESH = 'refresh-token-secreto-xyz';

/** Google Drive simulado: pastas e arquivos em memória. */
function fakeGoogle(opts: { refreshFails?: boolean } = {}) {
  const files: { id: string; name: string; parent: string; folder: boolean; trashed: boolean }[] = [];
  let n = 0;
  const calls: { method: string; url: string; body?: string }[] = [];
  const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fetchMock = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string' || init.body instanceof URLSearchParams ? String(init.body) : undefined;
    calls.push({ method, url, body });
    if (url === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'refresh_token' && opts.refreshFails)
        return json({ error: 'invalid_grant' }, 400);
      return json({
        access_token: 'at',
        expires_in: 3600,
        ...(p.get('code') ? { refresh_token: REFRESH } : {}),
      });
    }
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return json({});
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q')!;
      const parent = /'([^']+)' in parents/.exec(q)![1];
      const name = /name = '([^']+)'/.exec(q)?.[1];
      return json({
        files: files
          .filter((f) => f.parent === parent && !f.trashed && (!name || f.name === name))
          .map(({ id, name }) => ({ id, name })),
      });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(body!) as { name: string; parents: string[] };
      const f = { id: `f${++n}`, name: b.name, parent: b.parents[0]!, folder: true, trashed: false };
      files.push(f);
      return json({ id: f.id });
    }
    if (u.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
      const f = files.find((x) => x.id === u.pathname.split('/').pop());
      return f ? json({ id: f.id, trashed: f.trashed }) : json({ error: { status: 'NOT_FOUND' } }, 404);
    }
    if (u.pathname.startsWith('/drive/v3/files/') && method === 'PATCH') {
      files.find((x) => x.id === u.pathname.split('/').pop())!.trashed = true;
      return json({});
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(body!) as { name: string; parents: string[] };
      const id = `u${++n}`;
      files.push({ id, name: b.name, parent: b.parents[0]!, folder: false, trashed: false });
      return json({}, 200, { location: `https://upload.example/session/${id}` });
    }
    if (url.startsWith('https://upload.example/session/') && method === 'PUT') return json({ id: 'ok' });
    return json({ error: 'unexpected' }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { files, calls };
}

const h = (cookie: string) => ({ [CSRF_HEADER]: '1', cookie });

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ped-drive-'));
  dirs.push(dataDir);
  const app = await buildServer({ dataDir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  const cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  return { app, cookie, dataDir };
}

async function connect(app: Awaited<ReturnType<typeof setup>>['app'], cookie: string) {
  const cfg = await app.inject({
    method: 'PUT',
    url: '/api/drive/config',
    headers: h(cookie),
    payload: { clientId: CLIENT, clientSecret: 'shh-secret', folderPath: 'Backups / PED Grana' },
  });
  expect(cfg.statusCode).toBe(200);
  const { url } = (await app.inject({ url: '/api/drive/connect', headers: h(cookie) })).json() as {
    url: string;
  };
  const state = new URL(url).searchParams.get('state')!;
  return { url, state };
}

describe('Google Drive', () => {
  it('conecta com PKCE e só drive.file, envia para a pasta criada e guarda o token fora da auditoria', async () => {
    const g = fakeGoogle();
    const { app, cookie, dataDir } = await setup();
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/drive/config',
          headers: h(cookie),
          payload: { clientId: 'nada', clientSecret: 'x', folderPath: 'A' },
        })
      ).statusCode,
    ).toBe(400);
    const { url, state } = await connect(app, cookie);
    const p = new URL(url).searchParams;
    expect(p.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('redirect_uri')).toMatch(/\/api\/drive\/callback$/);

    // State desconhecido não conecta; o certo conecta uma única vez.
    expect((await app.inject({ url: '/api/drive/callback?code=c&state=outro' })).headers.location).toBe(
      '/?drive=expired',
    );
    const cb = await app.inject({ url: `/api/drive/callback?code=c1&state=${state}` });
    expect(cb.headers.location).toBe('/?drive=connected');
    expect((await app.inject({ url: `/api/drive/callback?code=c1&state=${state}` })).headers.location).toBe(
      '/?drive=expired',
    );
    const tokenCall = g.calls.find((c) => c.url.endsWith('/token'))!;
    expect(new URLSearchParams(tokenCall.body).get('code_verifier')).toBeTruthy();

    await app.inject({ method: 'POST', url: '/api/backups', headers: h(cookie) });
    const st = (await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) })).json();
    expect(st).toMatchObject({ connected: true, lastError: null, folderPath: 'Backups / PED Grana' });
    expect(st.lastUploadName).toMatch(/-manual\.pedbak$/);
    const backups = g.files.find((f) => f.name === 'PED Grana' && f.folder)!;
    expect(g.files.find((f) => f.name === 'Backups')!.parent).toBe('root');
    expect(g.files.some((f) => !f.folder && f.parent === backups.id)).toBe(true);
    // Pasta reaproveitada no próximo envio.
    await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) });
    expect(g.files.filter((f) => f.folder).length).toBe(2);

    // Segredos não aparecem na exportação, na auditoria nem no events.log.
    const exp = (await app.inject({ url: '/api/export/json', headers: h(cookie) })).body;
    expect(exp).not.toContain(REFRESH);
    expect(exp).not.toContain('shh-secret');
    expect(exp).toContain('connectedAt');
    expect(readFileSync(join(dataDir, 'events.log'), 'utf8')).not.toContain(REFRESH);
    const status = (await app.inject({ url: '/api/drive', headers: h(cookie) })).body;
    expect(status).not.toContain('shh-secret');

    const off = (
      await app.inject({ method: 'POST', url: '/api/drive/disconnect', headers: h(cookie) })
    ).json();
    expect(off.connected).toBe(false);
    expect(g.calls.some((c) => c.url.includes('/revoke'))).toBe(true);
    await app.close();
  });

  it('autorização revogada: desconecta e mostra o motivo', async () => {
    fakeGoogle({ refreshFails: true });
    const { app, cookie } = await setup();
    const { state } = await connect(app, cookie);
    await app.inject({ url: `/api/drive/callback?code=c1&state=${state}` });
    await app.inject({ method: 'POST', url: '/api/backups', headers: h(cookie) });
    // Força renovar o token de acesso: reinicia o cache trocando a pasta e o cliente.
    await app.inject({
      method: 'PUT',
      url: '/api/drive/config',
      headers: h(cookie),
      payload: { clientId: CLIENT, folderPath: 'Outra' },
    });
    const st = (await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) })).json();
    expect(st.connected).toBe(false);
    expect(st.lastError).toMatch(/conecte de novo/);
    await app.close();
  });
});
