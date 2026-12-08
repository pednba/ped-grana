/**
 * Fase 2, marco 2.0 (documento interno, seção 8): aparelhos pareados e notificações capturadas.
 *
 * - O pareamento acontece de dentro do app já logado (sessão): o token nasce aqui, vai uma única vez para o
 *   aparelho e no banco fica só o hash.
 * - O token do celular só abre `POST /api/captures` e `GET /api/device`; o do computador (Fase 3) só
 *   `GET /api/device` e as rotas `/api/device/*` do robô (automation.ts). Nenhum dá acesso a mais nada.
 * - Cada notificação vira um `raw_record` imutável (o conteúdo fica no banco cifrado e nunca vai para o log)
 *   e uma linha em `captures` com a interpretação, que pode ser refeita.
 */
import { ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { NOTIFICATION_PARSER_VERSION, parseNotification } from '@ped/importers';
import {
  CAPTURE_STATUSES,
  captureAppLabel,
  captureBatchBody,
  deviceCreateBody,
  type CaptureAck,
  type CaptureItem,
  type CaptureList,
  type CaptureStatus,
  type Device,
  type DeviceCreated,
  type DeviceKind,
} from '@ped/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { materializeCaptures } from './captured';
import type { DeviceKeys } from './device-keys';
import { notFound } from './errors';

const { devices, captures, rawRecords } = schema;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const HOUR = 3600_000;

interface Payload {
  title: string;
  text: string;
  bigText?: string;
  subText?: string;
}

/** Mesma notificação (reenviada pelo sistema ou por outro ID) ⇒ mesma impressão digital. */
export const captureFingerprint = (c: CaptureItem) =>
  `notif:${sha256([c.packageName, c.postedAt, c.title, c.text, c.bigText ?? ''].join('\u0000'))}`;

/**
 * Autenticação do aparelho pelo token; banco trancado ⇒ 503 (o aparelho tenta de novo depois). Com `kind`, o
 * token de outro tipo de aparelho recebe 403 (o celular não usa as rotas do robô e vice-versa).
 */
export function authDevice(
  getDb: () => Db | null,
  req: FastifyRequest,
  reply: FastifyReply,
  kind?: DeviceKind,
) {
  const d = getDb();
  if (!d) {
    void reply.code(503).send({ error: 'servidor trancado: entre no app para destravar' });
    return null;
  }
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization ?? '');
  const dev = m
    ? d
        .select()
        .from(devices)
        .where(and(eq(devices.tokenHash, sha256(m[1]!)), isNull(devices.revokedAt)))
        .get()
    : undefined;
  if (!dev) {
    void reply.code(401).send({ error: 'aparelho não pareado ou revogado' });
    return null;
  }
  if (kind && dev.kind !== kind) {
    void reply.code(403).send({ error: 'este aparelho não pode usar esta função' });
    return null;
  }
  if (!dev.lastSeenAt || Date.now() - Date.parse(dev.lastSeenAt) > HOUR) {
    withActor(d, `device:${dev.id}`, (tx) =>
      tx
        .update(devices)
        .set({ lastSeenAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        .where(eq(devices.id, dev.id))
        .run(),
    );
  }
  return { db: d, dev };
}

export function registerDevices(
  app: FastifyInstance,
  getDb: () => Db | null,
  auth: preHandlerHookHandler,
  keys?: DeviceKeys,
) {
  const db = () => getDb()!;
  const deviceOf = (req: FastifyRequest, reply: FastifyReply, kind?: DeviceKind) =>
    authDevice(getDb, req, reply, kind);

  // ---- Pareamento e gestão (sessão do usuário) ----

  app.post('/api/devices', { preHandler: auth }, async (req, reply) => {
    const { name, kind } = deviceCreateBody.parse(req.body);
    const token = randomBytes(32).toString('base64url');
    const id = ulid();
    withActor(db(), 'user', (tx) =>
      tx
        .insert(devices)
        .values({ id, name, kind, tokenHash: sha256(token) })
        .run(),
    );
    req.log.info({ event: 'device_paired', deviceId: id, kind }, 'aparelho pareado');
    return reply.code(201).send({ id, name, token } satisfies DeviceCreated);
  });

  app.get('/api/devices', { preHandler: auth }, async (): Promise<Device[]> => {
    const count = sql<number>`(SELECT count(*) FROM captures c WHERE c.device_id = "devices"."id")`;
    return db()
      .select({
        id: devices.id,
        name: devices.name,
        kind: devices.kind,
        createdAt: devices.createdAt,
        lastSeenAt: devices.lastSeenAt,
        revokedAt: devices.revokedAt,
        captures: count,
      })
      .from(devices)
      .orderBy(desc(devices.createdAt))
      .all()
      .map((d) => ({ ...d, biometricUnlock: !d.revokedAt && !!keys?.has(d.id) }));
  });

  /** Revoga (não apaga: as capturas continuam ligadas ao aparelho). */
  app.delete<{ Params: { id: string } }>('/api/devices/:id', { preHandler: auth }, async (req) => {
    const dev = db().select().from(devices).where(eq(devices.id, req.params.id)).get();
    if (!dev) throw notFound('aparelho');
    if (!dev.revokedAt) {
      const at = new Date().toISOString();
      withActor(db(), 'user', (tx) =>
        tx
          .update(devices)
          .set({ revokedAt: at, updatedAt: at, version: dev.version + 1 })
          .where(eq(devices.id, dev.id))
          .run(),
      );
      req.log.info({ event: 'device_revoked', deviceId: dev.id }, 'aparelho revogado');
    }
    keys?.remove(dev.id);
    return { ok: true };
  });

  // ---- Rotas do aparelho (token) ----

  /** O aparelho confere se o token ainda vale. */
  app.get('/api/device', async (req, reply) => {
    const ctx = deviceOf(req, reply);
    if (!ctx) return reply;
    return { id: ctx.dev.id, name: ctx.dev.name, kind: ctx.dev.kind };
  });

  app.post('/api/captures', async (req, reply) => {
    const ctx = deviceOf(req, reply, 'android');
    if (!ctx) return reply;
    const { items } = captureBatchBody.parse(req.body);
    const acked: string[] = [];
    let created = 0;
    withActor(ctx.db, `device:${ctx.dev.id}`, (tx) => {
      for (const c of items) {
        if (tx.select({ id: captures.id }).from(captures).where(eq(captures.id, c.id)).get()) {
          acked.push(c.id);
          continue;
        }
        const fingerprint = captureFingerprint(c);
        // A mesma notificação já chegou com outro ID (reenvio do sistema): nada a gravar.
        if (
          tx
            .select({ id: rawRecords.id })
            .from(rawRecords)
            .where(eq(rawRecords.fingerprint, fingerprint))
            .get()
        ) {
          acked.push(c.id);
          continue;
        }
        const parsed = parseNotification(c);
        const rawId = ulid();
        const payload: Payload = { title: c.title, text: c.text, bigText: c.bigText, subText: c.subText };
        tx.insert(rawRecords)
          .values({
            id: rawId,
            source: 'notification',
            sourceApp: c.packageName,
            receivedAt: new Date().toISOString(),
            // O banco inteiro é cifrado (SQLCipher); o conteúdo nunca sai daqui para o log.
            payloadEncrypted: JSON.stringify(payload),
            fingerprint,
            parsedJson: JSON.stringify(parsed),
            confidence: parsed.status === 'purchase' ? 0.7 : 0,
          })
          .run();
        tx.insert(captures)
          .values({
            id: c.id,
            rawRecordId: rawId,
            deviceId: ctx.dev.id,
            packageName: c.packageName,
            postedAt: new Date(c.postedAt).toISOString(),
            ...parsed,
          })
          .run();
        acked.push(c.id);
        created++;
      }
    });
    const booked = created ? materializeCaptures(db()) : 0;
    // Só contagens no log (nada de texto, valor ou estabelecimento).
    req.log.info(
      { event: 'captures', deviceId: ctx.dev.id, received: items.length, created, booked },
      'capturas recebidas',
    );
    return { acked } satisfies CaptureAck;
  });

  // ---- Consulta e reprocessamento (sessão do usuário) ----

  app.get<{ Querystring: { limit?: string; status?: string } }>(
    '/api/captures',
    { preHandler: auth },
    async (req): Promise<CaptureList> => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
      const status = (CAPTURE_STATUSES as readonly string[]).includes(req.query.status ?? '')
        ? (req.query.status as CaptureStatus)
        : undefined;
      const rows = db()
        .select({ c: captures, deviceName: devices.name, payload: rawRecords.payloadEncrypted })
        .from(captures)
        .innerJoin(devices, eq(devices.id, captures.deviceId))
        .innerJoin(rawRecords, eq(rawRecords.id, captures.rawRecordId))
        .where(status ? eq(captures.status, status) : undefined)
        .orderBy(desc(captures.postedAt))
        .limit(limit)
        .all();
      const counts = Object.fromEntries(CAPTURE_STATUSES.map((s) => [s, 0])) as Record<CaptureStatus, number>;
      for (const r of db()
        .select({ status: captures.status, n: sql<number>`count(*)` })
        .from(captures)
        .groupBy(captures.status)
        .all())
        counts[r.status] = r.n;
      return {
        counts,
        items: rows.map(({ c, deviceName, payload }) => {
          const p = JSON.parse(payload ?? '{}') as Partial<Payload>;
          return {
            id: c.id,
            deviceName,
            packageName: c.packageName,
            appLabel: captureAppLabel(c.packageName),
            postedAt: c.postedAt,
            title: p.title ?? '',
            text: p.bigText || p.text || '',
            status: c.status,
            parser: c.parser ?? '',
            parserVersion: c.parserVersion ?? 0,
            amountCents: c.amountCents,
            merchant: c.merchant,
            cardLast4: c.cardLast4,
          };
        }),
      };
    },
  );

  /** Reinterpreta as capturas feitas por um parser mais antigo (o bruto não muda). */
  app.post('/api/captures/reparse', { preHandler: auth }, async () => {
    const rows = db()
      .select({ c: captures, payload: rawRecords.payloadEncrypted })
      .from(captures)
      .innerJoin(rawRecords, eq(rawRecords.id, captures.rawRecordId))
      .all();
    let changed = 0;
    withActor(db(), 'system:reparse', (tx) => {
      for (const { c, payload } of rows) {
        if ((c.parserVersion ?? 0) >= NOTIFICATION_PARSER_VERSION) continue;
        const p = JSON.parse(payload ?? '{}') as Payload;
        const parsed = parseNotification({ packageName: c.packageName, ...p });
        tx.update(captures)
          .set({ ...parsed, updatedAt: new Date().toISOString(), version: c.version + 1 })
          .where(eq(captures.id, c.id))
          .run();
        changed++;
      }
    });
    const booked = materializeCaptures(db(), 'system:reparse');
    return { changed, booked };
  });
}
