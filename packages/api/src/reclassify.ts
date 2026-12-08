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
import { closeReviewsOf } from './transfer-pairing';

const { transactions: t } = schema;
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
