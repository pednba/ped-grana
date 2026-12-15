/**
 * Transferências entre contas próprias e Pix recebido (marco 1.5d, documento interno 2.6).
 *
 * - `GET /api/transfers`: sugestões, confirmadas e o que aguarda a outra perna.
 * - `POST /api/transfers/:id/confirm|reject`: decisão do usuário sobre um vínculo (recusado não volta).
 * - `POST /api/transfers`: vínculo manual (inclusive pagamento de fatura sem par).
 * - `GET /api/transactions/:id/transfer-candidates`: pernas possíveis para o vínculo manual.
 * - `POST /api/reviews/:id/incoming-pix`: as 4 decisões de 1 clique do Pix recebido, opcionalmente com a
 *   regra "sempre que vier de X".
 *
 * Nada aqui apaga lançamento; tudo passa por `withActor`, então fica no histórico.
 */
import { addDays, ulid, type Treatment } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  incomingPixBody,
  incomingPixBulkBody,
  ruleInput,
  thirdPartySuggestionBody,
  transferAction,
  transferConfirmBulk,
  transferLinkBody,
  type TransferConfirmBulkResult,
  type IncomingPixResult,
  type TransferLegInfo,
  type TransferLinkInfo,
  type TransferList,
} from '@ped/shared';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { conflict, HttpError, notFound } from './errors';
import { insertRule, reconcile } from './rules';
import { closeReviewsOf, linkedIds, markTransfer, pairOwnTransfers } from './transfer-pairing';

const { transactions: t, transferLinks: l, accounts, cards, people, reviewQueue: q } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const USER = 'user';
const LEG_REASONS = ['possible_own_transfer', 'incoming_pix'] as const;
/**
 * Crédito que alguém mandou: o Pix recebido e também a "Transferência Recebida - Fulano" (TED/transferência, que o
 * extrato marca como possível transferência própria). Os dois se decidem igual — receita, terceiro, reembolso…
 */
export const INCOMING_REASONS = ['incoming_pix', 'possible_own_transfer'] as const;
const isIncoming = (reason: string) => (INCOMING_REASONS as readonly string[]).includes(reason);

const dateExpr = sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`;

function legsById(db: Db, ids: string[]): Map<string, TransferLegInfo> {
  if (!ids.length) return new Map();
  const rows = db
    .select({
      id: t.id,
      date: dateExpr,
      description: t.descriptionRaw,
      amountCents: t.amountCents,
      direction: t.direction,
      kind: t.kind,
      version: t.version,
      account: accounts.name,
      card: cards.name,
    })
    .from(t)
    .leftJoin(accounts, eq(accounts.id, t.accountId))
    .leftJoin(cards, eq(cards.id, t.cardId))
    .where(inArray(t.id, ids))
    .all();
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        date: r.date,
        description: r.description,
        amountCents: r.amountCents,
        direction: r.direction,
        kind: r.kind,
        version: r.version,
        where: r.account ?? (r.card ? `Fatura ${r.card}` : 'Sem conta'),
      },
    ]),
  );
}

export function listTransfers(db: Db): TransferList {
  const live = (status: 'suggested' | 'confirmed', limit: number) =>
    db.select().from(l).where(eq(l.status, status)).orderBy(desc(l.createdAt), desc(l.id)).limit(limit).all();
  const links = [...live('suggested', 500), ...live('confirmed', 100)];
  const legs = legsById(db, [...new Set(links.flatMap((x) => [x.outTransactionId, x.inTransactionId]))]);
  const info = (x: (typeof links)[number]): TransferLinkInfo | null => {
    const out = legs.get(x.outTransactionId);
    const inn = legs.get(x.inTransactionId);
    if (!out || !inn) return null;
    return {
      id: x.id,
      status: x.status as 'suggested' | 'confirmed',
      matchedBy: x.matchedBy,
      version: x.version,
      out,
      in: inn,
    };
  };
  const all = links.map(info).filter((x): x is TransferLinkInfo => !!x);

  const linked = linkedIds(db);
  const waitingIds = db
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.accountId),
        or(eq(t.treatment, 'transfer'), eq(t.kind, 'card_payment')),
      ),
    )
    .orderBy(desc(t.competenceDate))
    .all()
    .map((r) => r.id)
    .filter((id) => !linked.has(id));
  const waitingLegs = legsById(db, waitingIds);
  return {
    suggested: all.filter((x) => x.status === 'suggested'),
    confirmed: all.filter((x) => x.status === 'confirmed'),
    waiting: waitingIds.map((id) => waitingLegs.get(id)!).filter(Boolean),
  };
}

function loadLink(db: Db, id: string, version: number) {
  const r = db.select().from(l).where(eq(l.id, id)).get();
  if (!r) throw notFound('vínculo');
  if (r.version !== version) throw conflict();
  return r;
}

function bumpLink(tx: Db, id: string, version: number, values: Record<string, unknown>) {
  const res = tx
    .update(l)
    .set({ ...values, version: sql`${l.version} + 1`, updatedAt: NOW })
    .where(and(eq(l.id, id), eq(l.version, version)))
    .run();
  if (res.changes !== 1) throw conflict();
}

export function confirmLink(db: Db, id: string, body: unknown): void {
  const { version } = transferAction.parse(body);
  const r = loadLink(db, id, version);
  if (r.status !== 'suggested') throw new HttpError(409, 'só sugestões podem ser confirmadas');
  withActor(db, USER, (tx) => {
    bumpLink(tx, id, version, { status: 'confirmed', matchedBy: 'user', score: 1 });
    markTransfer(tx, [r.outTransactionId, r.inTransactionId], 'user');
    for (const leg of [r.outTransactionId, r.inTransactionId]) {
      closeReviewsOf(tx, leg, [...LEG_REASONS], { by: 'user', linkId: id });
    }
  });
}

export function confirmLinks(db: Db, body: unknown): TransferConfirmBulkResult {
  const { items } = transferConfirmBulk.parse(body);
  let confirmed = 0;
  for (const it of items) {
    try {
      confirmLink(db, it.id, { version: it.version });
      confirmed++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  return { confirmed, skipped: items.length - confirmed };
}

/** Recusa (ou desfaz) o vínculo. O par não volta a ser sugerido; os tratamentos ficam como estão. */
export function rejectLink(db: Db, id: string, body: unknown): void {
  const { version } = transferAction.parse(body);
  const r = loadLink(db, id, version);
  if (r.status === 'rejected') throw new HttpError(409, 'vínculo já recusado');
  withActor(db, USER, (tx) => {
    bumpLink(tx, id, version, { status: 'rejected' });
    // A pergunta "é transferência?" criada por este vínculo deixa de valer.
    for (const item of tx
      .select({ id: q.id, detail: q.detailJson })
      .from(q)
      .where(
        and(
          eq(q.transactionId, r.outTransactionId),
          eq(q.status, 'open'),
          eq(q.reason, 'possible_own_transfer'),
        ),
      )
      .all()) {
      const d = item.detail ? (JSON.parse(item.detail) as { linkId?: string }) : {};
      if (d.linkId !== id) continue;
      tx.update(q)
        .set({
          status: 'dismissed',
          resolutionJson: JSON.stringify({ by: 'user', rejectedLink: id }),
          version: sql`${q.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(q.id, item.id))
        .run();
    }
  });
}

function liveTx(db: Db, id: string) {
  const r = db.select().from(t).where(eq(t.id, id)).get();
  if (!r || r.deletedAt) throw notFound('lançamento');
  return r;
}

/** Vínculo manual: saída (débito) e entrada (crédito) do mesmo valor, nenhuma já vinculada. */
export function linkManual(db: Db, body: unknown): string {
  const v = transferLinkBody.parse(body);
  if (v.outId === v.inId) throw new HttpError(422, 'escolha dois lançamentos diferentes');
  const out = liveTx(db, v.outId);
  const inn = liveTx(db, v.inId);
  if (out.direction !== 'debit' || inn.direction !== 'credit') {
    throw new HttpError(422, 'a saída precisa ser um débito e a entrada um crédito');
  }
  if (out.amountCents !== inn.amountCents) throw new HttpError(422, 'os valores precisam ser iguais');
  if (out.accountId && out.accountId === inn.accountId) {
    throw new HttpError(422, 'transferência precisa ser entre contas diferentes');
  }
  const linked = linkedIds(db);
  if (linked.has(out.id) || linked.has(inn.id)) throw new HttpError(409, 'lançamento já vinculado');
  let id = ulid();
  withActor(db, USER, (tx) => {
    // Um vínculo recusado antes para o mesmo par é reaproveitado (o histórico mostra a mudança).
    const old = tx
      .select({ id: l.id, version: l.version })
      .from(l)
      .where(and(eq(l.outTransactionId, out.id), eq(l.inTransactionId, inn.id), eq(l.status, 'rejected')))
      .get();
    if (old) {
      id = old.id;
      bumpLink(tx, old.id, old.version, { status: 'confirmed', matchedBy: 'user', score: 1 });
    } else {
      tx.insert(l)
        .values({
          id,
          outTransactionId: out.id,
          inTransactionId: inn.id,
          status: 'confirmed',
          matchedBy: 'user',
          score: 1,
        })
        .run();
    }
    markTransfer(tx, [out.id, inn.id], 'user');
    for (const leg of [out.id, inn.id]) closeReviewsOf(tx, leg, [...LEG_REASONS], { by: 'user', linkId: id });
  });
  return id;
}

/** Pernas possíveis para vincular a `id`: sentido oposto, mesmo valor, ±10 dias, sem vínculo. */
export function transferCandidates(db: Db, id: string): TransferLegInfo[] {
  const me = liveTx(db, id);
  const date = me.postingDate ?? me.purchaseDate ?? me.competenceDate;
  const linked = linkedIds(db);
  const ids = db
    .select({ id: t.id, date: dateExpr })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        ne(t.id, me.id),
        eq(t.direction, me.direction === 'debit' ? 'credit' : 'debit'),
        eq(t.amountCents, me.amountCents),
        gte(dateExpr, addDays(date, -10)),
        lte(dateExpr, addDays(date, 10)),
        me.accountId ? or(isNull(t.accountId), ne(t.accountId, me.accountId)) : undefined,
      ),
    )
    .all()
    .filter((r) => !linked.has(r.id))
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.date) - Date.parse(date)) - Math.abs(Date.parse(b.date) - Date.parse(date)),
    )
    .slice(0, 20)
    .map((r) => r.id);
  const legs = legsById(db, ids);
  return ids.map((x) => legs.get(x)!);
}

// ---------------------------------------------------------------------------------------------------------
// Pix recebido

const REIMBURSABLE: Treatment[] = ['reimbursable', 'third_party'];

export function decideIncomingPix(db: Db, reviewId: string, body: unknown): IncomingPixResult {
  const v = incomingPixBody.parse(body);
  const r = db.select().from(q).where(eq(q.id, reviewId)).get();
  if (!r) throw notFound('item de revisão');
  if (!isIncoming(r.reason)) throw new HttpError(422, 'este item não é de Pix recebido');
  if (r.version !== v.version) throw conflict();
  if (r.status !== 'open') throw new HttpError(409, 'item já foi revisado');
  if (!r.transactionId) throw new HttpError(422, 'item sem lançamento');
  const pix = liveTx(db, r.transactionId);
  if (pix.direction !== 'credit') throw new HttpError(422, 'o lançamento não é um crédito');

  let treatment: Treatment;
  let relatedId: string | null = null;
  let personId: string | null = null;
  switch (v.choice) {
    case 'third_party': {
      const p = db.select().from(people).where(eq(people.id, v.personId!)).get();
      if (!p || !p.active || p.role !== 'third_party')
        throw new HttpError(422, 'escolha uma pessoa ativa cadastrada como Terceiro');
      // O dinheiro dela abate o que ela gastou: fica fora das receitas e entra no acerto com terceiros.
      treatment = 'third_party';
      personId = p.id;
      break;
    }
    case 'income':
      treatment = 'income';
      break;
    case 'own_transfer':
      treatment = 'transfer';
      break;
    case 'reimbursement': {
      const exp = liveTx(db, v.relatedId!);
      if (exp.direction !== 'debit' || !REIMBURSABLE.includes(exp.treatment as Treatment)) {
        throw new HttpError(422, 'escolha uma despesa reembolsável ou de terceiro');
      }
      // O crédito acompanha a despesa: abate o "a receber" (reembolsável) ou o gasto de terceiro.
      treatment = exp.treatment as Treatment;
      relatedId = exp.id;
      // Reembolso de compra de terceiro: o Pix fica com a pessoa dela e entra no acerto.
      if (treatment === 'third_party' && exp.personId) personId = exp.personId;
      break;
    }
    case 'refund': {
      if (v.relatedId) {
        const buy = liveTx(db, v.relatedId);
        if (buy.direction !== 'debit') throw new HttpError(422, 'o estorno precisa apontar para uma despesa');
        relatedId = buy.id;
      }
      treatment = 'personal'; // crédito pessoal abate a despesa
      break;
    }
  }

  const cp = pix.counterparty?.trim();
  if (v.rule && !cp)
    throw new HttpError(422, 'este Pix não traz o nome de quem enviou; não dá para criar a regra');

  let ruleId: string | null = null;
  withActor(db, USER, (tx) => {
    const res = tx
      .update(q)
      .set({
        status: 'resolved',
        resolutionJson: JSON.stringify({
          by: 'user',
          choice: v.choice,
          ...(relatedId ? { relatedId } : {}),
          ...(personId ? { personId } : {}),
          // Como estava antes, para o "Desfazer" (a regra criada entra logo abaixo).
          before: {
            treatment: pix.treatment,
            treatmentSource: pix.treatmentSource,
            treatmentLocked: pix.treatmentLocked,
            personId: pix.personId,
            personSource: pix.personSource,
            relatedTransactionId: pix.relatedTransactionId,
          },
        }),
        version: sql`${q.version} + 1`,
        updatedAt: NOW,
      })
      .where(and(eq(q.id, reviewId), eq(q.version, v.version)))
      .run();
    if (res.changes !== 1) throw conflict();
    tx.update(t)
      .set({
        treatment,
        treatmentSource: 'user',
        treatmentLocked: true,
        ...(relatedId ? { relatedTransactionId: relatedId } : {}),
        ...(personId ? { personId, personSource: 'user' as const } : {}),
        version: sql`${t.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(t.id, pix.id))
      .run();
    closeReviewsOf(tx, pix.id, [], { by: 'user' });
    if (v.rule && cp) {
      const label = cp.length > 50 ? `${cp.slice(0, 49)}…` : cp;
      ruleId = insertRule(
        tx,
        ruleInput.parse({
          name:
            v.choice === 'own_transfer'
              ? `Minha conta: "${label}"`
              : v.choice === 'third_party'
                ? `Pix de "${label}" é de terceiro`
                : `Pix de "${label}" é receita`,
          conditions: { field: 'counterparty', op: 'equals', value: cp },
          actions: [
            { type: 'set_treatment', treatment },
            ...(personId ? [{ type: 'set_person' as const, personId }] : []),
          ],
          applyMode: 'retroactive',
          justification:
            v.choice === 'own_transfer'
              ? 'Contraparte é uma conta minha (criada na revisão do Pix recebido).'
              : v.choice === 'third_party'
                ? 'Pagamento de terceiro (criada na revisão do Pix recebido).'
                : 'Criada na revisão do Pix recebido.',
        }),
      );
    }
  });
  if (ruleId) {
    const row = db.select({ j: q.resolutionJson }).from(q).where(eq(q.id, reviewId)).get();
    const res = { ...(JSON.parse(row!.j!) as Record<string, unknown>), ruleId };
    db.update(q)
      .set({ resolutionJson: JSON.stringify(res) })
      .where(eq(q.id, reviewId))
      .run();
  }
  // A regra vale para os outros lançamentos da mesma contraparte; o reconcile também tenta parear.
  if (ruleId) reconcile(db);
  else if (v.choice === 'own_transfer') pairOwnTransfers(db, [pix.id]);

  let linkId: string | null = null;
  if (v.choice === 'own_transfer') {
    linkId =
      db
        .select({ id: l.id })
        .from(l)
        .where(
          and(ne(l.status, 'rejected'), or(eq(l.outTransactionId, pix.id), eq(l.inTransactionId, pix.id))),
        )
        .get()?.id ?? null;
  }
  return { ruleId, linkId };
}

/**
 * Marca vários Pix recebidos como receita, cada um como a decisão de 1 clique (mesma auditoria). Pula os que
 * já foram revisados ou não são Pix recebido; devolve quantos foram decididos.
 */
/**
 * Desfaz a decisão de um Pix recebido (menos a transferência própria, que já pareou): o lançamento volta ao
 * tratamento e à pessoa de antes, a regra criada junto é apagada (o reconcile tira o efeito dela nos outros) e
 * o item volta para a revisão. Tudo pelo histórico.
 */
export function undoIncomingPix(db: Db, reviewId: string): { ok: true } {
  const r = db.select().from(q).where(eq(q.id, reviewId)).get();
  if (!r) throw notFound('item de revisão');
  if (!isIncoming(r.reason)) throw new HttpError(422, 'este item não é de Pix recebido');
  if (r.status !== 'resolved' || !r.transactionId) throw new HttpError(409, 'não há decisão para desfazer');
  const res = JSON.parse(r.resolutionJson ?? '{}') as {
    by?: string;
    choice?: string;
    ruleId?: string;
    before?: {
      treatment: Treatment;
      treatmentSource: string;
      treatmentLocked: boolean;
      personId: string | null;
      personSource: string | null;
      relatedTransactionId: string | null;
    };
  };
  if (res.by !== 'user' || !res.before || res.choice === 'own_transfer')
    throw new HttpError(422, 'esta decisão não pode ser desfeita aqui');
  const b = res.before;
  withActor(db, USER, (tx) => {
    tx.update(q)
      .set({ status: 'open', resolutionJson: null, version: sql`${q.version} + 1`, updatedAt: NOW })
      .where(eq(q.id, reviewId))
      .run();
    tx.update(t)
      .set({
        treatment: b.treatment,
        treatmentSource: b.treatmentSource as typeof t.$inferSelect.treatmentSource,
        treatmentLocked: b.treatmentLocked,
        personId: b.personId,
        personSource: b.personSource as typeof t.$inferSelect.personSource,
        relatedTransactionId: b.relatedTransactionId,
        reviewStatus: 'pending',
        version: sql`${t.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(t.id, r.transactionId!))
      .run();
    if (res.ruleId)
      tx.update(schema.rules)
        .set({ deletedAt: NOW, enabled: false, version: sql`${schema.rules.version} + 1`, updatedAt: NOW })
        .where(and(eq(schema.rules.id, res.ruleId), isNull(schema.rules.deletedAt)))
        .run();
  });
  if (res.ruleId) reconcile(db);
  return { ok: true };
}

/**
 * "Não é dela": a sugestão do acerto com terceiros some para essa pessoa (o Pix continua na revisão, para
 * decidir de outro jeito). `restore` desfaz.
 */
export function rejectThirdPartySuggestion(db: Db, reviewId: string, body: unknown): { ok: true } {
  const v = thirdPartySuggestionBody.parse(body);
  const r = db.select().from(q).where(eq(q.id, reviewId)).get();
  if (!r) throw notFound('item de revisão');
  if (!isIncoming(r.reason)) throw new HttpError(422, 'este item não é de Pix recebido');
  const detail = JSON.parse(r.detailJson ?? '{}') as { notPersonIds?: string[] } & Record<string, unknown>;
  const ids = new Set(detail.notPersonIds ?? []);
  if (v.restore) ids.delete(v.personId);
  else ids.add(v.personId);
  withActor(db, USER, (tx) => {
    tx.update(q)
      .set({
        detailJson: JSON.stringify({ ...detail, notPersonIds: [...ids] }),
        version: sql`${q.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(q.id, reviewId))
      .run();
  });
  return { ok: true };
}

export function decideIncomingPixBulk(db: Db, body: unknown): { decided: number; skipped: number } {
  const v = incomingPixBulkBody.parse(body);
  let decided = 0;
  for (const id of new Set(v.ids)) {
    const r = db.select().from(q).where(eq(q.id, id)).get();
    if (!r || r.reason !== 'incoming_pix' || r.status !== 'open' || !r.transactionId) continue;
    try {
      decideIncomingPix(db, id, { version: r.version, choice: 'income' });
      decided++;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
  }
  return { decided, skipped: new Set(v.ids).size - decided };
}

export function registerTransfers(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get('/api/transfers', opts, async () => listTransfers(getDb()));
  app.post('/api/transfers', opts, async (req, reply) =>
    reply.code(201).send({ id: linkManual(getDb(), req.body) }),
  );
  app.post('/api/transfers/confirm-bulk', opts, async (req) => confirmLinks(getDb(), req.body));
  app.post<P>('/api/transfers/:id/confirm', opts, async (req) => {
    confirmLink(getDb(), req.params.id, req.body);
    return { ok: true };
  });
  app.post<P>('/api/transfers/:id/reject', opts, async (req) => {
    rejectLink(getDb(), req.params.id, req.body);
    return { ok: true };
  });
  app.get<P>('/api/transactions/:id/transfer-candidates', opts, async (req) =>
    transferCandidates(getDb(), req.params.id),
  );
  app.post('/api/reviews/incoming-pix/bulk-income', opts, async (req) =>
    decideIncomingPixBulk(getDb(), req.body),
  );
  app.post<P>('/api/reviews/:id/incoming-pix', opts, async (req) =>
    decideIncomingPix(getDb(), req.params.id, req.body),
  );
  app.post<P>('/api/reviews/:id/incoming-pix/undo', opts, async (req) =>
    undoIncomingPix(getDb(), req.params.id),
  );
  app.post<P>('/api/reviews/:id/third-party-suggestion', opts, async (req) =>
    rejectThirdPartySuggestion(getDb(), req.params.id, req.body),
  );
}
