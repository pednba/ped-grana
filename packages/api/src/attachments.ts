/**
 * Comprovantes anexados ao lançamento (marco 4.5, documento interno seções 5 e 10).
 *
 * - **Formato**: só JPEG, PNG, WebP, HEIC e PDF, reconhecidos pelos bytes iniciais (o nome e o content-type
 *   do navegador não contam). Até `ATTACHMENT_MAX_BYTES` por arquivo e `ATTACHMENTS_TOTAL_MAX_BYTES` no total.
 * - **Cifra**: cada arquivo vai para `<dataDir>/attachments/<id>.pedatt` cifrado com AES-256-GCM. São duas
 *   partes, cada uma com IV aleatório próprio e o id do anexo como dado autenticado (trocar arquivos de lugar
 *   falha na leitura): os metadados (nome original), lidos sozinhos na listagem, e o conteúdo.
 * - **Chave**: 32 bytes aleatórios criados no primeiro anexo e guardados na tabela `secrets`, dentro do banco
 *   SQLCipher. Só existe em claro na memória com o banco destravado; nunca vai para disco fora do banco, para
 *   a auditoria (secrets não é auditada) nem para a exportação. Como viaja dentro do banco, o backup e a
 *   restauração levam a chave junto, protegida pela senha do app (o envelope do backup).
 * - **Integridade**: o sha256 do conteúdo em claro fica na tabela e é conferido ao baixar.
 * - **Rastreável**: inclusão e exclusão (lógica) passam por `withActor('user')`, então vão para o audit_log.
 *   O arquivo de um comprovante removido continua no disco (e no backup); nada é apagado de verdade.
 * - **Logs**: nenhum nome de arquivo nem conteúdo; o nome original só existe dentro do arquivo cifrado.
 */
import { ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_TOTAL_MAX_BYTES,
  FILE_NAME_HEADER,
  type AttachmentInfo,
  type AttachmentMime,
} from '@ped/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { HttpError, notFound } from './errors';

const { attachments: a, transactions: t, secrets } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const SECRET_KEY = 'attachments.key';
const MAGIC = Buffer.from('PEDATT1\n', 'latin1');
const FILE_RE = /^[0-9A-HJKMNP-TV-Z]{26}\.pedatt$/;
const IV = 12;
const TAG = 16;

export const ATTACHMENTS_DIR = 'attachments';
export const attachmentsDirOf = (dataDir: string) => join(dataDir, ATTACHMENTS_DIR);
/** Nome do arquivo cifrado no disco (o que vai em `path_encrypted`, relativo à pasta de anexos). */
export const isAttachmentFile = (name: string) => FILE_RE.test(name);

// ---------------------------------------------------------------------------------------------------------
// Formato

const EXT: Record<AttachmentMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/pdf': 'pdf',
};
/** Marcas do contêiner ISO (ftyp) usadas por fotos HEIF/HEIC de celular. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);

/** Formato pelos bytes iniciais; null se não é um dos aceitos. */
export function sniffMime(b: Buffer): AttachmentMime | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  if (
    b.length >= 12 &&
    b.subarray(4, 8).toString('latin1') === 'ftyp' &&
    HEIF_BRANDS.has(b.subarray(8, 12).toString('latin1'))
  )
    return 'image/heic';
  if (b.length >= 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return (
    name
      .split(/[\\/]/)
      .pop()!
      .replace(/\p{Cc}/gu, '')
      .trim()
      .slice(0, 200) || null
  );
}

// ---------------------------------------------------------------------------------------------------------
// Chave e cifra

/** Chave dos anexos (cria na primeira vez). Exige o banco aberto, ou seja, destravado. */
export function attachmentKey(db: Db, create = true): Buffer | null {
  const row = db.select().from(secrets).where(eq(secrets.key, SECRET_KEY)).get();
  if (row) return Buffer.from(row.value, 'base64');
  if (!create) return null;
  const key = randomBytes(32);
  db.insert(secrets)
    .values({ key: SECRET_KEY, value: key.toString('base64') })
    .onConflictDoNothing()
    .run();
  // Se outra requisição criou antes, vale a que ficou gravada.
  return Buffer.from(db.select().from(secrets).where(eq(secrets.key, SECRET_KEY)).get()!.value, 'base64');
}

function seal(key: Buffer, aad: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}

function open(key: Buffer, aad: Buffer, box: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, box.subarray(0, IV));
  d.setAAD(aad);
  d.setAuthTag(box.subarray(IV, IV + TAG));
  return Buffer.concat([d.update(box.subarray(IV + TAG)), d.final()]);
}

/** `MAGIC | u32 tamanho da caixa de metadados | caixa(metadados) | caixa(conteúdo)`. */
export function encryptAttachment(key: Buffer, id: string, name: string, content: Buffer): Buffer {
  const meta = seal(key, Buffer.from(`${id}:meta`), Buffer.from(JSON.stringify({ name }), 'utf8'));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(meta.length);
  return Buffer.concat([MAGIC, len, meta, seal(key, Buffer.from(`${id}:data`), content)]);
}

const corrupt = () => new HttpError(500, 'comprovante danificado ou de outro banco');

/** Só os metadados (lê o começo do arquivo, sem decifrar o conteúdo). */
function readMeta(key: Buffer, id: string, path: string): { name: string } {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length + 4);
    if (
      readSync(fd, head, 0, head.length, 0) !== head.length ||
      !head.subarray(0, MAGIC.length).equals(MAGIC)
    )
      throw corrupt();
    const len = head.readUInt32BE(MAGIC.length);
    if (len > 64 * 1024) throw corrupt();
    const box = Buffer.alloc(len);
    if (readSync(fd, box, 0, len, head.length) !== len) throw corrupt();
    return JSON.parse(open(key, Buffer.from(`${id}:meta`), box).toString('utf8')) as { name: string };
  } finally {
    closeSync(fd);
  }
}

export function decryptAttachment(key: Buffer, id: string, file: Buffer): { name: string; content: Buffer } {
  if (file.length < MAGIC.length + 4 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw corrupt();
  const len = file.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4;
  if (start + len > file.length) throw corrupt();
  try {
    const meta = JSON.parse(
      open(key, Buffer.from(`${id}:meta`), file.subarray(start, start + len)).toString('utf8'),
    ) as { name: string };
    const content = open(key, Buffer.from(`${id}:data`), file.subarray(start + len));
    return { name: meta.name, content };
  } catch {
    throw corrupt();
  }
}

// ---------------------------------------------------------------------------------------------------------
// Operações

type Row = typeof a.$inferSelect;

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function liveTx(db: Db, id: string) {
  const tx = db.select({ id: t.id, deletedAt: t.deletedAt }).from(t).where(eq(t.id, id)).get();
  if (!tx) throw notFound('lançamento');
  return tx;
}

function info(dir: string, r: Row, key: Buffer | null): AttachmentInfo {
  let fileName = `comprovante.${EXT[r.mime as AttachmentMime] ?? 'bin'}`;
  const path = join(dir, r.pathEncrypted);
  if (key && isAttachmentFile(r.pathEncrypted) && existsSync(path)) {
    try {
      fileName = readMeta(key, r.id, path).name || fileName;
    } catch {
      /* arquivo danificado: fica o nome genérico; o download acusa o erro */
    }
  }
  return {
    id: r.id,
    transactionId: r.transactionId,
    fileName,
    mime: r.mime as AttachmentMime,
    size: r.size,
    sha256: r.sha256,
    createdAt: r.createdAt,
  };
}

export function listAttachments(db: Db, dir: string, txId: string): AttachmentInfo[] {
  liveTx(db, txId);
  const rows = db
    .select()
    .from(a)
    .where(and(eq(a.transactionId, txId), isNull(a.deletedAt)))
    .orderBy(a.createdAt, a.id)
    .all();
  const key = rows.length ? attachmentKey(db, false) : null;
  return rows.map((r) => info(dir, r, key));
}

export function addAttachment(
  db: Db,
  dir: string,
  txId: string,
  content: Buffer,
  rawName: string | null,
): AttachmentInfo {
  const tx = liveTx(db, txId);
  if (tx.deletedAt) throw new HttpError(409, 'lançamento excluído; restaure-o antes de anexar');
  if (!content.length) throw new HttpError(400, 'arquivo vazio');
  if (content.length > ATTACHMENT_MAX_BYTES) throw new HttpError(413, 'o comprovante passa de 10 MB');
  const mime = sniffMime(content);
  if (!mime) throw new HttpError(415, 'formato não aceito: envie foto (JPEG, PNG, WebP, HEIC) ou PDF');
  const hash = sha256(content);
  const dup = db
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.transactionId, txId), eq(a.sha256, hash), isNull(a.deletedAt)))
    .get();
  if (dup) throw new HttpError(409, 'este comprovante já está anexado ao lançamento');
  const used =
    db
      .select({ s: sql<number>`coalesce(sum(${a.size}), 0)` })
      .from(a)
      .get()?.s ?? 0;
  if (used + content.length > ATTACHMENTS_TOTAL_MAX_BYTES)
    throw new HttpError(413, 'espaço de comprovantes esgotado (300 MB)');

  const id = ulid();
  const file = `${id}.pedatt`;
  const name = cleanName(rawName) ?? `comprovante.${EXT[mime]}`;
  const key = attachmentKey(db)!;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.tmp-${id}`);
  writeFileSync(tmp, encryptAttachment(key, id, name, content), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, join(dir, file));
  try {
    withActor(db, 'user', (w) =>
      w
        .insert(a)
        .values({ id, transactionId: txId, pathEncrypted: file, sha256: hash, mime, size: content.length })
        .run(),
    );
  } catch (e) {
    rmSync(join(dir, file), { force: true });
    throw e;
  }
  return info(dir, db.select().from(a).where(eq(a.id, id)).get()!, key);
}

function liveRow(db: Db, id: string): Row {
  const r = db.select().from(a).where(eq(a.id, id)).get();
  if (!r || r.deletedAt) throw notFound('comprovante');
  return r;
}

export function readAttachment(
  db: Db,
  dir: string,
  id: string,
): { name: string; mime: AttachmentMime; content: Buffer } {
  const r = liveRow(db, id);
  const key = attachmentKey(db, false);
  const path = join(dir, r.pathEncrypted);
  if (!key || !isAttachmentFile(r.pathEncrypted) || !existsSync(path))
    throw new HttpError(410, 'o arquivo do comprovante não está no servidor');
  const { name, content } = decryptAttachment(key, r.id, readFileSync(path));
  if (sha256(content) !== r.sha256) throw corrupt();
  return { name, mime: r.mime as AttachmentMime, content };
}

/** Exclusão lógica (o arquivo cifrado fica, como o resto do histórico). */
export function removeAttachment(db: Db, id: string): void {
  liveRow(db, id);
  withActor(db, 'user', (w) =>
    w
      .update(a)
      .set({ deletedAt: NOW, version: sql`${a.version} + 1`, updatedAt: NOW })
      .where(and(eq(a.id, id), isNull(a.deletedAt)))
      .run(),
  );
}

/** `Content-Disposition` com nome ASCII de reserva e o nome real em UTF-8 (RFC 6266/5987). */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii =
    name
      .normalize('NFD')
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/["\\;]/g, '_') || 'comprovante';
  const utf8 = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** Imagens que o navegador mostra direto; o resto (PDF, HEIC) só baixa. */
const INLINE = new Set<AttachmentMime>(['image/jpeg', 'image/png', 'image/webp']);

export function registerAttachments(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
  dataDir: string,
): void {
  const dir = attachmentsDirOf(dataDir);
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get<P>('/api/transactions/:id/attachments', opts, async (req) =>
    listAttachments(getDb(), dir, req.params.id),
  );
  app.post<P>(
    '/api/transactions/:id/attachments',
    // Um pouco acima do limite para responder 413 com a mensagem própria em vez do erro genérico.
    { preHandler: auth, bodyLimit: ATTACHMENT_MAX_BYTES + 1024 },
    async (req: FastifyRequest<P>, reply) => {
      if (!Buffer.isBuffer(req.body))
        throw new HttpError(415, 'envie o arquivo como application/octet-stream');
      const out = addAttachment(getDb(), dir, req.params.id, req.body, cleanHeader(req));
      return reply.code(201).send(out);
    },
  );
  app.get<P & { Querystring: { inline?: string } }>('/api/attachments/:id', opts, async (req, reply) => {
    const f = readAttachment(getDb(), dir, req.params.id);
    const inline = req.query.inline === '1' && INLINE.has(f.mime);
    return reply
      .header('content-type', f.mime)
      .header('content-disposition', contentDisposition(inline ? 'inline' : 'attachment', f.name))
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(f.content);
  });
  app.delete<P>('/api/attachments/:id', opts, async (req) => {
    removeAttachment(getDb(), req.params.id);
    return { ok: true };
  });
}

function cleanHeader(req: FastifyRequest): string | null {
  const h = req.headers[FILE_NAME_HEADER];
  return typeof h === 'string' ? h : null;
}
