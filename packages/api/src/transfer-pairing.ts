/**
 * Pareamento automático de transferências entre contas próprias (documento interno 2.6). Roda no fim de cada
 * reconciliação de regras (importação, lançamento manual, restauração, mudança de regra), para que uma
 * regra "contraparte é minha conta" já conte como contraparte conhecida.
 *
 * - Par sem ambiguidade ⇒ vínculo `suggested` e item de revisão "possível transferência entre contas".
 * - Par sem ambiguidade com contraparte conhecida (tratamento "transferência" por regra ou pelo usuário)
 *   ⇒ `confirmed`, e a outra perna também vira transferência.
 * - Contraparte com o nome do titular (Pix ou TED para você mesmo; o extrato corta o nome, então vale o
 *   começo dele com pelo menos 12 letras, e um sobrenome pode vir só com a inicial) ⇒ transferência, sem perguntar; o par com ela é confirmado.
 * - Par sem ambiguidade em que uma perna traz o nome do titular cortado pelo banco ("PIX TRANSF PEDRO P04 12":
 *   primeiro nome igual e o resto começo dos sobrenomes) ⇒ também confirmado, sem passar pela revisão. Sozinho
 *   o nome cortado não basta para virar transferência: só vale com o par único (mesmo valor, contas suas).
 * - Par recusado pelo usuário não volta a ser sugerido.
 */
import { foldText, pairTransfers, ulid, type TransferLeg } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { and, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';

const { transactions: t, transferLinks: l, accounts, people, reviewQueue: q } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
export const TRANSFER_ACTOR = 'system';

/** Tipos que podem ser a perna de uma transferência entre contas (além do que já está como transferência). */
const TRANSFER_KINDS = ['transfer_in', 'transfer_out', 'pix_in', 'pix_out', 'other'];

export const nameKey = (s: string) =>
  foldText(s)
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** A contraparte é o próprio titular? `names` já passou por `nameKey`. */
export function isSelfCounterparty(counterparty: string | null, names: readonly string[]): boolean {
  if (!counterparty) return false;
  const c = nameKey(counterparty);
  if (c.length < 12 || !c.includes(' ')) return false;
  return names.some((n) => n === c || n.startsWith(c) || sameAbbreviated(c.split(' '), n.split(' ')));
}

/**
 * Nome do titular cortado pelo extrato ("PEDRO P", "PEDRO PAULO R"): o primeiro nome (3+ letras) é igual e cada
 * palavra seguinte é o começo da palavra do titular na mesma posição. Mais fraco que `isSelfCounterparty`:
 * só serve para confirmar um par único entre contas suas.
 */
export function isTruncatedSelf(counterparty: string | null, names: readonly string[]): boolean {
  if (!counterparty) return false;
  const c = nameKey(counterparty).split(' ').filter(Boolean);
  if (c.length < 2 || c[0]!.length < 3) return false;
  return names.some((n) => {
    const w = n.split(' ');
    return c.length <= w.length && c.every((p, i) => (i === 0 ? p === w[0] : w[i]!.startsWith(p)));
  });
}

/**
 * Mesmo nome palavra a palavra, aceitando inicial no lugar de um sobrenome ("PEDRO PAULO R CUNHA" ≡
 * "PEDRO PAULO REIS CUNHA", nos dois sentidos) e a última palavra cortada pelo banco ("… CUNHA" ≡ "… CU").
 * O primeiro nome tem de ser igual e pelo menos duas palavras inteiras precisam bater.
 */
function sameAbbreviated(c: string[], n: string[]): boolean {
  if (c.length < 2 || c.length > n.length || c[0] !== n[0]) return false;
  let whole = 0;
  for (let i = 0; i < c.length; i++) {
    const a = c[i]!;
    const b = n[i]!;
    if (a === b) whole++;
    else if (
      a.length === 1
        ? !b.startsWith(a)
        : b.length === 1
          ? !a.startsWith(b)
          : !(i === c.length - 1 && b.startsWith(a))
    )
      return false;
  }
  return whole >= 2;
}

/** Nomes dos titulares (pessoas "titular" ativas ou donas de conta), com pelo menos nome e sobrenome. */
export function holderNames(db: Db): string[] {
  const owners = new Set(
    db
      .select({ id: accounts.ownerPersonId })
      .from(accounts)
      .all()
      .map((r) => r.id),
  );
  return db
    .select({ id: people.id, name: people.name, role: people.role })
    .from(people)
    .all()
    .filter((p) => p.role === 'holder' || owners.has(p.id))
    .map((p) => nameKey(p.name))
    .filter((n) => n.includes(' '));
}

/** Pendências que só pedem o tratamento: resolvidas quando uma regra (ou você) já o definiu. */
const TREATMENT_REASONS: (typeof q.reason.enumValues)[number][] = [
  'incoming_pix',
  'possible_own_transfer',
  'low_confidence',
];

/**
 * Pix recebido, possível transferência ou classificação incerta que você já classificou (à mão ou por regra)
 * não precisa mais de decisão: a pendência é dada como resolvida pelo sistema, com o motivo no histórico.
 * A classificação incerta também se resolve com a categoria dada por regra ou por você. Devolve quantas.
 */
export function closeClassifiedPix(db: Db): number {
  const open = (reasons: typeof TREATMENT_REASONS, cond: SQL) =>
    db
      .select({ txId: t.id, treatment: t.treatmentSource, category: t.categorySource })
      .from(q)
      .innerJoin(t, eq(t.id, q.transactionId))
      .where(and(eq(q.status, 'open'), inArray(q.reason, reasons), cond, isNull(t.deletedAt)))
      .all();
  const byTreatment = open(TREATMENT_REASONS, inArray(t.treatmentSource, ['rule', 'user']));
  const byCategory = open(['low_confidence'], inArray(t.categorySource, ['rule', 'user']));
  if (!byTreatment.length && !byCategory.length) return 0;
  withActor(db, TRANSFER_ACTOR, (tx) => {
    for (const r of byTreatment)
      closeReviewsOf(tx, r.txId, TREATMENT_REASONS, {
        by: 'system',
        reason: 'classified',
        source: r.treatment,
      });
    for (const r of byCategory)
      closeReviewsOf(tx, r.txId, ['low_confidence'], {
        by: 'system',
        reason: 'classified',
        source: r.category,
        field: 'category',
      });
  });
  return byTreatment.length + byCategory.length;
}

/** Lançamentos de conta para você mesmo viram transferência (só onde o tratamento é o padrão). */
function markSelfTransfers(tx: Db, names: readonly string[], touch: Set<string> | null): void {
  if (!names.length) return;
  const ids = tx
    .select({ id: t.id, counterparty: t.counterparty })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.accountId),
        isNotNull(t.counterparty),
        inArray(t.kind, TRANSFER_KINDS),
        eq(t.treatmentSource, 'default'),
        eq(t.treatmentLocked, false),
        ne(t.treatment, 'transfer'),
      ),
    )
    .all()
    .filter((r) => (!touch || touch.has(r.id)) && isSelfCounterparty(r.counterparty, names))
    .map((r) => r.id);
  for (let i = 0; i < ids.length; i += 500) markTransfer(tx, ids.slice(i, i + 500), 'default');
  for (const id of ids)
    closeReviewsOf(tx, id, ['possible_own_transfer', 'incoming_pix'], { by: 'system', self: true });
}

/** Vínculos vivos (sugeridos ou confirmados) de cada lançamento. */
export function linkedIds(db: Db): Set<string> {
  const out = new Set<string>();
  for (const r of db
    .select({ o: l.outTransactionId, i: l.inTransactionId })
    .from(l)
    .where(ne(l.status, 'rejected'))
    .all()) {
    out.add(r.o);
    out.add(r.i);
  }
  return out;
}

/** Fecha os itens de revisão abertos dos motivos dados e marca o lançamento revisado se não sobrar nenhum. */
export function closeReviewsOf(
  tx: Db,
  txId: string,
  reasons: (typeof q.reason.enumValues)[number][],
  resolution: Record<string, unknown>,
  status: 'resolved' | 'dismissed' = 'resolved',
): void {
  if (reasons.length) {
    tx.update(q)
      .set({
        status,
        resolutionJson: JSON.stringify(resolution),
        version: sql`${q.version} + 1`,
        updatedAt: NOW,
      })
      .where(and(eq(q.transactionId, txId), eq(q.status, 'open'), inArray(q.reason, reasons)))
      .run();
  }
  const open = tx
    .select({ id: q.id })
    .from(q)
    .where(and(eq(q.transactionId, txId), eq(q.status, 'open')))
    .get();
  if (!open) {
    tx.update(t)
      .set({ reviewStatus: 'reviewed', version: sql`${t.version} + 1`, updatedAt: NOW })
      .where(and(eq(t.id, txId), eq(t.reviewStatus, 'pending')))
      .run();
  }
}

/** Marca as pernas como transferência (sem mexer em pagamento de fatura nem no que já está assim). */
export function markTransfer(tx: Db, ids: string[], by: 'default' | 'user'): void {
  tx.update(t)
    .set({
      treatment: 'transfer',
      treatmentSource: by,
      ...(by === 'user' ? { treatmentLocked: true } : {}),
      version: sql`${t.version} + 1`,
      updatedAt: NOW,
    })
    .where(and(inArray(t.id, ids), ne(t.kind, 'card_payment'), ne(t.treatment, 'transfer')))
    .run();
}

function loadLegs(db: Db, names: readonly string[]) {
  const linked = linkedIds(db);
  return (
    db
      .select({
        id: t.id,
        accountId: t.accountId,
        ownerId: accounts.ownerPersonId,
        direction: t.direction,
        amountCents: t.amountCents,
        date: sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`,
        treatment: t.treatment,
        treatmentSource: t.treatmentSource,
        treatmentLocked: t.treatmentLocked,
        counterparty: t.counterparty,
      })
      .from(t)
      .innerJoin(accounts, eq(accounts.id, t.accountId))
      .where(
        and(
          isNull(t.deletedAt),
          isNotNull(t.accountId),
          ne(t.kind, 'card_payment'),
          or(inArray(t.kind, TRANSFER_KINDS), eq(t.treatment, 'transfer')),
        ),
      )
      .all()
      .filter((r) => !linked.has(r.id))
      // Tratamento travado pelo usuário em outra coisa: ele já decidiu que não é transferência.
      .filter((r) => !(r.treatmentLocked && r.treatment !== 'transfer'))
      .map((r): TransferLeg => ({
        id: r.id,
        accountId: r.accountId!,
        ownerId: r.ownerId,
        direction: r.direction,
        amountCents: r.amountCents,
        date: r.date,
        known:
          (r.treatment === 'transfer' &&
            (r.treatmentSource !== 'default' || isSelfCounterparty(r.counterparty, names))) ||
          isTruncatedSelf(r.counterparty, names),
      }))
  );
}

function isKnown(db: Db, id: string, names: readonly string[]): boolean {
  const r = db
    .select({ tr: t.treatment, src: t.treatmentSource, cp: t.counterparty })
    .from(t)
    .where(eq(t.id, id))
    .get();
  return (
    !!r &&
    ((r.tr === 'transfer' && (r.src !== 'default' || isSelfCounterparty(r.cp, names))) ||
      isTruncatedSelf(r.cp, names))
  );
}

function lockedElsewhere(db: Db, id: string): boolean {
  const r = db.select({ tr: t.treatment, locked: t.treatmentLocked }).from(t).where(eq(t.id, id)).get();
  return !!r && r.locked && r.tr !== 'transfer';
}

/**
 * Pareia o que der (só pares que tocam `txIds`, quando informado) e promove sugestões cuja contraparte
 * ficou conhecida. Devolve quantos vínculos foram criados ou confirmados.
 */
export function pairOwnTransfers(db: Db, txIds?: string[]): number {
  if (txIds && !txIds.length) return 0;
  const touch = txIds ? new Set(txIds) : null;
  const blocked = new Set(
    db
      .select({ o: l.outTransactionId, i: l.inTransactionId })
      .from(l)
      .where(eq(l.status, 'rejected'))
      .all()
      .map((r) => `${r.o}|${r.i}`),
  );
  const names = holderNames(db);
  withActor(db, TRANSFER_ACTOR, (tx) => markSelfTransfers(tx, names, touch));
  const pairs = pairTransfers(loadLegs(db, names), blocked).filter(
    (p) => !touch || touch.has(p.outId) || touch.has(p.inId),
  );
  let n = 0;
  withActor(db, TRANSFER_ACTOR, (tx) => {
    for (const p of pairs) {
      const id = ulid();
      tx.insert(l)
        .values({
          id,
          outTransactionId: p.outId,
          inTransactionId: p.inId,
          status: p.sure ? 'confirmed' : 'suggested',
          matchedBy: p.sure ? 'rule' : 'amount_date',
          score: p.sure ? 1 : 0.8,
        })
        .run();
      n++;
      if (p.sure) {
        markTransfer(tx, [p.outId, p.inId], 'default');
        for (const leg of [p.outId, p.inId]) {
          closeReviewsOf(tx, leg, ['possible_own_transfer', 'incoming_pix'], { by: 'system', linkId: id });
        }
        continue;
      }
      const open = tx
        .select({ id: q.id })
        .from(q)
        .where(and(eq(q.transactionId, p.outId), eq(q.reason, 'possible_own_transfer'), eq(q.status, 'open')))
        .get();
      if (open) {
        tx.update(q)
          .set({ detailJson: JSON.stringify({ linkId: id }), version: sql`${q.version} + 1`, updatedAt: NOW })
          .where(eq(q.id, open.id))
          .run();
      } else {
        tx.insert(q)
          .values({
            id: ulid(),
            transactionId: p.outId,
            reason: 'possible_own_transfer',
            detailJson: JSON.stringify({ linkId: id }),
          })
          .run();
        tx.update(t)
          .set({ reviewStatus: 'pending', version: sql`${t.version} + 1`, updatedAt: NOW })
          .where(and(eq(t.id, p.outId), ne(t.reviewStatus, 'pending')))
          .run();
      }
    }

    // Sugestões antigas cuja contraparte passou a ser conhecida (regra "minhas contas", decisão do usuário,
    // nome do titular cortado pelo banco).
    const pending = tx
      .select()
      .from(l)
      .where(and(eq(l.status, 'suggested'), eq(l.matchedBy, 'amount_date')))
      .all()
      .filter((s) => !touch || touch.has(s.outTransactionId) || touch.has(s.inTransactionId))
      .filter((s) => isKnown(tx, s.outTransactionId, names) || isKnown(tx, s.inTransactionId, names))
      // Você travou uma das pernas em outro tratamento: a sugestão fica para você decidir.
      .filter((s) => !lockedElsewhere(tx, s.outTransactionId) && !lockedElsewhere(tx, s.inTransactionId));
    for (const s of pending) {
      tx.update(l)
        .set({
          status: 'confirmed',
          matchedBy: 'rule',
          score: 1,
          version: sql`${l.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(l.id, s.id))
        .run();
      markTransfer(tx, [s.outTransactionId, s.inTransactionId], 'default');
      for (const leg of [s.outTransactionId, s.inTransactionId]) {
        closeReviewsOf(tx, leg, ['possible_own_transfer', 'incoming_pix'], { by: 'system', linkId: s.id });
      }
      n++;
    }
  });
  return n;
}
