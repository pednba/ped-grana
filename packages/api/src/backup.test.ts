import { BACKUP_PASSWORD_HEADER, CSRF_HEADER, WIPE_PHRASE } from '@ped/shared';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from './server';

const PASS = 'senha-forte-123';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function server(dataDir = mkdtempSync(join(tmpdir(), 'ped-bak-')), autoBackup = false) {
  dirs.push(dataDir);
  return { app: await buildServer({ dataDir, autoBackup }), dataDir };
}
const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
const req = (method: 'GET' | 'POST', url: string, cookie?: string, payload?: object) => ({
  method,
  url,
  payload,
  headers: { [CSRF_HEADER]: '1', ...(cookie ? { cookie } : {}) },
});
const restoreReq = (file: Buffer, password: string, cookie?: string) => ({
  method: 'POST' as const,
  url: '/api/backups/restore',
  payload: file,
  headers: {
    [CSRF_HEADER]: '1',
    'content-type': 'application/octet-stream',
    [BACKUP_PASSWORD_HEADER]: encodeURIComponent(password),
    ...(cookie ? { cookie } : {}),
  },
});

async function setup(password = PASS) {
  const s = await server();
  const res = await s.app.inject(req('POST', '/api/auth/setup', undefined, { password }));
  return { ...s, cookie: cookieOf(res) };
}
const peopleNames = async (app: Awaited<ReturnType<typeof server>>['app'], cookie: string) =>
  ((await app.inject(req('GET', '/api/people', cookie))).json() as { name: string }[]).map((p) => p.name);

describe('backup e restauração', () => {
  it('cria, baixa e restaura com a senha da época; guarda uma cópia de segurança antes', async () => {
    const { app, cookie } = await setup();
    await app.inject(req('POST', '/api/people', cookie, { name: 'Rosângela', role: 'third_party' }));
    const made = await app.inject(req('POST', '/api/backups', cookie));
    expect(made.statusCode).toBe(201);
    const { name } = made.json() as { name: string };
    expect(name).toMatch(/^ped-grana-\d{8}-\d{6}-manual\.pedbak$/);

    const list = (await app.inject(req('GET', '/api/backups', cookie))).json();
    expect(list.items.map((b: { name: string }) => b.name)).toEqual([name]);
    const file = (await app.inject(req('GET', `/api/backups/${name}`, cookie))).rawPayload;
    // Nada em claro: o nome da pessoa não aparece no arquivo.
    expect(file.includes(Buffer.from('Rosângela'))).toBe(false);
    expect((await app.inject(req('GET', '/api/backups/..%2Fkeyring.json', cookie))).statusCode).toBe(404);

    // Depois do backup, mais uma pessoa; a restauração a desfaz.
    await app.inject(req('POST', '/api/people', cookie, { name: 'Depois', role: 'dependent' }));
    expect(await peopleNames(app, cookie)).toContain('Depois');

    expect((await app.inject(restoreReq(file, 'senha-errada-1', cookie))).statusCode).toBe(401);
    expect((await app.inject(restoreReq(Buffer.from('lixo'), PASS, cookie))).statusCode).toBe(422);
    const ok = await app.inject(restoreReq(file, PASS, cookie));
    expect(ok.statusCode).toBe(200);

    // Sessões encerradas: entra de novo com a senha do backup.
    expect((await app.inject(req('GET', '/api/people', cookie))).statusCode).toBe(401);
    const again = cookieOf(await app.inject(req('POST', '/api/auth/unlock', undefined, { password: PASS })));
    const names = await peopleNames(app, again);
    expect(names).toContain('Rosângela');
    expect(names).not.toContain('Depois');
    const kinds = (await app.inject(req('GET', '/api/backups', again)))
      .json()
      .items.map((b: { kind: string }) => b.kind);
    expect(kinds).toContain('safety');
    await app.close();
  });

  it('confere o backup sem trocar nada: abre a cópia, checa e conta; arquivo estragado ou de outra senha', async () => {
    const { app, cookie, dataDir } = await setup();
    await app.inject(req('POST', '/api/people', cookie, { name: 'Fulano Beltrano', role: 'dependent' }));
    const made = (await app.inject(req('POST', '/api/backups', cookie))).json();
    // O backup manual já sai conferido.
    expect(made.check).toMatchObject({ status: 'ok', transactions: 0, accounts: 0, attachments: 0 });
    const again = (await app.inject(req('POST', `/api/backups/${made.name}/check`, cookie))).json();
    expect(again.status).toBe('ok');
    const listed = (await app.inject(req('GET', '/api/backups', cookie))).json().items[0];
    expect(listed.check.status).toBe('ok');
    // Nenhuma cópia temporária fica para trás e o banco atual segue igual.
    expect(readdirSync(join(dataDir, 'backups')).filter((n) => !n.endsWith('.pedbak'))).toEqual([
      '.checks.json',
    ]);
    expect(await peopleNames(app, cookie)).toContain('Fulano Beltrano');

    // Um byte trocado no meio do banco: estragado.
    const path = join(dataDir, 'backups', made.name);
    const buf = readFileSync(path);
    buf[buf.length - 100] = buf[buf.length - 100]! ^ 0xff;
    writeFileSync(path, buf);
    expect((await app.inject(req('POST', `/api/backups/${made.name}/check`, cookie))).json().status).toBe(
      'damaged',
    );

    // Depois de trocar a senha, o backup antigo só abre com a senha da época.
    const second = (await app.inject(req('POST', '/api/backups', cookie))).json();
    const kr = join(dataDir, 'keyring.json');
    const original = readFileSync(kr, 'utf8');
    writeFileSync(kr, original.replace(/"salt":"[^"]+"/, '"salt":"outro"'));
    expect((await app.inject(req('POST', `/api/backups/${second.name}/check`, cookie))).json().status).toBe(
      'other_password',
    );
    writeFileSync(kr, original);
    expect((await app.inject(req('POST', '/api/backups/nao-existe/check', cookie))).statusCode).toBe(404);
    await app.close();
  });

  it('instalação nova restaura sem login, com a senha do backup', async () => {
    const a = await setup('senha-antiga-99');
    await a.app.inject(req('POST', '/api/people', a.cookie, { name: 'Ana', role: 'dependent' }));
    const { name } = (await a.app.inject(req('POST', '/api/backups', a.cookie))).json() as { name: string };
    const file = readFileSync(join(a.dataDir, 'backups', name));
    await a.app.close();

    const b = await server();
    expect((await b.app.inject(restoreReq(file, 'senha-antiga-99'))).statusCode).toBe(200);
    expect((await b.app.inject({ url: '/api/auth/state' })).json().initialized).toBe(true);
    const c = cookieOf(
      await b.app.inject(req('POST', '/api/auth/unlock', undefined, { password: 'senha-antiga-99' })),
    );
    expect(await peopleNames(b.app, c)).toContain('Ana');
    // Já iniciado: restaurar exige sessão.
    expect((await b.app.inject(restoreReq(file, 'senha-antiga-99'))).statusCode).toBe(401);
    await b.app.close();
  });

  it('backup automático ao desbloquear', async () => {
    const { app, dataDir } = await server(undefined, true);
    await app.inject(req('POST', '/api/auth/setup', undefined, { password: PASS }));
    await new Promise((r) => setTimeout(r, 50));
    expect(readdirSync(join(dataDir, 'backups')).some((n) => n.endsWith('-auto.pedbak'))).toBe(true);
    await app.close();
  });
});

describe('exportação e apagar tudo', () => {
  it('exporta JSON e CSV (zip) e registra o evento sem dados', async () => {
    const { app, cookie, dataDir } = await setup();
    await app.inject(req('POST', '/api/people', cookie, { name: 'Rosângela', role: 'third_party' }));
    const json = await app.inject(req('GET', '/api/export/json', cookie));
    expect(json.headers['content-disposition']).toMatch(/attachment; filename="ped-grana-.*\.json"/);
    const data = json.json() as { tables: Record<string, { name?: string }[]> };
    expect(data.tables.people!.map((p) => p.name)).toContain('Rosângela');
    expect(data.tables.audit_context).toBeUndefined();
    const csv = await app.inject(req('GET', '/api/export/csv', cookie));
    expect(csv.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const log = readFileSync(join(dataDir, 'events.log'), 'utf8');
    expect(log).toMatch(/"event":"export","format":"json"/);
    expect(log).not.toMatch(/Rosângela/);
    await app.close();
  });

  it('apaga tudo com senha e frase; os backups ficam, salvo se pedido', async () => {
    const { app, cookie, dataDir } = await setup();
    await app.inject(req('POST', '/api/backups', cookie));
    const wipe = (body: object) => app.inject(req('POST', '/api/data/wipe', cookie, body));
    expect((await wipe({ password: PASS, confirm: 'apagar' })).statusCode).toBe(400);
    expect((await wipe({ password: 'errada-123456', confirm: WIPE_PHRASE })).statusCode).toBe(401);
    expect((await wipe({ password: PASS, confirm: WIPE_PHRASE })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/state' })).json()).toMatchObject({
      initialized: false,
      authenticated: false,
    });
    expect(existsSync(join(dataDir, 'ped.db'))).toBe(false);
    expect(readdirSync(join(dataDir, 'backups')).filter((n) => n.endsWith('.pedbak'))).toHaveLength(1);
    expect(readFileSync(join(dataDir, 'events.log'), 'utf8')).toMatch(/"event":"wipe"/);
    await app.close();
  });
});
