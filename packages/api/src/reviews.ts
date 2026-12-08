/**
 * Fila de revisão (marco 1.5b): listar, resolver e descartar. Nada aqui altera o lançamento além do
 * `review_status` (volta a "revisado" quando não sobra item aberto); as decisões de categoria,
 * tratamento etc. continuam nas rotas de transação. Tudo com o ator `user`, então fica no histórico.
 */
import { schema, withActor, type Db } from '@ped/db';
import { reviewAction, reviewQuery, type ReviewItem, type ReviewList, type ReviewStatus } from '@ped/shared';
import { and, count, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { conflict, HttpError, notFound } from './errors';

const { reviewQueue: q, transactions: t, statements: s, cards: c } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

export function listReviews(db: Db, raw: unknown): ReviewList {
  const v = reviewQuery.parse(raw);
  const conds: SQL[] = [];
  if (v.status !== 'all') conds.push(eq(q.status, v.status));
  if (v.reason) conds.push(eq(q.reason, v.reason as (typeof q.reason.enumValues)[number]));
  const rows = db
    .select({ r: q, tx: t, cardId: c.id, cardName: c.name })
    .from(q)
    .leftJoin(t, eq(t.id, q.transactionId))
    .leftJoin(s, eq(s.id, q.statementId))
    .leftJoin(c, eq(c.id, s.cardId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(q.createdAt), desc(q.id))
    .limit(v.limit)
    .all();
  const items: ReviewItem[] = rows.map(({ r, tx, cardId, cardName }) => ({
    id: r.id,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt,
    version: r.version,
    detail: r.detailJson ? (JSON.parse(r.detailJson) as Record<string, unknown>) : null,
    transaction:
      tx && !tx.deletedAt
        ? {
            id: tx.id,
            date: tx.competenceDate,
            description: tx.descriptionRaw,
            amountCents: tx.amountCents,
            direction: tx.direction,
            categoryId: tx.categoryId,
            counterparty: tx.counterparty,
            version: tx.version,
          }
        : null,
    statementId: r.statementId,
    accountId: r.accountId,
    card: cardId && cardName ? { id: cardId, name: cardName } : null,
  }));
  const open = db.select({ n: count() }).from(q).where(eq(q.status, 'open')).get()?.n ?? 0;
  return { items, open };
}

function close(db: Db, id: string, body: unknown, status: Exclude<ReviewStatus, 'open'>): void {
  const v = reviewAction.parse(body);
  const r = db.select().from(q).where(eq(q.id, id)).get();
  if (!r) throw notFound('item de revisão');
  if (r.version !== v.version) throw conflict();
  if (r.status !== 'open') throw new HttpError(409, 'item já foi revisado');
  withActor(db, 'user', (tx) => {
    const res = tx
      .update(q)
      .set({
        status,
        resolutionJson: JSON.stringify({ by: 'user', ...(v.note ? { note: v.note } : {}) }),
        version: sql`${q.version} + 1`,
        updatedAt: NOW,
      })
      .where(and(eq(q.id, id), eq(q.version, v.version)))
      .run();
    if (res.changes !== 1) throw conflict();
    if (!r.transactionId) return;
    const stillOpen = tx
      .select({ id: q.id })
      .from(q)
      .where(and(eq(q.transactionId, r.transactionId), eq(q.status, 'open')))
      .get();
    if (!stillOpen) {
      tx.update(t)
        .set({ reviewStatus: 'reviewed', version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(and(eq(t.id, r.transactionId), eq(t.reviewStatus, 'pending')))
        .run();
    }
  });
}

export function registerReviews(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get('/api/reviews', opts, async (req) => listReviews(getDb(), req.query));
  app.post<P>('/api/reviews/:id/resolve', opts, async (req) => {
    close(getDb(), req.params.id, req.body, 'resolved');
    return { ok: true };
  });
  app.post<P>('/api/reviews/:id/dismiss', opts, async (req) => {
    close(getDb(), req.params.id, req.body, 'dismissed');
    return { ok: true };
  });
}
