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
function fakeGoogle(opts: { refreshFails?: boolean; rootHidden?: boolean } = {}) {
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
      // Backups do app em qualquer pasta, mais recentes primeiro.
      if (q.startsWith("name contains '.pedbak'"))
        return json({
          files: files
            .filter((f) => !f.folder && !f.trashed && f.name.includes('.pedbak'))
            .reverse()
            .map(({ id, parent }) => ({ id, parents: [parent] })),
        });
      const parent = /'([^']+)' in parents/.exec(q)![1];
      return json({
        files: files.filter((f) => f.parent === parent && !f.trashed).map(({ id, name }) => ({ id, name })),
      });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(body!) as { name: string; parents: string[] };
      const f = { id: `f${++n}`, name: b.name, parent: b.parents[0]!, folder: true, trashed: false };
      files.push(f);
      return json({ id: f.id });
    }
    if (u.pathname === '/drive/v3/files/root' && method === 'GET')
      return opts.rootHidden ? json({ error: { status: 'NOT_FOUND' } }, 404) : json({ id: 'root' });
    if (u.pathname.startsWith('/drive/v3/files/') && method === 'GET') {
      const f = files.find((x) => x.id === u.pathname.split('/').pop());
      return f
        ? json({
            id: f.id,
            name: f.name,
            trashed: f.trashed,
            mimeType: f.folder ? 'application/vnd.google-apps.folder' : 'application/octet-stream',
          })
        : json({ error: { status: 'NOT_FOUND' } }, 404);
    }
    if (u.pathname.startsWith('/drive/v3/files/') && method === 'PATCH') {
      const f = files.find((x) => x.id === u.pathname.split('/').pop())!;
      Object.assign(f, JSON.parse(body!) as { trashed?: boolean; name?: string });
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
    payload: { clientId: CLIENT, clientSecret: 'shh-secret', folderName: 'PED Grana - backups' },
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
          payload: { clientId: 'nada', clientSecret: 'x', folderName: 'A' },
        })
      ).statusCode,
    ).toBe(400);
    // Subpastas não: criariam pastas com nomes que o usuário já usa (o app não enxerga as dele).
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/drive/config',
          headers: h(cookie),
          payload: { clientId: CLIENT, clientSecret: 'x', folderName: 'Backups/PED' },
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
    expect(st).toMatchObject({ connected: true, lastError: null, folderName: 'PED Grana - backups' });
    expect(st.lastUploadName).toMatch(/-manual\.pedbak$/);
    // Uma pasta só, na raiz.
    const folders = () => g.files.filter((f) => f.folder);
    expect(folders()).toEqual([expect.objectContaining({ name: 'PED Grana - backups', parent: 'root' })]);
    const folder = folders()[0]!;
    expect(st.folderUrl).toBe(`https://drive.google.com/drive/folders/${folder.id}`);
    expect(g.files.some((f) => !f.folder && f.parent === folder.id)).toBe(true);
    // Pasta reaproveitada no próximo envio.
    await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) });
    expect(folders().length).toBe(1);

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
    await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) });
    // Força renovar o token de acesso: renomear a pasta reinicia o cache e fala com o Google.
    const st = (
      await app.inject({
        method: 'PUT',
        url: '/api/drive/config',
        headers: h(cookie),
        payload: { clientId: CLIENT, folderName: 'Outra' },
      })
    ).json();
    expect(st.connected).toBe(false);
    expect(st.lastError).toMatch(/conecte de novo/);
    await app.close();
  });

  it('a pasta acompanha renomeação e mudança no Drive, é renomeada pelo app e sobrevive à reconexão', async () => {
    const g = fakeGoogle();
    const { app, cookie } = await setup();
    const { state } = await connect(app, cookie);
    await app.inject({ url: `/api/drive/callback?code=c1&state=${state}` });
    await app.inject({ method: 'POST', url: '/api/backups', headers: h(cookie) });
    await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) });
    const folders = () => g.files.filter((f) => f.folder);
    const folder = folders()[0]!;
    const upload = async () =>
      (await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) })).json();

    // Renomeada e movida no Drive pelo usuário: o app segue usando a mesma e mostra o nome novo.
    Object.assign(folder, { name: 'Meus backups', parent: 'outra' });
    expect(await upload()).toMatchObject({ folderName: 'Meus backups', lastError: null });
    expect(folders().length).toBe(1);

    // Trocar o nome no app renomeia a pasta (não cria outra).
    const r = await app.inject({
      method: 'PUT',
      url: '/api/drive/folder',
      headers: h(cookie),
      payload: { folderName: 'Finanças backup' },
    });
    expect(r.json()).toMatchObject({ folderName: 'Finanças backup' });
    expect(folders()).toEqual([expect.objectContaining({ id: folder.id, name: 'Finanças backup' })]);

    // Desconectar e reconectar: os backups voltam para a mesma pasta.
    await app.inject({ method: 'POST', url: '/api/drive/disconnect', headers: h(cookie) });
    const again = (await app.inject({ url: '/api/drive/connect', headers: h(cookie) })).json() as {
      url: string;
    };
    await app.inject({
      url: `/api/drive/callback?code=c2&state=${new URL(again.url).searchParams.get('state')}`,
    });
    await upload();
    expect(folders().length).toBe(1);
    await app.close();
  });

  it.each([false, true])(
    'sem a pasta guardada, reaproveita a que já tem backups do app em vez de criar outra (raiz oculta: %s)',
    async (rootHidden) => {
      const g = fakeGoogle({ rootHidden });
      // Como numa versão anterior: pasta do app com backups, criada dentro de outra.
      g.files.push(
        { id: 'velha', name: 'PED Grana renomeada', parent: 'pai', folder: true, trashed: false },
        { id: 'b1', name: '2026-12-01-manual.pedbak', parent: 'velha', folder: false, trashed: false },
      );
      const { app, cookie } = await setup();
      const { state } = await connect(app, cookie);
      await app.inject({ url: `/api/drive/callback?code=c1&state=${state}` });
      await app.inject({ method: 'POST', url: '/api/backups', headers: h(cookie) });
      const st = (await app.inject({ method: 'POST', url: '/api/drive/upload', headers: h(cookie) })).json();
      expect(st).toMatchObject({ folderName: 'PED Grana renomeada', lastError: null });
      expect(g.files.filter((f) => f.folder).length).toBe(1);
      expect(g.files.filter((f) => !f.folder && f.parent === 'velha').length).toBeGreaterThan(1);
      await app.close();
    },
  );
});
