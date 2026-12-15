import {
  ATTACHMENT_MAX_BYTES,
  BACKUP_PASSWORD_HEADER,
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type AttachmentInfo,
} from '@ped/shared';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { contentDisposition, decryptAttachment, encryptAttachment, sniffMime } from './attachments';
import { buildServer } from './server';

const PASS = 'senha-forte-123';
let app: FastifyInstance;
let cookie: string;
let dir: string;
let txId: string;

const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-att-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  cookie = cookieOf(
    await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { password: PASS },
      headers: { [CSRF_HEADER]: '1' },
    }),
  );
  txId = (
    await call('POST', '/api/transactions', {
      direction: 'debit',
      amountCents: 4590,
      date: '2026-03-01',
      description: 'Farmácia Central',
    })
  ).body.id as string;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
const send = (bytes: Buffer, name?: string, id = txId) =>
  app.inject({
    method: 'POST',
    url: `/api/transactions/${id}/attachments`,
    payload: bytes,
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      ...(name ? { [FILE_NAME_HEADER]: encodeURIComponent(name) } : {}),
    },
  });

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('conteúdo-secreto-da-foto')]);
const PDF = Buffer.from('%PDF-1.7\nrecibo do condomínio\n%%EOF');
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), randomBytes(32)]);

describe('formato e cifra', () => {
  it('reconhece o formato pelos bytes, não pelo nome', () => {
    expect(sniffMime(JPEG)).toBe('image/jpeg');
    expect(sniffMime(PDF)).toBe('application/pdf');
    expect(sniffMime(HEIC)).toBe('image/heic');
    expect(sniffMime(Buffer.from('\x89PNG\r\n\x1a\n....', 'latin1'))).toBe('image/png');
    expect(sniffMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(sniffMime(Buffer.from('<html>%PDF-'))).toBeNull();
    expect(sniffMime(Buffer.from('MZ\x90\0'))).toBeNull();
  });

  it('cifra com AES-256-GCM amarrado ao id do anexo', () => {
    const key = randomBytes(32);
    const box = encryptAttachment(key, 'A1', 'nota.pdf', PDF);
    expect(box.includes(PDF)).toBe(false);
    expect(box.includes(Buffer.from('nota.pdf'))).toBe(false);
    expect(decryptAttachment(key, 'A1', box)).toEqual({ name: 'nota.pdf', content: PDF });
    expect(() => decryptAttachment(key, 'A2', box)).toThrow();
    expect(() => decryptAttachment(randomBytes(32), 'A1', box)).toThrow();
  });

  it('Content-Disposition com reserva ASCII e nome UTF-8', () => {
    expect(contentDisposition('attachment', 'Recibo café "1".jpg')).toBe(
      `attachment; filename="Recibo cafe _1_.jpg"; filename*=UTF-8''Recibo%20caf%C3%A9%20%221%22.jpg`,
    );
  });
});

describe('comprovantes (4.5)', () => {
  let jpegId: string;

  it('anexa, lista e baixa com o tipo certo; no disco fica só o arquivo cifrado', async () => {
    const res = await send(JPEG, 'Recibo café.jpg');
    expect(res.statusCode).toBe(201);
    const a = res.json() as AttachmentInfo;
    jpegId = a.id;
    expect(a).toMatchObject({
      transactionId: txId,
      fileName: 'Recibo café.jpg',
      mime: 'image/jpeg',
      size: JPEG.length,
    });
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);

    const files = readdirSync(join(dir, 'attachments'));
    expect(files).toEqual([`${a.id}.pedatt`]);
    const onDisk = readFileSync(join(dir, 'attachments', files[0]!));
    expect(onDisk.includes(Buffer.from('conteúdo-secreto'))).toBe(false);
    expect(onDisk.includes(Buffer.from('Recibo'))).toBe(false);

    const list = (await call('GET', `/api/transactions/${txId}/attachments`)).body as AttachmentInfo[];
    expect(list.map((x) => x.id)).toEqual([a.id]);

    const dl = await app.inject({ method: 'GET', url: `/api/attachments/${a.id}`, headers: { cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('image/jpeg');
    expect(dl.headers['content-disposition']).toContain(`filename*=UTF-8''Recibo%20caf%C3%A9.jpg`);
    expect(dl.headers['content-disposition']!.startsWith('attachment;')).toBe(true);
    expect(dl.rawPayload.equals(JPEG)).toBe(true);
    const inline = await app.inject({
      method: 'GET',
      url: `/api/attachments/${a.id}?inline=1`,
      headers: { cookie },
    });
    expect(inline.headers['content-disposition']!.startsWith('inline;')).toBe(true);
  });

  it('recusa formato falso, repetido, grande demais e lançamento inexistente', async () => {
    expect((await send(Buffer.from('não sou um pdf'), 'nota.pdf')).statusCode).toBe(415);
    expect((await send(JPEG, 'outra.jpg')).statusCode).toBe(409);
    const big = Buffer.alloc(ATTACHMENT_MAX_BYTES + 1, 0);
    PDF.copy(big);
    expect((await send(big, 'grande.pdf')).statusCode).toBe(413);
    expect((await send(PDF, 'x.pdf', '01ZZZZZZZZZZZZZZZZZZZZZZZZ')).statusCode).toBe(404);
    const heic = await send(HEIC, 'IMG_0001.HEIC');
    expect((heic.json() as AttachmentInfo).mime).toBe('image/heic');
    // Sem nome: nome genérico pela extensão do formato.
    expect(((await send(PDF)).json() as AttachmentInfo).fileName).toBe('comprovante.pdf');
    // HEIC e PDF não abrem dentro da página: sempre download.
    const dl = await app.inject({
      method: 'GET',
      url: `/api/attachments/${(heic.json() as AttachmentInfo).id}?inline=1`,
      headers: { cookie },
    });
    expect(dl.headers['content-disposition']!.startsWith('attachment;')).toBe(true);
  });

  it('remove só logicamente e registra tudo na auditoria com o ator user', async () => {
    expect((await call('DELETE', `/api/attachments/${jpegId}`)).status).toBe(200);
    expect((await call('DELETE', `/api/attachments/${jpegId}`)).status).toBe(404);
    const list = (await call('GET', `/api/transactions/${txId}/attachments`)).body as AttachmentInfo[];
    expect(list.map((x) => x.id)).not.toContain(jpegId);
    expect(
      (await app.inject({ method: 'GET', url: `/api/attachments/${jpegId}`, headers: { cookie } }))
        .statusCode,
    ).toBe(404);
    // O arquivo cifrado continua no disco.
    expect(existsSync(join(dir, 'attachments', `${jpegId}.pedatt`))).toBe(true);

    const exp = (
      await app.inject({ method: 'GET', url: '/api/export/json', headers: { cookie } })
    ).json() as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    const audit = exp.tables.audit_log!.filter((r) => r.entity === 'attachments' && r.entity_id === jpegId);
    expect(audit.map((r) => [r.action, r.actor])).toEqual([
      ['insert', 'user'],
      ['update', 'user'],
    ]);
    // A chave dos anexos fica em `secrets`, fora da exportação e da auditoria.
    expect(exp.tables.secrets).toBeUndefined();
    expect(JSON.stringify(exp)).not.toContain('Recibo café');
  });

  it('exige sessão', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/transactions/${txId}/attachments` });
    expect(res.statusCode).toBe(401);
  });

  it('o backup leva os comprovantes cifrados e a restauração os traz de volta', async () => {
    const pdf = (
      await send(Buffer.concat([PDF, Buffer.from('v2')]), 'Condomínio março.pdf')
    ).json() as AttachmentInfo;
    const made = await app.inject({
      method: 'POST',
      url: '/api/backups',
      headers: { [CSRF_HEADER]: '1', cookie },
    });
    expect(made.statusCode).toBe(201);
    const { name } = made.json() as { name: string };
    const file = (await app.inject({ method: 'GET', url: `/api/backups/${name}`, headers: { cookie } }))
      .rawPayload;
    expect(file.includes(Buffer.from('recibo do condomínio'))).toBe(false);

    // Some com a pasta de anexos; a restauração devolve.
    rmSync(join(dir, 'attachments'), { recursive: true, force: true });
    const ok = await app.inject({
      method: 'POST',
      url: '/api/backups/restore',
      payload: file,
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [BACKUP_PASSWORD_HEADER]: encodeURIComponent(PASS),
      },
    });
    expect(ok.statusCode).toBe(200);
    cookie = cookieOf(
      await app.inject({
        method: 'POST',
        url: '/api/auth/unlock',
        payload: { password: PASS },
        headers: { [CSRF_HEADER]: '1' },
      }),
    );
    const dl = await app.inject({ method: 'GET', url: `/api/attachments/${pdf.id}`, headers: { cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.rawPayload.equals(Buffer.concat([PDF, Buffer.from('v2')]))).toBe(true);
    const list = (await call('GET', `/api/transactions/${txId}/attachments`)).body as AttachmentInfo[];
    expect(list.find((x) => x.id === pdf.id)?.fileName).toBe('Condomínio março.pdf');
    // O removido continua removido, mas o arquivo voltou junto.
    expect(existsSync(join(dir, 'attachments', `${jpegId}.pedatt`))).toBe(true);
  });
});
