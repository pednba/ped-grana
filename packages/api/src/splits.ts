/**
 * Desmembramento de lançamento (pedido de 13/12/2026): partes presas ao lançamento original, cada uma com
 * categoria, tratamento, pessoa e tags próprias. O valor de cada parte sai do original, que guarda o total do
 * banco em `splitTotalCents` (original + partes ativas = total, sempre) — assim faturas, extratos e saldos
 * continuam batendo e a soma das partes nunca passa do total.
 *
 * A parte ocupa o mesmo lugar do original (conta/cartão, fatura, datas, sentido, tipo): quando o original
 * muda de lugar (a fatura confirma uma compra capturada, por exemplo), as partes vão junto
 * (`syncSplitParts`). Excluir uma parte devolve o valor ao original; excluir o original exclui as partes
 * (deletedBy 'split_parent') e restaurá-lo as traz de volta.
 */
import { systemTreatment, ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { txSplit, type TxDetail } from '@ped/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { conflict, HttpError, notFound } from './errors';

const { transactions: t, transactionTags } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const bump = sql`${t.version} + 1`;

/** Valor para comparar com uma linha do banco: o total do original desmembrado, ou o próprio valor. */
export const bankAmountSql = sql`coalesce(${t.splitTotalCents}, ${t.amountCents})`;

/** O que a parte copia do original e acompanha quando ele muda de lugar. */
const PLACE = [
  'kind',
  'direction',
  'cardId',
  'plasticId',
  'statementId',
  'accountId',
  'purchaseDate',
  'processingDate',
  'postingDate',
  'competenceDate',
  'currency',
] as const;

function placeOf(row: typeof t.$inferSelect) {
  return Object.fromEntries(PLACE.map((k) => [k, row[k]])) as Pick<
    typeof t.$inferSelect,
    (typeof PLACE)[number]
  >;
}

function activeParts(db: Db, parentId: string) {
  return db
    .select()
    .from(t)
    .where(and(eq(t.splitParentId, parentId), isNull(t.deletedAt)))
    .all();
}

/** Cria uma parte com `amountCents` tirados do original. Devolve o id da parte. */
export function createSplit(db: Db, parentId: string, body: unknown): string {
  const v = txSplit.parse(body);
  const p = db.select().from(t).where(eq(t.id, parentId)).get();
  if (!p) throw notFound('lançamento');
  if (p.version !== v.version) throw conflict();
  if (p.deletedAt) throw new HttpError(409, 'lançamento excluído; restaure antes de desmembrar');
  if (p.splitParentId) throw new HttpError(422, 'esta já é uma parte; desmembre o lançamento original');
  if (systemTreatment(p.kind)) throw new HttpError(422, 'pagamento de fatura não pode ser desmembrado');
  if (v.amountCents > p.amountCents) {
    throw new HttpError(422, 'as partes não podem passar do valor do lançamento original');
  }
  const id = ulid();
  withActor(db, 'user', (tx) => {
    const res = tx
      .update(t)
      .set({
        amountCents: p.amountCents - v.amountCents,
        splitTotalCents: p.splitTotalCents ?? p.amountCents,
        version: bump,
        updatedAt: NOW,
      })
      .where(and(eq(t.id, p.id), eq(t.version, v.version)))
      .run();
    if (res.changes !== 1) throw conflict();
    tx.insert(t)
      .values({
        id,
        ...placeOf(p),
        amountCents: v.amountCents,
        descriptionRaw: v.description ?? p.descriptionRaw,
        merchantId: p.merchantId,
        counterparty: p.counterparty,
        personId: p.personId,
        personSource: p.personSource,
        categoryId: p.categoryId,
        categoryStatus: p.categoryStatus,
        categorySource: p.categorySource,
        categoryConfidence: p.categoryConfidence,
        treatment: p.treatment,
        treatmentSource: p.treatmentSource,
        treatmentRuleId: p.treatmentRuleId,
        treatmentLocked: p.treatmentLocked,
        reviewStatus: 'reviewed',
        splitParentId: p.id,
      })
      .run();
    const tagRows = tx
      .select({ tagId: transactionTags.tagId })
      .from(transactionTags)
      .where(eq(transactionTags.transactionId, p.id))
      .all();
    if (tagRows.length) {
      tx.insert(transactionTags)
        .values(tagRows.map((r) => ({ transactionId: id, tagId: r.tagId })))
        .run();
    }
  });
  return id;
}

/**
 * Valor da parte mudou de `from` para `to`: a diferença sai do (ou volta ao) original, que não pode ficar
 * negativo. Chamado dentro da escrita da parte.
 */
export function moveSplitAmount(tx: Db, parentId: string, from: number, to: number): void {
  const p = tx.select().from(t).where(eq(t.id, parentId)).get();
  if (!p || p.deletedAt) throw new HttpError(409, 'o lançamento original foi excluído');
  const left = p.amountCents + from - to;
  if (left < 0) throw new HttpError(422, 'as partes não podem passar do valor do lançamento original');
  tx.update(t).set({ amountCents: left, version: bump, updatedAt: NOW }).where(eq(t.id, p.id)).run();
}

/** O original tem partes ativas? (Então valor e sentido dele não se editam à mão.) */
export function hasActiveParts(db: Db, parentId: string): boolean {
  return !!db
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.splitParentId, parentId), isNull(t.deletedAt)))
    .get();
}

/** As partes ativas voltam a ocupar o lugar dos originais (depois de fundir, desfundir ou mudar a data). */
export function syncSplitParts(tx: Db, parentIds: string[]): void {
  for (const id of parentIds) {
    const p = tx.select().from(t).where(eq(t.id, id)).get();
    if (!p || p.splitTotalCents === null) continue;
    const place = placeOf(p);
    for (const c of activeParts(tx, id)) {
      if (PLACE.every((k) => c[k] === place[k])) continue;
      tx.update(t)
        .set({ ...place, version: bump, updatedAt: NOW })
        .where(eq(t.id, c.id))
        .run();
    }
  }
}

/** Exclui junto as partes ativas dos originais excluídos. */
export function deleteSplitParts(tx: Db, parentIds: string[], by: 'split_parent' | 'import_undo'): void {
  for (let i = 0; i < parentIds.length; i += 500) {
    tx.update(t)
      .set({ deletedAt: NOW, deletedBy: by, version: bump, updatedAt: NOW })
      .where(and(inArray(t.splitParentId, parentIds.slice(i, i + 500)), isNull(t.deletedAt)))
      .run();
  }
}

/** Original restaurado: as partes que saíram junto com ele voltam. */
export function restoreSplitParts(tx: Db, parentId: string): void {
  tx.update(t)
    .set({ deletedAt: null, deletedBy: null, version: bump, updatedAt: NOW })
    .where(and(eq(t.splitParentId, parentId), eq(t.deletedBy, 'split_parent')))
    .run();
}

/** Para o detalhe do lançamento. */
export function splitOf(
  db: Db,
  row: { id: string; amountCents: number; splitParentId: string | null; splitTotalCents: number | null },
): TxDetail['split'] {
  if (row.splitParentId) {
    const p = db
      .select({
        id: t.id,
        description: t.descriptionRaw,
        amountCents: t.amountCents,
        total: t.splitTotalCents,
        deletedAt: t.deletedAt,
      })
      .from(t)
      .where(eq(t.id, row.splitParentId))
      .get();
    if (!p) return null;
    return {
      parent: {
        id: p.id,
        description: p.description,
        totalCents: p.total ?? p.amountCents,
        deleted: !!p.deletedAt,
      },
      parts: [],
      totalCents: p.total ?? p.amountCents,
    };
  }
  if (row.splitTotalCents === null) return null;
  const parts = activeParts(db, row.id)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    .map((c) => ({ id: c.id, description: c.descriptionRaw, amountCents: c.amountCents }));
  if (!parts.length) return null;
  return { parent: null, parts, totalCents: row.splitTotalCents };
}
