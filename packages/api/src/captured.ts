/**
 * Compras capturadas no celular (marcos 2.3 e 2.4).
 *
 * 2.3 — Uma notificação reconhecida como compra, com valor e final de cartão que batem com um único cartão
 * cadastrado, vira um lançamento "capturado" nesse cartão, sem fatura ainda. A origem fica em
 * `transaction_sources` (o registro bruto da notificação) e a captura aponta para o lançamento.
 *
 * 2.4 — Quando a fatura chega, a linha de compra que casa com um capturado (mesmo cartão, mesmo valor, data
 * até 3 dias de diferença, ainda sem fatura) não vira um lançamento novo: o capturado recebe a fatura e o
 * texto do banco, e passa a ter as duas origens. Mais de um candidato: a linha entra normalmente e a dúvida
 * vai para a Revisão (possível duplicidade). Desfazer a importação devolve o capturado ao estado anterior.
 */
import { addDays, today, ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { applyHistory } from './categorize';
import { merchantIdFor, NOW } from './imports/common';
import { reconcile } from './rules';

const { captures, cards, cardPlastics, people, transactions, transactionSources } = schema;

/** Texto do lançamento quando a notificação não trouxe o estabelecimento. */
export const CAPTURED_DESCRIPTION = 'Compra capturada';
/** Dias de diferença aceitos entre a notificação e a data da compra na fatura. */
export const CAPTURE_MATCH_DAYS = 3;

type Capture = typeof captures.$inferSelect;

/** 1 se o lançamento nasceu de uma captura no celular. */
export const capturedSql = sql<number>`EXISTS (SELECT 1 FROM ${captures} WHERE ${captures.transactionId} = ${transactions.id})`;

/** Origem mostrada: importado (ou capturado já confirmado pela fatura), capturado ou manual. */
export function originOf(r: {
  importBatchId: string | null;
  statementId: string | null;
  captured: number | boolean;
}): 'import' | 'capture' | 'manual' {
  if (r.importBatchId) return 'import';
  if (r.captured) return r.statementId ? 'import' : 'capture';
  return 'manual';
}

/** Cartão (e plástico) do final informado; só quando há exatamente um cartão em uso com esse final. */
function cardOf(tx: Db, last4: string) {
  const byPlastic = tx
    .select({ cardId: cardPlastics.cardId, plasticId: cardPlastics.id, personId: cardPlastics.personId })
    .from(cardPlastics)
    .innerJoin(cards, eq(cards.id, cardPlastics.cardId))
    .where(and(eq(cardPlastics.last4, last4), isNull(cards.deletedAt), ne(cards.status, 'cancelled')))
    .all();
  const byMain = tx
    .select({ cardId: cards.id })
    .from(cards)
    .where(and(eq(cards.last4Main, last4), isNull(cards.deletedAt), ne(cards.status, 'cancelled')))
    .all();
  const ids = new Set([...byPlastic.map((p) => p.cardId), ...byMain.map((c) => c.cardId)]);
  if (ids.size !== 1) return null;
  const cardId = [...ids][0]!;
  const card = tx.select({ holder: cards.holderPersonId }).from(cards).where(eq(cards.id, cardId)).get()!;
  const plastic = byPlastic.length === 1 ? byPlastic[0]! : null;
  return { cardId, plasticId: plastic?.plasticId ?? null, personId: plastic?.personId ?? card.holder };
}

/**
 * Cria o lançamento capturado de uma captura de compra, se ainda não tem e o cartão é inequívoco.
 * Devolve o ID criado ou null.
 */
export function materializeCapture(tx: Db, c: Capture): string | null {
  if (c.transactionId || c.status !== 'purchase' || !c.amountCents || c.amountCents <= 0 || !c.cardLast4)
    return null;
  const target = cardOf(tx, c.cardLast4);
  if (!target) return null;
  const person = target.personId
    ? tx.select({ role: people.role }).from(people).where(eq(people.id, target.personId)).get()
    : undefined;
  const date = today('America/Sao_Paulo', new Date(c.postedAt));
  const id = ulid();
  tx.insert(transactions)
    .values({
      id,
      kind: 'purchase',
      direction: 'debit',
      amountCents: c.amountCents,
      purchaseDate: date,
      competenceDate: date,
      cardId: target.cardId,
      plasticId: target.plasticId,
      personId: target.personId,
      descriptionRaw: c.merchant ?? CAPTURED_DESCRIPTION,
      merchantId: c.merchant ? merchantIdFor(tx, c.merchant) : null,
      treatment:
        person?.role === 'dependent'
          ? 'dependent'
          : person?.role === 'third_party'
            ? 'third_party'
            : 'personal',
    })
    .run();
  tx.insert(transactionSources)
    .values({
      transactionId: id,
      rawRecordId: c.rawRecordId,
      role: 'primary',
      matchedBy: 'capture',
      score: 0.7,
    })
    .run();
  tx.update(captures)
    .set({ transactionId: id, version: sql`${captures.version} + 1`, updatedAt: NOW })
    .where(eq(captures.id, c.id))
    .run();
  return id;
}

/** Capturas de compra ainda sem lançamento (cartão cadastrado depois, parser melhorado): tenta de novo. */
export function materializePendingCaptures(tx: Db): string[] {
  const rows = tx
    .select()
    .from(captures)
    .where(and(eq(captures.status, 'purchase'), isNull(captures.transactionId)))
    .all();
  return rows.map((c) => materializeCapture(tx, c)).filter((id): id is string => !!id);
}

/**
 * Cria os lançamentos das capturas pendentes e aplica as regras do usuário e o histórico do
 * estabelecimento neles. Chamado ao receber capturas, ao reprocessar e na abertura do banco.
 */
export function materializeCaptures(db: Db, actor = 'system:capture'): number {
  const ids = withActor(db, actor, (tx) => materializePendingCaptures(tx));
  if (ids.length) {
    reconcile(db, ids);
    applyHistory(db, ids);
  }
  return ids.length;
}

/**
 * Estado do lançamento antes de receber a linha do banco (4.1): o desfazer da importação o devolve igual.
 * Lotes antigos (só capturados, 2.4) não têm este campo e voltam pelo texto da notificação.
 */
export type MergeBefore = Pick<
  typeof transactions.$inferSelect,
  | 'kind'
  | 'cardId'
  | 'accountId'
  | 'plasticId'
  | 'statementId'
  | 'postingDate'
  | 'purchaseDate'
  | 'competenceDate'
  | 'descriptionRaw'
  | 'merchantId'
  | 'reconciliationStatus'
>;

export interface MergedEntry {
  transactionId: string;
  rawRecordId: string;
  before?: MergeBefore;
}

function snapshot(tx: Db, id: string): MergeBefore {
  return tx
    .select({
      kind: transactions.kind,
      cardId: transactions.cardId,
      accountId: transactions.accountId,
      plasticId: transactions.plasticId,
      statementId: transactions.statementId,
      postingDate: transactions.postingDate,
      purchaseDate: transactions.purchaseDate,
      competenceDate: transactions.competenceDate,
      descriptionRaw: transactions.descriptionRaw,
      merchantId: transactions.merchantId,
      reconciliationStatus: transactions.reconciliationStatus,
    })
    .from(transactions)
    .where(eq(transactions.id, id))
    .get()!;
}

/** A fatura/o extrato vira a origem principal; o que já existia (notificação) fica como origem que confirma. */
function promoteSource(tx: Db, id: string, rawRecordId: string, matchedBy: string): void {
  tx.update(transactionSources)
    .set({ role: 'corroborating' })
    .where(eq(transactionSources.transactionId, id))
    .run();
  tx.insert(transactionSources)
    .values({ transactionId: id, rawRecordId, role: 'primary', matchedBy, score: 0.9 })
    .run();
}

/** 1 se o lançamento nasceu de uma captura (para o texto do vínculo na prévia). */
export function isCaptured(tx: Db, id: string): boolean {
  return !!tx.select({ id: captures.id }).from(captures).where(eq(captures.transactionId, id)).get();
}

/**
 * Lançamentos do cartão ainda sem fatura que podem ser esta linha: capturados no celular (2.4) e manuais
 * (4.1). Fora de importação, débito, mesmo valor, data até 3 dias de diferença.
 */
export function capturedCandidates(
  tx: Db,
  line: { cardId: string; amountCents: number; purchaseDate: string },
): string[] {
  return tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, line.cardId),
        eq(transactions.direction, 'debit'),
        eq(transactions.amountCents, line.amountCents),
        isNull(transactions.statementId),
        isNull(transactions.importBatchId),
        isNull(transactions.deletedAt),
        gte(transactions.purchaseDate, addDays(line.purchaseDate, -CAPTURE_MATCH_DAYS)),
        lte(transactions.purchaseDate, addDays(line.purchaseDate, CAPTURE_MATCH_DAYS)),
      ),
    )
    .all()
    .map((r) => r.id);
}

/**
 * Funde a linha da fatura no lançamento existente: a fatura vira a origem principal (texto, data, plástico)
 * e a notificação, se houver, fica como origem que confirma. O lote não "adota" o lançamento (desfazer não o
 * apaga); devolve o estado anterior para o desfazer.
 */
export function mergeIntoCaptured(
  tx: Db,
  capturedId: string,
  line: {
    rawRecordId: string;
    statementId: string;
    postingDate: string | null;
    purchaseDate: string;
    description: string;
    merchantId: string | null;
    plasticId: string | null;
  },
): MergeBefore {
  const before = snapshot(tx, capturedId);
  tx.update(transactions)
    .set({
      statementId: line.statementId,
      postingDate: line.postingDate,
      purchaseDate: line.purchaseDate,
      competenceDate: line.purchaseDate,
      descriptionRaw: line.description,
      merchantId: line.merchantId,
      ...(line.plasticId ? { plasticId: line.plasticId } : {}),
      reconciliationStatus: 'matched',
      version: sql`${transactions.version} + 1`,
      updatedAt: NOW,
    })
    .where(eq(transactions.id, capturedId))
    .run();
  promoteSource(
    tx,
    capturedId,
    line.rawRecordId,
    isCaptured(tx, capturedId) ? 'capture_match' : 'manual_match',
  );
  return before;
}

/**
 * Lançamentos que podem ser este débito do extrato (4.1): manuais da própria conta (sem cartão) e compras
 * capturadas num cartão do titular da conta que ainda não apareceram em fatura (cartão usado na função
 * débito). Fora de importação, mesmo valor, data até 3 dias.
 */
export function accountCandidates(
  tx: Db,
  line: { accountId: string; ownerPersonId: string | null; amountCents: number; date: string },
): string[] {
  const ownerCards = line.ownerPersonId
    ? tx
        .select({ id: cards.id })
        .from(cards)
        .where(eq(cards.holderPersonId, line.ownerPersonId))
        .all()
        .map((c) => c.id)
    : [];
  return tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.direction, 'debit'),
        eq(transactions.amountCents, line.amountCents),
        isNull(transactions.statementId),
        isNull(transactions.importBatchId),
        isNull(transactions.deletedAt),
        gte(transactions.purchaseDate, addDays(line.date, -CAPTURE_MATCH_DAYS)),
        lte(transactions.purchaseDate, addDays(line.date, CAPTURE_MATCH_DAYS)),
        or(
          and(eq(transactions.accountId, line.accountId), isNull(transactions.cardId)),
          ownerCards.length ? and(inArray(transactions.cardId, ownerCards), capturedSql) : sql`0`,
        ),
      ),
    )
    .all()
    .map((r) => r.id);
}

/** Funde a linha do extrato no lançamento existente; o capturado sai do cartão e passa para a conta. */
export function mergeIntoAccount(
  tx: Db,
  id: string,
  line: {
    rawRecordId: string;
    accountId: string;
    date: string;
    description: string;
    counterparty: string | null;
    merchantId: string | null;
  },
): MergeBefore {
  const before = snapshot(tx, id);
  tx.update(transactions)
    .set({
      accountId: line.accountId,
      cardId: null,
      plasticId: null,
      ...(before.cardId ? { kind: 'debit' } : {}),
      postingDate: line.date,
      purchaseDate: line.date,
      competenceDate: line.date,
      descriptionRaw: line.description,
      ...(line.counterparty ? { counterparty: line.counterparty } : {}),
      ...(line.merchantId ? { merchantId: line.merchantId } : {}),
      reconciliationStatus: 'matched',
      version: sql`${transactions.version} + 1`,
      updatedAt: NOW,
    })
    .where(eq(transactions.id, id))
    .run();
  promoteSource(tx, id, line.rawRecordId, before.cardId ? 'capture_match' : 'manual_match');
  return before;
}

/**
 * Desfazer a importação de uma fatura ou extrato: os lançamentos que ela tinha fundido voltam ao estado
 * anterior (guardado em `before`; nos lotes antigos, só capturados, pelo texto da notificação). A origem
 * do banco sai; o registro bruto fica.
 */
export function unmergeCaptured(tx: Db, merged: MergedEntry[]): void {
  for (const m of merged) {
    if (m.before) {
      tx.delete(transactionSources)
        .where(
          and(
            eq(transactionSources.transactionId, m.transactionId),
            eq(transactionSources.rawRecordId, m.rawRecordId),
          ),
        )
        .run();
      tx.update(transactionSources)
        .set({ role: 'primary' })
        .where(eq(transactionSources.transactionId, m.transactionId))
        .run();
      tx.update(transactions)
        .set({ ...m.before, version: sql`${transactions.version} + 1`, updatedAt: NOW })
        .where(eq(transactions.id, m.transactionId))
        .run();
      continue;
    }
    const cap = tx.select().from(captures).where(eq(captures.transactionId, m.transactionId)).get();
    tx.delete(transactionSources)
      .where(
        and(
          eq(transactionSources.transactionId, m.transactionId),
          eq(transactionSources.rawRecordId, m.rawRecordId),
        ),
      )
      .run();
    tx.update(transactionSources)
      .set({ role: 'primary' })
      .where(eq(transactionSources.transactionId, m.transactionId))
      .run();
    const date = cap ? today('America/Sao_Paulo', new Date(cap.postedAt)) : undefined;
    tx.update(transactions)
      .set({
        statementId: null,
        postingDate: null,
        ...(date ? { purchaseDate: date, competenceDate: date } : {}),
        descriptionRaw: cap?.merchant ?? CAPTURED_DESCRIPTION,
        merchantId: cap?.merchant ? merchantIdFor(tx, cap.merchant) : null,
        reconciliationStatus: 'single',
        version: sql`${transactions.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(transactions.id, m.transactionId))
      .run();
  }
}
