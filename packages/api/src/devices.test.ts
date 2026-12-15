import {
  CSRF_HEADER,
  type CaptureItem,
  type CaptureList,
  type Device,
  type DeviceCreated,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;

async function call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function send(token: string, items: Partial<CaptureItem>[]) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/captures',
    payload: { items },
    headers: { [CSRF_HEADER]: '1', authorization: `Bearer ${token}` },
  });
  return { status: res.statusCode, body: res.json() as { acked?: string[]; error?: string } };
}

const ID1 = '01JEZ0000000000000000000A1';
const ID2 = '01JEZ0000000000000000000A2';
const ID3 = '01JEZ0000000000000000000A3';
const purchase: Partial<CaptureItem> = {
  id: ID1,
  packageName: 'com.samsung.android.spay',
  postedAt: '2026-12-06T12:00:00-03:00',
  title: 'Compra aprovada',
  text: 'Compra de R$ 42,90 aprovada em PADARIA BOM PAO, cartão final 1234.',
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-dev-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('aparelhos e capturas', () => {
  let dev: DeviceCreated;

  it('pareia com a sessão e entrega o token uma vez', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/devices',
          payload: { name: 'x' },
          headers: { [CSRF_HEADER]: '1' },
        })
      ).statusCode,
    ).toBe(401);
    const r = await call('POST', '/api/devices', { name: 'Galaxy S24' });
    expect(r.status).toBe(201);
    dev = r.body as DeviceCreated;
    expect(dev.token.length).toBeGreaterThan(30);
    const list = (await call('GET', '/api/devices')).body as Device[];
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(dev.token);
  });

  it('o token só abre as rotas do aparelho', async () => {
    const h = { authorization: `Bearer ${dev.token}` };
    expect((await app.inject({ url: '/api/device', headers: h })).json()).toEqual({
      id: dev.id,
      name: 'Galaxy S24',
      kind: 'android',
    });
    expect((await app.inject({ url: '/api/transactions', headers: h })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/captures', headers: h })).statusCode).toBe(401);
    expect((await send('token-que-nao-existe-123456', [purchase])).status).toBe(401);
  });

  it('grava, interpreta e confirma; reenvio não duplica', async () => {
    const first = await send(dev.token, [
      purchase,
      {
        id: ID2,
        packageName: 'com.itau',
        postedAt: '2026-12-06T12:05:00-03:00',
        title: 'Seu código',
        text: 'Use o código 123456',
      },
    ]);
    expect(first).toEqual({ status: 200, body: { acked: [ID1, ID2] } });
    // Mesmo ID (o aparelho não recebeu o ack) e a mesma notificação com outro ID: só confirma.
    expect((await send(dev.token, [purchase, { ...purchase, id: ID3 }])).body).toEqual({ acked: [ID1, ID3] });

    const list = (await call('GET', '/api/captures')).body as CaptureList;
    expect(list.counts).toEqual({ purchase: 1, pix_out: 0, pix_in: 0, unrecognized: 0, ignored: 1 });
    expect(list.items).toHaveLength(2);
    expect(list.items.find((i) => i.id === ID1)).toMatchObject({
      appLabel: 'Samsung Wallet',
      deviceName: 'Galaxy S24',
      status: 'purchase',
      amountCents: 4290,
      merchant: 'PADARIA BOM PAO',
      cardLast4: '1234',
      title: 'Compra aprovada',
    });
    expect((await call('GET', '/api/devices')).body[0]).toMatchObject({ captures: 2, robotFiles: 0 });
    expect(((await call('GET', '/api/captures?status=ignored')).body as CaptureList).items).toHaveLength(1);
    // Parser já na versão atual: nada a reprocessar.
    expect((await call('POST', '/api/captures/reparse')).body).toEqual({ changed: 0, booked: 0 });
  });

  it('lote inválido é recusado inteiro', async () => {
    expect((await send(dev.token, [{ ...purchase, id: 'nao-e-ulid' }])).status).toBe(400);
  });

  it('revogado deixa de valer', async () => {
    expect((await call('DELETE', `/api/devices/${dev.id}`)).status).toBe(200);
    expect((await send(dev.token, [purchase])).status).toBe(401);
    expect(((await call('GET', '/api/devices')).body as Device[])[0]!.revokedAt).not.toBeNull();
  });
});

describe('APK do app Android', () => {
  it('sem APK publicado: indisponível; publicado: informa e entrega com sessão', async () => {
    expect((await call('GET', '/api/android')).body).toEqual({ available: false });
    expect((await call('GET', '/api/android/apk')).status).toBe(404);
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(dir, 'android'), { recursive: true });
    writeFileSync(join(dir, 'android', 'ped-grana.apk'), 'PK-fake');
    const meta = {
      versionName: '0.2.7',
      versionCode: 7,
      size: 7,
      sha256: 'ab',
      builtAt: '2026-12-06T08:00:00Z',
    };
    writeFileSync(join(dir, 'android', 'ped-grana.json'), JSON.stringify(meta));
    expect((await call('GET', '/api/android')).body).toEqual({ available: true, ...meta });
    const res = await app.inject({ url: '/api/android/apk', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="ped-grana-0.2.7.apk"');
    expect(res.body).toBe('PK-fake');
    expect((await app.inject({ url: '/api/android/apk' })).statusCode).toBe(401);
  });
});
