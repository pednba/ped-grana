/**
 * Peças comuns da importação (documento interno 2.4): registros brutos imutáveis, fila de revisão,
 * estabelecimentos e conciliação do pagamento de fatura entre conta e cartão.
 */
import { addDays, ulid } from '@ped/core';
import { schema, type Db } from '@ped/db';
import { matchCardByHint, normalizeMerchant } from '@ped/importers';
import type { ImportLine, ImportSummary } from '@ped/shared';
import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { MergedEntry } from '../captured';

const { rawRecords, reviewQueue, merchants, merchantAliases, transactions, transferLinks, notifications } =
  schema;

/**
 * Leitura da posição dos investimentos (`investments.ts`): também é um lote, para a auditoria, mas não é um
 * arquivo importado — não cria lançamentos, não entra no histórico de importações e não se desfaz.
 */
export const POSITION_PARSER = 'itau-posicao-consolidada';

export const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
export { ulid };
export const PARSER_VERSION = '1';

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

export const fold = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

type ReviewReason = (typeof reviewQueue.$inferInsert)['reason'];

/** Estado de uma importação em andamento: o que vai para o resumo e para o lote. */
export class ImportRun {
  readonly lines: ImportLine[] = [];
  readonly reviewCounts = new Map<string, number>();
  readonly newPlastics: ImportSummary['newPlastics'] = [];
  counts = { lines: 0, new: 0, known: 0, changed: 0, moved: 0, missing: 0 };
  feesCents = 0;
  /** Capturados e manuais que receberam uma linha deste lote (2.4, 4.1); o desfazer os devolve. */
  readonly capturedMerged: MergedEntry[] = [];
  card: ImportSummary['card'] = null;
  account: ImportSummary['account'] = null;
  totals: ImportSummary['totals'] = null;
  balance: ImportSummary['balance'] = null;
  private merchantCache = new Map<string, string>();

  constructor(
    readonly tx: Db,
    readonly batchId: string,
  ) {}

  review(
    reason: ReviewReason,
    ref: {
      transactionId?: string | null;
      rawRecordId?: string | null;
      statementId?: string | null;
      accountId?: string | null;
      detail?: Record<string, unknown>;
    },
  ): void {
    this.tx
      .insert(reviewQueue)
      .values({
        id: ulid(),
        reason,
        transactionId: ref.transactionId ?? null,
        rawRecordId: ref.rawRecordId ?? null,
        statementId: ref.statementId ?? null,
        accountId: ref.accountId ?? null,
        importBatchId: this.batchId,
        detailJson: ref.detail ? JSON.stringify(ref.detail) : null,
      })
      .run();
    this.reviewCounts.set(reason, (this.reviewCounts.get(reason) ?? 0) + 1);
  }

  /** Já existe revisão aberta deste motivo para a fatura/conta? Evita repetir a cada reimportação. */
  hasOpenReview(reason: ReviewReason, ref: { statementId?: string; accountId?: string }): boolean {
    const where = [eq(reviewQueue.reason, reason), eq(reviewQueue.status, 'open')];
    if (ref.statementId) where.push(eq(reviewQueue.statementId, ref.statementId));
    if (ref.accountId) where.push(eq(reviewQueue.accountId, ref.accountId));
    return !!this.tx
      .select({ id: reviewQueue.id })
      .from(reviewQueue)
      .where(and(...where))
      .get();
  }

  notify(kind: 'late_fee' | 'total_mismatch', refTable: string, refId: string): void {
    this.tx.insert(notifications).values({ id: ulid(), kind, refTable, refId }).run();
  }

  /**
   * Registro bruto (imutável). Se a impressão digital já existe — reimportação depois de desfazer, ou a
   * mesma linha vista em outro arquivo —, reaproveita o registro em vez de tentar alterá-lo.
   */
  rawRecord(
    fingerprint: string,
    source: string,
    parsed: unknown,
  ): { id: string; existed: boolean; parsedJson: string | null } {
    const found = this.tx
      .select({ id: rawRecords.id, parsedJson: rawRecords.parsedJson })
      .from(rawRecords)
      .where(eq(rawRecords.fingerprint, fingerprint))
      .get();
    if (found) return { ...found, existed: true };
    const id = ulid();
    const parsedJson = JSON.stringify(parsed);
    this.tx
      .insert(rawRecords)
      .values({
        id,
        importBatchId: this.batchId,
        source,
        sourceApp: 'itau',
        receivedAt: new Date().toISOString(),
        fingerprint,
        parsedJson,
        confidence: 1,
      })
      .run();
    return { id, existed: false, parsedJson };
  }

  /** Estabelecimento pela chave normalizada (alias), criado na primeira vez que aparece. */
  merchant(description: string): string | null {
    return merchantIdFor(this.tx, description, this.merchantCache);
  }

  /** Transação ativa (não desfeita) que nasceu deste registro bruto. */
  activeTransactionOf(rawRecordId: string) {
    return this.tx
      .select({
        id: transactions.id,
        statementId: transactions.statementId,
        reviewStatus: transactions.reviewStatus,
      })
      .from(transactions)
      .innerJoin(schema.transactionSources, eq(schema.transactionSources.transactionId, transactions.id))
      .where(
        and(
          eq(schema.transactionSources.rawRecordId, rawRecordId),
          // Excluída pelo usuário continua "conhecida": a reimportação não a recria.
          or(isNull(transactions.deletedAt), eq(transactions.deletedBy, 'user')),
        ),
      )
      .get();
  }

  source(transactionId: string, rawRecordId: string): void {
    this.tx
      .insert(schema.transactionSources)
      .values({ transactionId, rawRecordId, role: 'primary', matchedBy: 'import', score: 1 })
      .run();
  }

  summaryReviews(): ImportSummary['reviews'] {
    return [...this.reviewCounts].map(([reason, count]) => ({ reason, count }));
  }
}

/** Estabelecimento pela chave normalizada (alias), criado na primeira vez que aparece. */
export function merchantIdFor(tx: Db, description: string, cache?: Map<string, string>): string | null {
  const m = normalizeMerchant(description);
  if (!m.key) return null;
  const cached = cache?.get(m.key);
  if (cached) return cached;
  const alias = tx
    .select({ merchantId: merchantAliases.merchantId })
    .from(merchantAliases)
    .where(eq(merchantAliases.pattern, m.key))
    .get();
  let id = alias?.merchantId;
  if (!id) {
    id = ulid();
    tx.insert(merchants).values({ id, name: m.name }).run();
    tx.insert(merchantAliases).values({ id: ulid(), merchantId: id, pattern: m.key }).run();
  }
  cache?.set(m.key, id);
  return id;
}

/**
 * Pagamento de fatura (2.4.3): o débito "FATURA PAGA" da conta e a linha "Pagamento …" (crédito) na fatura
 * seguinte são as duas pernas da mesma transferência. Liga pelo valor exato e data próxima (±5 dias).
 * `confirmed` quando o cartão do débito já foi identificado pelo nome do produto.
 */
export function linkCardPayment(
  tx: Db,
  side: { id: string; amountCents: number; date: string; cardId: string | null; leg: 'out' | 'in' },
): string | null {
  const linked = (txId: string) =>
    tx
      .select({ id: transferLinks.id })
      .from(transferLinks)
      .where(
        and(
          or(eq(transferLinks.outTransactionId, txId), eq(transferLinks.inTransactionId, txId)),
          sql`${transferLinks.status} != 'rejected'`,
        ),
      )
      .get();
  if (linked(side.id)) return null;
  const other = tx
    .select({
      id: transactions.id,
      cardId: transactions.cardId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.kind, 'card_payment'),
        eq(transactions.direction, side.leg === 'out' ? 'credit' : 'debit'),
        eq(transactions.amountCents, side.amountCents),
        isNull(transactions.deletedAt),
        side.leg === 'out'
          ? sql`${transactions.statementId} IS NOT NULL`
          : sql`${transactions.accountId} IS NOT NULL`,
        gte(sql`coalesce(${transactions.purchaseDate}, ${transactions.postingDate})`, addDays(side.date, -5)),
        lte(sql`coalesce(${transactions.purchaseDate}, ${transactions.postingDate})`, addDays(side.date, 5)),
      ),
    )
    .all()
    .filter((o) => !linked(o.id))
    .filter((o) => !side.cardId || !o.cardId || o.cardId === side.cardId);
  if (other.length !== 1) return null;
  const o = other[0]!;
  const [outId, inId] = side.leg === 'out' ? [side.id, o.id] : [o.id, side.id];
  const sure = !!side.cardId && !!o.cardId && side.cardId === o.cardId;
  tx.insert(transferLinks)
    .values({
      id: ulid(),
      outTransactionId: outId,
      inTransactionId: inId,
      status: sure ? 'confirmed' : 'suggested',
      matchedBy: 'amount_date',
      score: sure ? 1 : 0.8,
    })
    .run();
  return o.id;
}

/**
 * Qual fatura um pagamento de fatura do extrato pagou: cartões pelo texto do banco (produto) e, entre as
 * faturas que vencem a até 10 dias, a de mesmo valor; sem valor igual, a única do cartão indicado.
 */
export function findPaidStatement(
  tx: Db,
  p: { hint: string; amountCents: number; date: string; cards: readonly { id: string; name: string }[] },
): { cardId: string | null; statementId: string | null } {
  const hinted = matchCardByHint(p.hint, p.cards);
  const pool = hinted.length ? hinted : p.cards.map((c) => c.id);
  const sts = tx
    .select({
      id: schema.statements.id,
      cardId: schema.statements.cardId,
      bank: schema.statements.bankTotalCents,
    })
    .from(schema.statements)
    .where(
      and(
        gte(schema.statements.dueDate, addDays(p.date, -10)),
        lte(schema.statements.dueDate, addDays(p.date, 10)),
      ),
    )
    .all()
    .filter((s) => pool.includes(s.cardId));
  const byAmount = sts.filter((s) => s.bank === p.amountCents);
  const st = byAmount.length === 1 ? byAmount[0] : sts.length === 1 && hinted.length ? sts[0] : undefined;
  if (st) return { cardId: st.cardId, statementId: st.id };
  return { cardId: hinted.length === 1 ? hinted[0]! : null, statementId: null };
}
