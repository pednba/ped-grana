/**
 * Fila de revisão (marco 1.5b): listar, resolver e descartar. Nada aqui altera o lançamento além do
 * `review_status` (volta a "revisado" quando não sobra item aberto); as decisões de categoria,
 * tratamento etc. continuam nas rotas de transação. Tudo com o ator `user`, então fica no histórico.
 */
import { schema, withActor, type Db } from '@ped/db';
import {
  reviewAction,
  reviewBulkBody,
  reviewQuery,
  type ReviewBulkResult,
  type ReviewItem,
  type ReviewList,
  type ReviewStatus,
} from '@ped/shared';
import { and, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { acceptAll, decide, dismissClassifiedAi, dismissThirdPartyAi } from './ai';
import { closeClassifiedPix } from './transfer-pairing';
import { conflict, HttpError, notFound } from './errors';

const {
  reviewQueue: q,
  transactions: t,
  statements: s,
  cards: c,
  rawRecords: raw,
  transactionSources: src,
} = schema;

/** Data, valor (com o sinal do arquivo) e descrição de uma linha de extrato guardada. */
type BankLine = { date: string; amountCents: number; memo: string };
function bankLine(db: Db, rawId: unknown): BankLine | null {
  if (typeof rawId !== 'string') return null;
  const r = db.select({ json: raw.parsedJson }).from(raw).where(eq(raw.id, rawId)).get();
  if (!r?.json) return null;
  const p = JSON.parse(r.json) as { postedDate?: string; amountCents?: number; memo?: string };
  if (!p.postedDate || typeof p.amountCents !== 'number') return null;
  return { date: p.postedDate, amountCents: p.amountCents, memo: p.memo ?? '' };
}

/**
 * "Lançamento mudou no banco": o item guarda só as linhas do extrato (antes e agora). Para a fila mostrar
 * de qual lançamento se trata e o que mudou, acha o lançamento da linha anterior e as duas versões.
 */
function changedLine(db: Db, rawRecordId: string | null, detail: Record<string, unknown> | null) {
  const before = bankLine(db, detail?.previousRawRecordId);
  const now = bankLine(db, rawRecordId);
  const txId =
    typeof detail?.previousRawRecordId === 'string'
      ? db
          .select({ id: src.transactionId })
          .from(src)
          .innerJoin(t, eq(t.id, src.transactionId))
          .where(and(eq(src.rawRecordId, detail.previousRawRecordId), isNull(t.deletedAt)))
          .get()?.id
      : undefined;
  const tx = txId ? db.select().from(t).where(eq(t.id, txId)).get() : undefined;
  return { detail: { ...detail, ...(before ? { before } : {}), ...(now ? { now } : {}) }, tx };
}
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
  const items: ReviewItem[] = rows.map(({ r, tx: joined, cardId, cardName }) => {
    let detail = r.detailJson ? (JSON.parse(r.detailJson) as Record<string, unknown>) : null;
    let tx = joined;
    if (r.reason === 'content_changed' && !tx) {
      const c = changedLine(db, r.rawRecordId, detail);
      detail = c.detail;
      tx = c.tx ?? null;
    }
    return {
      id: r.id,
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt,
      version: r.version,
      detail,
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
    };
  });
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

/**
 * Ação em massa: cada item selecionado é decidido como o botão dele (com o ator `user`, no histórico). Só
 * itens abertos; "Resolver" não vale para sugestão da IA (ela se aceita ou se recusa) e aceitar/recusar só
 * vale para elas. Aceitar pula lançamento de terceiro, como o "Aceitar todas". O que não se aplica fica na fila.
 */
export function bulkReviews(db: Db, body: unknown): ReviewBulkResult {
  const { ids, action } = reviewBulkBody.parse(body);
  const unique = [...new Set(ids)];
  if (action === 'ai_accept') {
    const r = acceptAll(db, { ids: unique });
    return { done: r.accepted, skipped: unique.length - r.accepted, changed: r.changed };
  }
  const rows = db
    .select({ id: q.id, version: q.version, reason: q.reason })
    .from(q)
    .where(and(inArray(q.id, unique), eq(q.status, 'open')))
    .all();
  let done = 0;
  for (const r of rows) {
    const ai = r.reason === 'ai_category_suggestion';
    if ((action === 'resolve' && ai) || (action === 'ai_reject' && !ai)) continue;
    try {
      if (action === 'ai_reject') decide(db, r.id, { version: r.version, accept: false });
      else close(db, r.id, { version: r.version }, action === 'resolve' ? 'resolved' : 'dismissed');
      done++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  return { done, skipped: unique.length - done, changed: 0 };
}

export function registerReviews(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get('/api/reviews', opts, async (req) => {
    dismissThirdPartyAi(getDb());
    dismissClassifiedAi(getDb());
    closeClassifiedPix(getDb());
    return listReviews(getDb(), req.query);
  });
  app.post('/api/reviews/bulk', opts, async (req) => bulkReviews(getDb(), req.body));
  app.post<P>('/api/reviews/:id/resolve', opts, async (req) => {
    close(getDb(), req.params.id, req.body, 'resolved');
    return { ok: true };
  });
  app.post<P>('/api/reviews/:id/dismiss', opts, async (req) => {
    close(getDb(), req.params.id, req.body, 'dismissed');
    return { ok: true };
  });
}
