/**
 * Pagamento de fatura por boleto (documento interno 2.6). O extrato da conta mostra "PAG BOLETO NU
 * PAGAMENTOS SA" em vez de "FATURA PAGA": sem isto, o pagamento entraria como despesa e somaria de novo
 * as compras do cartão.
 *
 * Boleto (`bill_payment`) pago ao emissor de um cartão cadastrado vira pagamento de fatura (tratamento
 * transferência), ligado à fatura de mesmo valor (vencimento a até 10 dias) e ao "Pagamento efetuado" do
 * cartão, quando houver. Emissores que também cobram outras coisas por boleto (bancos) só contam com uma
 * fatura de mesmo valor. Só muda o que ainda está com o tratamento padrão; o que você escolheu fica.
 */
import { addDays, foldText } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { and, eq, gte, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { closeReviewsOf } from './transfer-pairing';
import { linkCardPayment } from './imports/common';

const { transactions: t, cards, institutions, statements } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
export const CARD_PAYMENT_ACTOR = 'system';

interface Issuer {
  /** Nome da instituição do cartão (dobrado, maiúsculas). */
  inst: RegExp;
  /** Beneficiário do boleto. */
  party: RegExp;
  /** O emissor também cobra outras coisas por boleto: exige fatura de mesmo valor. */
  needsStatement?: boolean;
}

const ISSUERS: Issuer[] = [
  { inst: /\bNU\b|NUBANK/, party: /\bNU PAGAMENTO|\bNUBANK\b/ },
  { inst: /\bC ?& ?A\b|\bCEA\b/, party: /\bCEA PAY\b/ },
  { inst: /BRADESCARD/, party: /BRADESCARD/ },
  { inst: /ITAU/, party: /\bITAU ?UNIBANC|\bITAUCARD\b/, needsStatement: true },
  { inst: /BRADESCO/, party: /\bBRADESCO\b/, needsStatement: true },
  { inst: /SANTANDER/, party: /SANTANDER/, needsStatement: true },
  { inst: /\bINTER\b/, party: /\bBANCO INTER\b/, needsStatement: true },
  { inst: /\bC6\b/, party: /\bC6 ?BANK\b|\bBANCO C6\b/, needsStatement: true },
  { inst: /\bXP\b/, party: /\bBANCO XP\b|\bXP INVESTIMENTOS\b/, needsStatement: true },
  { inst: /PORTO/, party: /\bPORTO ?SEGURO\b|\bPORTOSEG\b/, needsStatement: true },
];

const up = (s: string) => foldText(s).toUpperCase().replace(/\s+/g, ' ');

/** Converte os boletos de fatura (todos, ou só `txIds`). Devolve quantos mudaram. */
export function detectCardPayments(db: Db, txIds?: string[]): number {
  if (txIds && !txIds.length) return 0;
  const touch = txIds ? new Set(txIds) : null;
  const candidates = db
    .select({
      id: t.id,
      counterparty: t.counterparty,
      description: t.descriptionRaw,
      amountCents: t.amountCents,
      date: sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`,
    })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.accountId),
        eq(t.kind, 'bill_payment'),
        eq(t.direction, 'debit'),
        eq(t.treatmentSource, 'default'),
        eq(t.treatmentLocked, false),
      ),
    )
    .all()
    .filter((r) => !touch || touch.has(r.id));
  if (!candidates.length) return 0;
  const cardRows = db
    .select({ id: cards.id, inst: institutions.name })
    .from(cards)
    .innerJoin(institutions, eq(institutions.id, cards.institutionId))
    .where(isNull(cards.deletedAt))
    .all();
  if (!cardRows.length) return 0;

  let changed = 0;
  withActor(db, CARD_PAYMENT_ACTOR, (tx) => {
    for (const c of candidates) {
      const text = up(`${c.counterparty ?? ''} ${c.description}`);
      const issuer = ISSUERS.find((i) => i.party.test(text));
      if (!issuer) continue;
      const pool = cardRows.filter((r) => issuer.inst.test(up(r.inst))).map((r) => r.id);
      if (!pool.length) continue;
      const sts = tx
        .select({ id: statements.id, cardId: statements.cardId })
        .from(statements)
        .where(
          and(
            eq(statements.bankTotalCents, c.amountCents),
            gte(statements.dueDate, addDays(c.date, -10)),
            lte(statements.dueDate, addDays(c.date, 10)),
          ),
        )
        .all()
        .filter((s) => pool.includes(s.cardId));
      const st = sts.length === 1 ? sts[0]! : null;
      if (issuer.needsStatement && !st) continue;
      const cardId = st?.cardId ?? (pool.length === 1 ? pool[0]! : null);
      changed += tx
        .update(t)
        .set({
          kind: 'card_payment',
          treatment: 'transfer',
          cardId,
          statementId: st?.id ?? null,
          merchantId: null,
          version: sql`${t.version} + 1`,
          updatedAt: NOW,
        })
        .where(and(eq(t.id, c.id), eq(t.kind, 'bill_payment')))
        .run().changes;
      linkCardPayment(tx, { id: c.id, amountCents: c.amountCents, date: c.date, cardId, leg: 'out' });
      closeReviewsOf(tx, c.id, ['low_confidence'], { by: 'system', cardPayment: true });
    }
  });
  return changed;
}
