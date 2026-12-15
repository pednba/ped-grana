/**
 * Transações (documento interno, marco 1.4): lista filtrada com cursor, detalhe com origem e histórico, edição,
 * exclusão lógica e restauração, lançamento manual e alteração em lote. Toda escrita passa por withActor,
 * então cada mudança fica no audit_log. O que veio do banco (valor, data, descrição) não é editável.
 */
import { searchAmountRange, systemTreatment, ulid, type Treatment } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  NO_CATEGORY,
  OTHERS_TREATMENTS,
  txBulk,
  txManual,
  txPatch,
  txQuery,
  txVersionBody,
  type TxBulkResult,
  type TxChange,
  type TxDetail,
  type TxHistoryEntry,
  type TxItem,
  type TxPage,
} from '@ped/shared';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { settleAi } from './ai';
import { capturedSql, originOf } from './captured';
import { conflict, HttpError, notFound } from './errors';
import { applyHistory } from './categorize';
import { reconcile } from './rules';
import {
  createSplit,
  deleteSplitParts,
  hasActiveParts,
  moveSplitAmount,
  restoreSplitParts,
  splitOf,
  syncSplitParts,
} from './splits';

const {
  transactions: t,
  transactionTags,
  tags,
  categories,
  people,
  cards,
  cardPlastics,
  accounts,
  merchants,
  importBatches,
  reviewQueue,
  auditLog,
  statements,
} = schema;

const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const USER = 'user';
const parent = alias(categories, 'parent_category');

/** Colunas que não interessam no histórico. */
const HISTORY_IGNORED = new Set(['id', 'version', 'created_at', 'updated_at']);

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Cursor = chave da ordem (data ou valor) + id, o desempate. */
function encodeCursor(key: string | number, id: string) {
  return Buffer.from(`${key}|${id}`).toString('base64url');
}
function decodeCursor(c: string): [string, string] {
  const [key, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!key || !id) throw new HttpError(400, 'cursor inválido');
  return [key, id];
}

function categoryClosure(db: Db, ids: string[]): string[] {
  if (!ids.length) return [];
  const children = db
    .select({ id: categories.id })
    .from(categories)
    .where(inArray(categories.parentId, ids))
    .all()
    .map((c) => c.id);
  return [...new Set([...ids, ...children])];
}

const effectiveTreatment = sql`(CASE WHEN ${t.kind} = 'card_payment' THEN 'transfer'
  WHEN ${t.treatment} <> 'transfer' AND ${t.accountId} IN (SELECT ${accounts.id} FROM ${accounts} WHERE ${accounts.kind} = 'investment') THEN 'investment'
  ELSE ${t.treatment} END)`;

/** Valor em centavos se o texto da busca for só um valor em reais (sem sinal); senão null. */
export function searchCents(text: string): number | null {
  return searchAmountRange(text)?.min ?? null;
}

function filters(db: Db, raw: unknown): { where: SQL; q: ReturnType<typeof txQuery.parse> } {
  const q = txQuery.parse(raw);
  const conds: (SQL | undefined)[] = [
    q.deleted ? and(isNotNull(t.deletedAt), eq(t.deletedBy, 'user')) : isNull(t.deletedAt),
  ];
  if (q.from) conds.push(sql`${t.competenceDate} >= ${q.from}`);
  if (q.to) conds.push(sql`${t.competenceDate} <= ${q.to}`);
  // Origem: cartões e contas escolhidos juntos somam (um lançamento é de um cartão OU de uma conta).
  const origins = [
    q.cardIds?.length ? inArray(t.cardId, q.cardIds) : undefined,
    q.accountIds?.length ? inArray(t.accountId, q.accountIds) : undefined,
  ].filter((c): c is SQL => !!c);
  if (origins.length) conds.push(or(...origins));
  if (q.personIds?.length) conds.push(inArray(t.personId, q.personIds));
  // Pelo tratamento efetivo, como no Início: pagamento de fatura é transferência, e o que está numa conta de
  // investimento (fora transferência) é investimento.
  if (q.treatments?.length) conds.push(inArray(effectiveTreatment, q.treatments as Treatment[]));
  // Só o que é seu, salvo pedido explícito (tratamento escolhido, fatura inteira, excluídas) ou busca: quem
  // procura um texto ou valor quer achar o lançamento, mesmo o de terceiros ou reembolsável.
  else if (!q.others && !q.statementId && !q.deleted && !q.q?.trim())
    conds.push(notInArray(t.treatment, [...OTHERS_TREATMENTS]));
  if (q.categoryIds?.length) {
    const none = q.categoryIds.includes(NO_CATEGORY);
    const ids = categoryClosure(
      db,
      q.categoryIds.filter((c) => c !== NO_CATEGORY),
    );
    conds.push(
      or(...(ids.length ? [inArray(t.categoryId, ids)] : []), ...(none ? [isNull(t.categoryId)] : [])),
    );
  }
  if (q.tagIds?.length) {
    conds.push(
      sql`${t.id} IN (SELECT ${transactionTags.transactionId} FROM ${transactionTags} WHERE ${inArray(transactionTags.tagId, q.tagIds)})`,
    );
  }
  if (q.direction) conds.push(eq(t.direction, q.direction));
  if (q.statementId) conds.push(eq(t.statementId, q.statementId));
  if (q.origin === 'import')
    conds.push(or(isNotNull(t.importBatchId), and(sql`${capturedSql}`, isNotNull(t.statementId))));
  if (q.origin === 'capture')
    conds.push(and(isNull(t.importBatchId), isNull(t.statementId), sql`${capturedSql}`));
  if (q.origin === 'manual') conds.push(and(isNull(t.importBatchId), sql`NOT ${capturedSql}`));
  if (q.status === 'pending_review') conds.push(eq(t.reviewStatus, 'pending'));
  // Transferência, pagamento de fatura, investimento e excluído não pedem categoria.
  if (q.status === 'uncategorized')
    conds.push(
      isNull(t.categoryId),
      notInArray(t.treatment, ['transfer', 'investment', 'excluded']),
      ne(t.kind, 'card_payment'),
    );
  if (q.status === 'suggested') conds.push(eq(t.categoryStatus, 'suggested'));
  if (q.q) {
    const like = `%${escapeLike(q.q.toLowerCase())}%`;
    // Texto com jeito de valor ("4658,02", "R$ 4.658,02", "4658") também acha o lançamento desse valor,
    // de entrada ou de saída; a busca no texto continua valendo junto.
    // Sem centavos ("4658", "4.658"): qualquer valor desses reais (4.658,00 a 4.658,99).
    const range = searchAmountRange(q.q);
    const byValue = range ? sql`abs(${t.amountCents}) BETWEEN ${range.min} AND ${range.max}` : sql`0`;
    conds.push(
      sql`(${byValue} OR lower(${t.descriptionRaw}) LIKE ${like} ESCAPE '\\' OR lower(coalesce(${t.counterparty}, '')) LIKE ${like} ESCAPE '\\' OR lower(coalesce(${t.notes}, '')) LIKE ${like} ESCAPE '\\' OR lower(coalesce(${merchants.name}, '')) LIKE ${like} ESCAPE '\\')`,
    );
  }
  return { where: and(...conds.filter(Boolean))!, q };
}

function selectItems(db: Db) {
  return db
    .select({
      id: t.id,
      kind: t.kind,
      direction: t.direction,
      amountCents: t.amountCents,
      date: t.competenceDate,
      purchaseDate: t.purchaseDate,
      postingDate: t.postingDate,
      description: t.descriptionRaw,
      counterparty: t.counterparty,
      merchantName: merchants.name,
      categoryId: t.categoryId,
      categoryName: sql<
        string | null
      >`CASE WHEN ${parent.name} IS NULL THEN ${categories.name} ELSE ${parent.name} || ' › ' || ${categories.name} END`,
      categoryStatus: t.categoryStatus,
      categorySource: t.categorySource,
      treatment: t.treatment,
      treatmentSource: t.treatmentSource,
      treatmentLocked: t.treatmentLocked,
      personId: t.personId,
      personName: people.name,
      cardId: t.cardId,
      cardName: cards.name,
      plasticLast4: cardPlastics.last4,
      accountId: t.accountId,
      accountName: accounts.name,
      statementId: t.statementId,
      installmentNumber: t.installmentNumber,
      installmentTotal: t.installmentTotal,
      importBatchId: t.importBatchId,
      captured: capturedSql,
      reviewStatus: t.reviewStatus,
      reconciliationStatus: t.reconciliationStatus,
      notes: t.notes,
      deletedAt: t.deletedAt,
      version: t.version,
      relatedTransactionId: t.relatedTransactionId,
      splitParentId: t.splitParentId,
      splitTotalCents: t.splitTotalCents,
      // Selo "recorrente": só recorrências ativas ou encerradas (sugeridas e ignoradas não marcam).
      recurrenceId: sql<
        string | null
      >`(SELECT r.id FROM recurrences r WHERE r.id = ${t.recurrenceId} AND r.status IN ('active', 'ended'))`,
    })
    .from(t)
    .leftJoin(merchants, eq(merchants.id, t.merchantId))
    .leftJoin(categories, eq(categories.id, t.categoryId))
    .leftJoin(parent, eq(parent.id, categories.parentId))
    .leftJoin(people, eq(people.id, t.personId))
    .leftJoin(cards, eq(cards.id, t.cardId))
    .leftJoin(cardPlastics, eq(cardPlastics.id, t.plasticId))
    .leftJoin(accounts, eq(accounts.id, t.accountId));
}
type Row = Awaited<ReturnType<ReturnType<typeof selectItems>['all']>>[number];

function tagsOf(db: Db, ids: string[]): Map<string, { id: string; name: string }[]> {
  const out = new Map<string, { id: string; name: string }[]>();
  for (let i = 0; i < ids.length; i += 500) {
    for (const r of db
      .select({ txId: transactionTags.transactionId, id: tags.id, name: tags.name })
      .from(transactionTags)
      .innerJoin(tags, eq(tags.id, transactionTags.tagId))
      .where(inArray(transactionTags.transactionId, ids.slice(i, i + 500)))
      .all()) {
      out.set(r.txId, [...(out.get(r.txId) ?? []), { id: r.id, name: r.name }]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return out;
}

function toItem(r: Row, tagList: { id: string; name: string }[]): TxItem {
  return {
    id: r.id,
    kind: r.kind,
    direction: r.direction,
    amountCents: r.amountCents,
    date: r.date,
    purchaseDate: r.purchaseDate,
    postingDate: r.postingDate,
    description: r.description,
    counterparty: r.counterparty,
    merchantName: r.merchantName,
    categoryId: r.categoryId,
    categoryName: r.categoryName,
    categoryStatus: r.categoryStatus,
    categorySource: r.categorySource,
    treatment: r.treatment,
    treatmentSource: r.treatmentSource,
    treatmentLocked: r.treatmentLocked,
    personId: r.personId,
    personName: r.personName,
    cardId: r.cardId,
    cardName: r.cardName,
    plasticLast4: r.plasticLast4,
    accountId: r.accountId,
    accountName: r.accountName,
    statementId: r.statementId,
    installment:
      r.installmentNumber && r.installmentTotal ? `${r.installmentNumber}/${r.installmentTotal}` : null,
    origin: originOf(r),
    reviewStatus: r.reviewStatus,
    reconciliationStatus: r.reconciliationStatus,
    tags: tagList,
    notes: r.notes,
    deleted: !!r.deletedAt,
    version: r.version,
    recurrenceId: r.recurrenceId,
    splitParentId: r.splitParentId,
  };
}

export function listTransactions(db: Db, raw: unknown): TxPage {
  const { where, q } = filters(db, raw);
  const sort = q.sort ?? 'date';
  let pageWhere = where;
  if (q.cursor) {
    const [key, id] = decodeCursor(q.cursor);
    if (sort === 'date')
      pageWhere = and(
        where,
        sql`(${t.competenceDate} < ${key} OR (${t.competenceDate} = ${key} AND ${t.id} < ${id}))`,
      )!;
    else {
      const amt = Number(key);
      if (!Number.isInteger(amt)) throw new HttpError(400, 'cursor inválido');
      pageWhere = and(
        where,
        sort === 'amount_desc'
          ? sql`(${t.amountCents} < ${amt} OR (${t.amountCents} = ${amt} AND ${t.id} < ${id}))`
          : sql`(${t.amountCents} > ${amt} OR (${t.amountCents} = ${amt} AND ${t.id} > ${id}))`,
      )!;
    }
  }
  const order =
    sort === 'date'
      ? [desc(t.competenceDate), desc(t.id)]
      : sort === 'amount_desc'
        ? [desc(t.amountCents), desc(t.id)]
        : [asc(t.amountCents), asc(t.id)];
  const rows = selectItems(db)
    .where(pageWhere)
    .orderBy(...order)
    .limit(q.limit + 1)
    .all();
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const tagMap = tagsOf(
    db,
    page.map((r) => r.id),
  );
  const sum = db
    .select({
      count: sql<number>`count(*)`,
      debit: sql<number>`coalesce(sum(CASE WHEN ${t.direction} = 'debit' THEN ${t.amountCents} END), 0)`,
      credit: sql<number>`coalesce(sum(CASE WHEN ${t.direction} = 'credit' THEN ${t.amountCents} END), 0)`,
    })
    .from(t)
    .leftJoin(merchants, eq(merchants.id, t.merchantId))
    .where(where)
    .get();
  const last = page.at(-1);
  return {
    items: page.map((r) => toItem(r, tagMap.get(r.id) ?? [])),
    nextCursor: more && last ? encodeCursor(sort === 'date' ? last.date : last.amountCents, last.id) : null,
    summary: {
      count: Number(sum?.count ?? 0),
      debitCents: Number(sum?.debit ?? 0),
      creditCents: Number(sum?.credit ?? 0),
    },
  };
}

function nameMaps(db: Db) {
  const cat = new Map(
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .all()
      .map((c) => [c.id, c.name]),
  );
  const person = new Map(
    db
      .select({ id: people.id, name: people.name })
      .from(people)
      .all()
      .map((p) => [p.id, p.name]),
  );
  const tag = new Map(
    db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .all()
      .map((p) => [p.id, p.name]),
  );
  return { cat, person, tag };
}

function history(db: Db, id: string): TxHistoryEntry[] {
  const names = nameMaps(db);
  const readable = (field: string, v: unknown) => {
    if (typeof v !== 'string') return v;
    if (field === 'category_id') return names.cat.get(v) ?? v;
    if (field === 'person_id') return names.person.get(v) ?? v;
    return v;
  };
  const rows = db
    .select()
    .from(auditLog)
    .where(
      or(
        and(eq(auditLog.entity, 'transactions'), eq(auditLog.entityId, id)),
        and(
          eq(auditLog.entity, 'transaction_tags'),
          sql`${auditLog.entityId} LIKE ${`${escapeLike(id)}:%`} ESCAPE '\\'`,
        ),
      ),
    )
    .orderBy(desc(auditLog.id))
    .all();
  return rows.map((r): TxHistoryEntry => {
    if (r.entity === 'transaction_tags') {
      const tagId = r.entityId.slice(id.length + 1);
      const added = r.action === 'insert';
      return {
        at: r.at,
        actor: r.actor,
        action: added ? 'tag_added' : 'tag_removed',
        changes: [
          {
            field: 'tag',
            before: added ? null : names.tag.get(tagId),
            after: added ? names.tag.get(tagId) : null,
          },
        ],
      };
    }
    const before = JSON.parse(r.beforeJson ?? '{}') as Record<string, unknown>;
    const after = JSON.parse(r.afterJson ?? '{}') as Record<string, unknown>;
    const changes: TxChange[] =
      r.action === 'update'
        ? Object.keys(after)
            .filter((k) => !HISTORY_IGNORED.has(k) && before[k] !== after[k])
            .map((k) => ({ field: k, before: readable(k, before[k]), after: readable(k, after[k]) }))
        : [];
    return { at: r.at, actor: r.actor, action: r.action, changes };
  });
}

export function getTransaction(db: Db, id: string): TxDetail {
  const r = selectItems(db).where(eq(t.id, id)).get();
  if (!r) throw notFound('lançamento');
  const item = toItem(r, tagsOf(db, [id]).get(id) ?? []);
  const batch = r.importBatchId
    ? db
        .select({
          id: importBatches.id,
          fileName: importBatches.fileName,
          createdAt: importBatches.createdAt,
        })
        .from(importBatches)
        .where(eq(importBatches.id, r.importBatchId))
        .get()
    : undefined;
  const rel = r.relatedTransactionId
    ? db
        .select({
          id: t.id,
          description: t.descriptionRaw,
          date: t.competenceDate,
          amountCents: t.amountCents,
        })
        .from(t)
        .where(eq(t.id, r.relatedTransactionId))
        .get()
    : undefined;
  return {
    ...item,
    source: batch
      ? { kind: 'import', fileName: batch.fileName, batchId: batch.id, importedAt: batch.createdAt }
      : { kind: 'manual' },
    related: rel ?? null,
    reviews: reviewsOf(db, id),
    paidStatement: paidStatementOf(db, item),
    history: history(db, id),
    split: splitOf(db, r),
  };
}

/**
 * A fatura que um pagamento pagou. No débito da conta ligado na importação, é a própria; senão (inclusive a
 * linha "Pagamento" que vem na fatura seguinte), a fatura do cartão que vence mais perto da data, até 10 dias.
 */
function paidStatementOf(db: Db, tx: TxItem): TxDetail['paidStatement'] {
  if (tx.kind !== 'card_payment') return null;
  const columns = {
    id: statements.id,
    referenceMonth: statements.referenceMonth,
    dueDate: statements.dueDate,
    bank: statements.bankTotalCents,
    computed: statements.computedTotalCents,
  };
  const paid = tx.postingDate ?? tx.purchaseDate ?? tx.date;
  const st =
    tx.accountId && tx.statementId
      ? db.select(columns).from(statements).where(eq(statements.id, tx.statementId)).get()
      : tx.cardId
        ? db
            .select(columns)
            .from(statements)
            .where(
              and(
                eq(statements.cardId, tx.cardId),
                sql`abs(julianday(${statements.dueDate}) - julianday(${paid})) <= 10`,
              ),
            )
            .orderBy(sql`abs(julianday(${statements.dueDate}) - julianday(${paid}))`)
            .get()
        : undefined;
  if (!st) return null;
  const { bank, computed, ...rest } = st;
  return { ...rest, totalCents: bank ?? computed };
}

/** Itens da Revisão do lançamento; na sugestão da IA, o nome atual da categoria (pode ter sido renomeada). */
function reviewsOf(db: Db, id: string): TxDetail['reviews'] {
  return db
    .select({
      id: reviewQueue.id,
      reason: reviewQueue.reason,
      status: reviewQueue.status,
      version: reviewQueue.version,
      detailJson: reviewQueue.detailJson,
    })
    .from(reviewQueue)
    .where(eq(reviewQueue.transactionId, id))
    .all()
    .map(({ detailJson, ...r }) => {
      const detail = detailJson ? (JSON.parse(detailJson) as Record<string, unknown>) : null;
      if (detail && typeof detail.categoryId === 'string') {
        const c = db
          .select({ name: categories.name })
          .from(categories)
          .where(eq(categories.id, detail.categoryId))
          .get();
        if (c) detail.categoryName = c.name;
      }
      return { ...r, detail };
    });
}

function assertExists(db: Db, table: typeof categories | typeof people, id: string, what: string) {
  const row = db.select({ id: table.id }).from(table).where(eq(table.id, id)).get();
  if (!row) throw new HttpError(400, `${what} não encontrada`);
}

function assertCategory(db: Db, id: string | null | undefined) {
  if (!id) return;
  const row = db
    .select({ deletedAt: categories.deletedAt })
    .from(categories)
    .where(eq(categories.id, id))
    .get();
  if (!row || row.deletedAt) throw new HttpError(400, 'categoria não encontrada');
}

function assertTags(db: Db, ids: string[] | undefined) {
  if (!ids?.length) return;
  const found = db.select({ id: tags.id }).from(tags).where(inArray(tags.id, ids)).all().length;
  if (found !== new Set(ids).size) throw new HttpError(400, 'tag não encontrada');
}

function categoryValues(categoryId: string | null) {
  return categoryId
    ? {
        categoryId,
        categoryStatus: 'confirmed' as const,
        categorySource: 'user' as const,
        categoryConfidence: null,
      }
    : { categoryId: null, categoryStatus: 'none' as const, categorySource: null, categoryConfidence: null };
}

function addTags(db: Db, txId: string, tagIds: string[]) {
  for (const tagId of tagIds) {
    db.insert(transactionTags).values({ transactionId: txId, tagId }).onConflictDoNothing().run();
  }
}
function removeTags(db: Db, txId: string, tagIds: string[]) {
  if (!tagIds.length) return;
  db.delete(transactionTags)
    .where(and(eq(transactionTags.transactionId, txId), inArray(transactionTags.tagId, tagIds)))
    .run();
}
function setTags(db: Db, txId: string, tagIds: string[]) {
  const current = db
    .select({ id: transactionTags.tagId })
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, txId))
    .all()
    .map((r) => r.id);
  removeTags(
    db,
    txId,
    current.filter((c) => !tagIds.includes(c)),
  );
  addTags(
    db,
    txId,
    tagIds.filter((c) => !current.includes(c)),
  );
}

function resolveReviews(db: Db, txId: string) {
  db.update(reviewQueue)
    .set({
      status: 'resolved',
      resolutionJson: JSON.stringify({ by: 'user' }),
      version: sql`${reviewQueue.version} + 1`,
      updatedAt: NOW,
    })
    .where(and(eq(reviewQueue.transactionId, txId), eq(reviewQueue.status, 'open')))
    .run();
}

/**
 * Devolve à revisão: reabre os itens da fila deste lançamento resolvidos por você na última marcação
 * (os resolvidos juntos, no mesmo instante), para o aviso voltar como estava.
 */
function reopenReviews(db: Db, txId: string) {
  const last = db
    .select({ at: reviewQueue.updatedAt })
    .from(reviewQueue)
    .where(
      and(
        eq(reviewQueue.transactionId, txId),
        eq(reviewQueue.status, 'resolved'),
        eq(reviewQueue.resolutionJson, JSON.stringify({ by: 'user' })),
      ),
    )
    .orderBy(desc(reviewQueue.updatedAt))
    .get();
  if (!last) return;
  db.update(reviewQueue)
    .set({ status: 'open', resolutionJson: null, version: sql`${reviewQueue.version} + 1`, updatedAt: NOW })
    .where(
      and(
        eq(reviewQueue.transactionId, txId),
        eq(reviewQueue.status, 'resolved'),
        eq(reviewQueue.resolutionJson, JSON.stringify({ by: 'user' })),
        eq(reviewQueue.updatedAt, last.at),
      ),
    )
    .run();
}

function loadForWrite(db: Db, id: string, version: number) {
  const row = db.select().from(t).where(eq(t.id, id)).get();
  if (!row) throw notFound('lançamento');
  if (row.version !== version) throw conflict();
  return row;
}

function bump(db: Db, id: string, version: number, values: Record<string, unknown>) {
  const res = db
    .update(t)
    .set({ ...values, version: sql`${t.version} + 1`, updatedAt: NOW })
    .where(and(eq(t.id, id), eq(t.version, version)))
    .run();
  if (res.changes !== 1) throw conflict();
}

export function patchTransaction(db: Db, id: string, body: unknown, actor: string = USER): void {
  const v = txPatch.parse(body);
  const row = loadForWrite(db, id, v.version);
  if (row.deletedAt) throw new HttpError(409, 'lançamento excluído; restaure antes de editar');
  const values: Record<string, unknown> = {};

  const bankFields = [v.description, v.amountCents, v.direction, v.date].some((x) => x !== undefined);
  const part = row.splitParentId;
  // Parte de um desmembramento: descrição e valor são dela; lugar, data e sentido são os do original.
  if (part && (v.direction !== undefined || v.date !== undefined)) {
    throw new HttpError(422, 'parte de desmembramento: data e sentido acompanham o lançamento original');
  }
  if (
    !part &&
    (v.amountCents !== undefined || v.direction !== undefined) &&
    row.splitTotalCents !== null &&
    hasActiveParts(db, id)
  ) {
    throw new HttpError(422, 'lançamento desmembrado: ajuste o valor das partes');
  }
  // Também o capturado já confirmado pela fatura: valor e data passam a ser os do banco.
  if (!part && bankFields && (row.importBatchId || row.statementId)) {
    throw new HttpError(422, 'lançamento importado: valor, data e descrição vêm do banco e não mudam');
  }
  if (v.description !== undefined) values.descriptionRaw = v.description;
  if (v.amountCents !== undefined) values.amountCents = v.amountCents;
  if (v.direction !== undefined) values.direction = v.direction;
  if (v.date !== undefined) {
    Object.assign(values, { purchaseDate: v.date, postingDate: v.date, competenceDate: v.date });
  }
  if (v.categoryId !== undefined) {
    assertCategory(db, v.categoryId);
    Object.assign(values, categoryValues(v.categoryId));
  }
  if (v.treatment !== undefined && v.treatment !== row.treatment) {
    const fixed = systemTreatment(row.kind);
    if (fixed) throw new HttpError(422, 'pagamento de fatura é sempre transferência (regra do sistema)');
    Object.assign(values, { treatment: v.treatment, treatmentSource: 'user', treatmentLocked: true });
  }
  if (v.personId !== undefined) {
    if (v.personId) assertExists(db, people, v.personId, 'pessoa');
    Object.assign(values, { personId: v.personId, personSource: 'user' });
  }
  if (v.notes !== undefined) values.notes = v.notes || null;
  if (v.reviewed !== undefined) values.reviewStatus = v.reviewed ? 'reviewed' : 'pending';
  assertTags(db, v.tagIds);

  withActor(db, actor, (tx) => {
    bump(tx, id, v.version, values);
    if (part && v.amountCents !== undefined && v.amountCents !== row.amountCents) {
      moveSplitAmount(tx, part, row.amountCents, v.amountCents);
    }
    if (v.date !== undefined && row.splitTotalCents !== null) syncSplitParts(tx, [id]);
    if (v.tagIds) setTags(tx, id, v.tagIds);
    if (v.reviewed === true) resolveReviews(tx, id);
    if (v.reviewed === false && row.reviewStatus === 'reviewed') reopenReviews(tx, id);
  });
  // Classificou por aqui: as pendências que perderam o sentido saem já, não na próxima listagem da Revisão.
  if (v.categoryId || v.treatment !== undefined || v.personId !== undefined) settleAi(db);
}

export function deleteTransaction(db: Db, id: string, body: unknown): void {
  const { version } = txVersionBody.parse(body);
  const row = loadForWrite(db, id, version);
  if (row.deletedAt) throw new HttpError(409, 'lançamento já excluído');
  withActor(db, USER, (tx) => {
    bump(tx, id, version, { deletedAt: NOW, deletedBy: 'user' });
    // Parte: o valor volta ao original. Original: as partes saem junto.
    if (row.splitParentId) moveSplitAmount(tx, row.splitParentId, row.amountCents, 0);
    else if (row.splitTotalCents !== null) deleteSplitParts(tx, [id], 'split_parent');
  });
}

export function restoreTransaction(db: Db, id: string, body: unknown): void {
  const { version } = txVersionBody.parse(body);
  const row = loadForWrite(db, id, version);
  if (!row.deletedAt) throw new HttpError(409, 'lançamento não está excluído');
  if (row.deletedBy === 'split_parent') {
    throw new HttpError(409, 'excluído junto com o lançamento original; restaure o original');
  }
  if (row.deletedBy !== 'user') {
    throw new HttpError(409, 'excluído ao desfazer a importação; importe o arquivo de novo');
  }
  withActor(db, USER, (tx) => {
    bump(tx, id, version, { deletedAt: null, deletedBy: null });
    // Parte: o valor sai de novo do original (que precisa ter de onde tirar). Original: as partes voltam.
    if (row.splitParentId) moveSplitAmount(tx, row.splitParentId, 0, row.amountCents);
    else if (row.splitTotalCents !== null) restoreSplitParts(tx, id);
  });
  reconcile(db, [id]);
}

export function createManual(db: Db, body: unknown): string {
  const v = txManual.parse(body);
  assertCategory(db, v.categoryId);
  assertTags(db, v.tagIds);
  if (v.personId) assertExists(db, people, v.personId, 'pessoa');
  let personId = v.personId ?? null;
  let kind: string;
  if (v.cardId) {
    const card = db.select().from(cards).where(eq(cards.id, v.cardId)).get();
    if (!card) throw new HttpError(400, 'cartão não encontrado');
    personId ??= card.holderPersonId;
    kind = v.direction === 'debit' ? 'purchase' : 'credit_adjustment';
  } else if (v.accountId) {
    const acct = db.select().from(accounts).where(eq(accounts.id, v.accountId)).get();
    if (!acct || acct.deletedAt) throw new HttpError(400, 'conta não encontrada');
    personId ??= acct.ownerPersonId;
    kind = v.direction === 'debit' ? 'debit' : 'other';
  } else {
    kind = v.direction === 'debit' ? 'purchase' : 'other';
  }
  const treatment = v.treatment ?? (v.direction === 'credit' ? 'income' : 'personal');
  const id = ulid();
  withActor(db, USER, (tx) => {
    tx.insert(t)
      .values({
        id,
        kind,
        direction: v.direction,
        amountCents: v.amountCents,
        purchaseDate: v.date,
        postingDate: v.date,
        competenceDate: v.date,
        descriptionRaw: v.description,
        cardId: v.cardId ?? null,
        accountId: v.accountId ?? null,
        personId,
        personSource: v.personId ? 'user' : 'default',
        ...categoryValues(v.categoryId ?? null),
        treatment: treatment as Treatment,
        treatmentSource: v.treatment ? 'user' : 'default',
        treatmentLocked: !!v.treatment,
        notes: v.notes || null,
        reviewStatus: 'reviewed',
      })
      .run();
    if (v.tagIds?.length) addTags(tx, id, v.tagIds);
  });
  reconcile(db, [id]);
  applyHistory(db, [id]);
  return id;
}

export function bulkUpdate(db: Db, body: unknown, actor: string = USER): TxBulkResult {
  const v = txBulk.parse(body);
  if (v.categoryId) assertCategory(db, v.categoryId);
  if (v.personId) assertExists(db, people, v.personId, 'pessoa');
  assertTags(db, [...(v.addTagIds ?? []), ...(v.removeTagIds ?? [])]);
  const ids = [...new Set(v.ids)];
  const rows = db
    .select({ id: t.id, kind: t.kind, deletedAt: t.deletedAt, treatment: t.treatment, personId: t.personId })
    .from(t)
    .where(inArray(t.id, ids))
    .all();
  let changed = 0;
  const lastAudit = () =>
    db
      .select({ id: sql<number>`coalesce(max(${auditLog.id}), 0)` })
      .from(auditLog)
      .get()!.id;
  const before = lastAudit();
  withActor(db, actor, (tx) => {
    for (const r of rows) {
      if (r.deletedAt) continue;
      const values: Record<string, unknown> = {};
      if (v.categoryId !== undefined) Object.assign(values, categoryValues(v.categoryId));
      // Pagamento de fatura é sempre transferência: o lote não muda o tratamento dele.
      if (v.treatment !== undefined && v.treatment !== r.treatment && !systemTreatment(r.kind)) {
        Object.assign(values, { treatment: v.treatment, treatmentSource: 'user', treatmentLocked: true });
      }
      if (v.personId !== undefined && v.personId !== r.personId) {
        Object.assign(values, { personId: v.personId, personSource: 'user' });
      }
      if (v.reviewed) values.reviewStatus = 'reviewed';
      if (!Object.keys(values).length && !v.addTagIds?.length && !v.removeTagIds?.length) continue;
      tx.update(t)
        .set({ ...values, version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(eq(t.id, r.id))
        .run();
      if (v.addTagIds?.length) addTags(tx, r.id, v.addTagIds);
      if (v.removeTagIds?.length) removeTags(tx, r.id, v.removeTagIds);
      if (v.reviewed) resolveReviews(tx, r.id);
      changed++;
    }
  });
  const after = lastAudit();
  // Os do mesmo nome ainda sem categoria aprendem com a escolha do lote.
  if (v.categoryId) applyHistory(db);
  if (v.categoryId || v.treatment !== undefined || v.personId !== undefined) settleAi(db);
  return { changed, skipped: ids.length - changed, undoId: changed ? `${before + 1}-${after}` : null };
}

export function registerTransactions(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  const opts = { preHandler: auth };
  type P = { Params: { id: string } };
  app.get('/api/transactions', opts, async (req) => listTransactions(getDb(), req.query));
  app.get<P>('/api/transactions/:id', opts, async (req) => getTransaction(getDb(), req.params.id));
  app.post('/api/transactions', opts, async (req, reply) =>
    reply.code(201).send({ id: createManual(getDb(), req.body) }),
  );
  app.post('/api/transactions/bulk', opts, async (req) => bulkUpdate(getDb(), req.body));
  app.patch<P>('/api/transactions/:id', opts, async (req) => {
    patchTransaction(getDb(), req.params.id, req.body);
    return { ok: true };
  });
  app.delete<P>('/api/transactions/:id', opts, async (req) => {
    deleteTransaction(getDb(), req.params.id, req.body);
    return { ok: true };
  });
  app.post<P>('/api/transactions/:id/splits', opts, async (req, reply) =>
    reply.code(201).send({ id: createSplit(getDb(), req.params.id, req.body) }),
  );
  app.post<P>('/api/transactions/:id/restore', opts, async (req) => {
    restoreTransaction(getDb(), req.params.id, req.body);
    return { ok: true };
  });
}
