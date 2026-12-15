/**
 * Reclassifica lançamentos de extrato importados antes de o classificador reconhecer o formato (ex.: a
 * NuConta, cujo texto vem por extenso: "Transferência enviada pelo Pix - NOME - …", "Aplicação RDB").
 * Só mexe no que ainda está como o classificador deixou (tipo genérico, tratamento padrão, sem trava);
 * o que o usuário ou uma regra decidiu fica como está. Roda pelo ator `system`, então fica no histórico.
 */
import { systemTreatment } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { classifyMemo } from '@ped/importers';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { findPaidStatement, linkCardPayment } from './imports/common';
import { closeReviewsOf } from './transfer-pairing';

const { transactions: t, cards } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
/** O que o classificador devolve quando não reconhece o texto. */
const FALLBACK_KINDS = ['debit', 'other'];

export function reclassifyBankMemos(db: Db): number {
  const rows = db
    .select({
      id: t.id,
      kind: t.kind,
      direction: t.direction,
      description: t.descriptionRaw,
      counterparty: t.counterparty,
      treatment: t.treatment,
    })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.accountId),
        isNull(t.cardId),
        isNotNull(t.importBatchId),
        inArray(t.kind, FALLBACK_KINDS),
        eq(t.treatmentSource, 'default'),
        eq(t.treatmentLocked, false),
      ),
    )
    .all();
  let changed = 0;
  withActor(db, 'system', (tx) => {
    for (const r of rows) {
      if (!r.description) continue;
      const cls = classifyMemo(r.description, r.direction);
      const counterparty = r.counterparty ?? cls.counterparty ?? null;
      const treatment = systemTreatment(cls.kind) ?? cls.treatment;
      if (cls.kind === r.kind && counterparty === r.counterparty && treatment === r.treatment) continue;
      tx.update(t)
        .set({ kind: cls.kind, counterparty, treatment, version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(eq(t.id, r.id))
        .run();
      // A dúvida era "o que é isto?"; reconhecido, ela some (o Pix recebido continua pedindo decisão).
      if (!cls.review || cls.kind === 'pix_out')
        closeReviewsOf(tx, r.id, ['low_confidence'], { by: 'system', reclassified: true });
      changed++;
    }
  });
  return changed;
}

/**
 * Pagamento de fatura que entrou como tarifa (ex.: "PERS INFINIT 7611 9409", o débito automático da fatura do
 * Personnalité, era lido como tarifa): vira pagamento de fatura, ligado ao cartão e à fatura de mesmo valor,
 * e sai da despesa. Só o que ainda está como o classificador deixou; a categoria só sai se não foi você.
 */
export function reclassifyFeeCardPayments(db: Db): number {
  const rows = db
    .select({
      id: t.id,
      description: t.descriptionRaw,
      amountCents: t.amountCents,
      categorySource: t.categorySource,
      date: sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`,
    })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.accountId),
        isNull(t.cardId),
        isNotNull(t.importBatchId),
        isNull(t.splitParentId),
        eq(t.kind, 'tariff'),
        eq(t.direction, 'debit'),
        eq(t.treatmentSource, 'default'),
        eq(t.treatmentLocked, false),
      ),
    )
    .all()
    .filter((r) => r.description && classifyMemo(r.description, 'debit').kind === 'card_payment');
  if (!rows.length) return 0;
  const cardList = db
    .select({ id: cards.id, name: cards.name })
    .from(cards)
    .where(isNull(cards.deletedAt))
    .all();
  let changed = 0;
  withActor(db, 'system', (tx) => {
    for (const r of rows) {
      const cls = classifyMemo(r.description!, 'debit');
      const { cardId, statementId } = findPaidStatement(tx, {
        hint: cls.cardHint ?? '',
        amountCents: r.amountCents,
        date: r.date,
        cards: cardList,
      });
      const keepCategory = r.categorySource === 'user';
      tx.update(t)
        .set({
          kind: 'card_payment',
          treatment: 'transfer',
          cardId,
          statementId,
          merchantId: null,
          ...(keepCategory
            ? {}
            : {
                categoryId: null,
                categoryStatus: 'none' as const,
                categorySource: null,
                categoryConfidence: null,
              }),
          version: sql`${t.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(t.id, r.id))
        .run();
      linkCardPayment(tx, { id: r.id, amountCents: r.amountCents, date: r.date, cardId, leg: 'out' });
      closeReviewsOf(tx, r.id, ['low_confidence'], { by: 'system', cardPayment: true });
      changed++;
    }
  });
  return changed;
}
