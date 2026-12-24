/**
 * Importação da fatura do cartão em Excel (documento interno 2.4, 2.4.1, 2.4.2 e 2.4.4).
 *
 * Tudo roda dentro de uma transação SQL: a pré-visualização executa o mesmo código e desfaz no fim, então o
 * que o usuário vê é exatamente o que o commit grava.
 */
import {
  addDays,
  competenceDate,
  refundCompetence,
  statementDates,
  statementTotal,
  type LocalDate,
} from '@ped/core';
import { plasticTreatment } from '../plastic-people';
import { schema } from '@ped/db';
import { normalizeMerchant, sameMerchant, type CardLine, type CardStatementFile } from '@ped/importers';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  capturedCandidates,
  capturedInstallmentCandidates,
  guessedCardCandidates,
  isCaptured,
  mergeIntoCaptured,
} from '../captured';
import { HttpError } from '../errors';
import { fold, ImportRun, linkCardPayment, NOW, sha256, ulid } from './common';

const { cards, cardPlastics, people, statements, transactions, installmentGroups, reviewQueue } = schema;

type Treatment = (typeof transactions.$inferInsert)['treatment'];
type Person = typeof people.$inferSelect;
type Plastic = typeof cardPlastics.$inferSelect;

const MERCHANT_KINDS = new Set(['purchase', 'installment', 'refund', 'partial_refund']);
const CREDIT_KINDS = new Set(['refund', 'partial_refund', 'iof_refund']);
const STATUS_RANK: Record<string, number> = { open: 0, closed: 1, partially_paid: 2, paid: 2 };

export interface CardTarget {
  statementId: string;
  statementBefore: Record<string, unknown> | null;
}

/** Compra parcelada estornada de uma vez: valor ≈ parcela × N (a diferença de centavos fica na 1ª). */
function groupTotalMatches(amount: number, perInstallment: number, total: number): boolean {
  return Math.abs(amount - perInstallment * total) <= total;
}

export function importCardStatement(run: ImportRun, f: CardStatementFile): CardTarget {
  const { tx } = run;

  // Cartão: pelo final principal; se não houver, por um final cadastrado como plástico.
  const byMain = tx.select().from(cards).where(eq(cards.last4Main, f.cardLast4)).all();
  let card = byMain.find((c) => c.status !== 'cancelled') ?? byMain[0];
  if (!card) {
    const p = tx.select().from(cardPlastics).where(eq(cardPlastics.last4, f.cardLast4)).get();
    if (p) card = tx.select().from(cards).where(eq(cards.id, p.cardId)).get();
  }
  if (!card) {
    throw new HttpError(
      422,
      `nenhum cartão com final ${f.cardLast4} cadastrado; cadastre-o em Contas antes de importar a fatura`,
    );
  }

  // Fatura: datas reais; o fechamento vem da regra, ajustado pela última compra à vista (2.4.2).
  const existing = tx
    .select()
    .from(statements)
    .where(and(eq(statements.cardId, card.id), eq(statements.referenceMonth, f.referenceMonth)))
    .get();
  const known = tx
    .select({
      referenceMonth: statements.referenceMonth,
      closingDate: statements.closingDate,
      dueDate: statements.dueDate,
    })
    .from(statements)
    .where(and(eq(statements.cardId, card.id), ne(statements.referenceMonth, f.referenceMonth)))
    .all();
  const rule = { dueDay: card.dueDay, closingDaysBeforeDue: card.closingDaysBeforeDue };
  let closing = statementDates(f.referenceMonth, rule, known).closingDate;
  const lastCash = f.lines
    .filter((l) => l.kind === 'purchase' && !l.installment)
    .reduce<LocalDate | null>((m, l) => (!m || l.purchaseDate > m ? l.purchaseDate : m), null);
  if (lastCash && lastCash >= closing) closing = addDays(lastCash, 1);
  if (closing >= f.dueDate) closing = addDays(f.dueDate, -1);

  const fileStatus =
    f.status === 'open'
      ? 'open'
      : f.paidCents !== null && f.paidCents < f.totalCents
        ? 'partially_paid'
        : 'paid';
  // Fatura aberta importada depois da versão fechada/paga: não rebaixa o cabeçalho nem acusa sumiço.
  const stale = !!existing && STATUS_RANK[fileStatus]! < STATUS_RANK[existing.status]!;

  let statementId: string;
  let statementBefore: Record<string, unknown> | null = null;
  if (existing) {
    statementId = existing.id;
    statementBefore = {
      status: existing.status,
      closingDate: existing.closingDate,
      dueDate: existing.dueDate,
      bankTotalCents: existing.bankTotalCents,
      computedTotalCents: existing.computedTotalCents,
      paidCents: existing.paidCents,
      integrity: existing.integrity,
    };
    if (!stale) {
      tx.update(statements)
        .set({
          status: fileStatus,
          closingDate: closing,
          dueDate: f.dueDate,
          bankTotalCents: f.totalCents,
          paidCents: f.paidCents,
          version: sql`${statements.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(statements.id, existing.id))
        .run();
    }
  } else {
    statementId = ulid();
    tx.insert(statements)
      .values({
        id: statementId,
        cardId: card.id,
        referenceMonth: f.referenceMonth,
        closingDate: closing,
        dueDate: f.dueDate,
        status: fileStatus,
        bankTotalCents: f.totalCents,
        paidCents: f.paidCents,
      })
      .run();
  }
  const postingDate = stale ? (existing!.closingDate ?? closing) : closing;

  // Pessoas e plásticos
  const persons = tx.select().from(people).all();
  const personById = new Map(persons.map((p) => [p.id, p]));
  const plastics = tx.select().from(cardPlastics).where(eq(cardPlastics.cardId, card.id)).all();
  const findPersonByName = (name: string | null): Person | null => {
    if (!name) return null;
    const n = fold(name);
    const exact = persons.filter((p) => p.active && fold(p.name) === n);
    if (exact.length === 1) return exact[0]!;
    const first = n.split(' ')[0]!;
    const byFirst = persons.filter((p) => p.active && fold(p.name).split(' ')[0] === first);
    return byFirst.length === 1 ? byFirst[0]! : null;
  };
  const plasticFor = (l: CardLine): Plastic | null => {
    if (!l.plasticLast4 || l.kind === 'card_payment') return null;
    const same = plastics.filter((p) => p.last4 === l.plasticLast4);
    if (same.length) {
      return (
        same.find((p) => (l.holder === 'adicional') === (p.kind === 'additional')) ??
        same.find((p) => p.active) ??
        same[0]!
      );
    }
    // Final novo: cadastro automático + revisão (2.4.1).
    const person =
      l.holder === 'adicional'
        ? findPersonByName(l.holderName)
        : card.holderPersonId
          ? (personById.get(card.holderPersonId) ?? null)
          : null;
    const created: Plastic = {
      id: ulid(),
      cardId: card.id,
      last4: l.plasticLast4,
      personId: person?.id ?? null,
      kind: l.plasticKind ?? (l.holder === 'adicional' ? 'additional' : 'physical'),
      label: null,
      active: true,
      createdAt: '',
      updatedAt: '',
      version: 1,
    };
    const { createdAt: _c, updatedAt: _u, ...values } = created;
    tx.insert(cardPlastics).values(values).run();
    plastics.push(created);
    run.newPlastics.push({ last4: created.last4, kind: created.kind, person: person?.name ?? null });
    run.review('unknown_plastic', {
      statementId,
      detail: { last4: created.last4, kind: created.kind, row: l.row, person: person?.name ?? null },
    });
    return created;
  };
  const personFor = (l: CardLine, plastic: Plastic | null): Person | null => {
    const id =
      plastic?.personId ??
      (l.holder === 'adicional' ? findPersonByName(l.holderName)?.id : card.holderPersonId) ??
      null;
    return id ? (personById.get(id) ?? null) : null;
  };
  // Adicional sem dono conhecido conta como Terceiro (plastic-people.ts).
  const treatmentFor = (kind: string, person: Person | null, plastic: Plastic | null): Treatment =>
    kind === 'card_payment' ? 'transfer' : plasticTreatment(person?.role, plastic?.kind ?? 'physical');

  // Impressões digitais com ordinal (2.4): duas compras idênticas no mesmo dia continuam duas.
  const seen = new Map<string, number>();
  const prints = f.lines.map((l) => {
    const base = [
      card.id,
      l.plasticLast4 ?? '',
      l.purchaseDate,
      l.amountCents,
      normalizeMerchant(l.description).key || fold(l.description),
      l.installment ? `${l.installment.number}/${l.installment.total}` : '',
    ].join('|');
    const ordinal = seen.get(base) ?? 0;
    seen.set(base, ordinal + 1);
    return `card:${sha256(`${base}|${ordinal}`)}`;
  });

  // Pool de compras do cartão (banco + esta fatura) para vincular estornos, ajustes e IOF.
  interface PoolTx {
    id: string;
    kind: string;
    amountCents: number;
    purchaseDate: string | null;
    descriptionRaw: string;
    installmentGroupId: string | null;
    installmentNumber: number | null;
    competenceDate: string;
    treatment: Treatment;
    personId: string | null;
    originalCurrency: string | null;
  }
  const poolCols = {
    id: transactions.id,
    kind: transactions.kind,
    amountCents: transactions.amountCents,
    purchaseDate: transactions.purchaseDate,
    descriptionRaw: transactions.descriptionRaw,
    installmentGroupId: transactions.installmentGroupId,
    installmentNumber: transactions.installmentNumber,
    competenceDate: transactions.competenceDate,
    treatment: transactions.treatment,
    personId: transactions.personId,
    originalCurrency: transactions.originalCurrency,
  };
  const refunded = new Map<string, number>();
  for (const r of tx
    .select({ rel: transactions.relatedTransactionId, amount: transactions.amountCents })
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, card.id),
        eq(transactions.direction, 'credit'),
        isNull(transactions.deletedAt),
        sql`${transactions.relatedTransactionId} IS NOT NULL`,
      ),
    )
    .all())
    refunded.set(r.rel!, (refunded.get(r.rel!) ?? 0) + r.amount);

  const groupsUsedHere = new Set<string>();
  const foreignHere: { id: string; date: string; desc: string }[] = [];
  const iofHere: { id: string; line: CardLine }[] = [];
  const statementTxIds = new Set<string>();

  const insertLine = (
    l: CardLine,
    i: number,
    extra: Partial<typeof transactions.$inferInsert>,
    meta: { link: string | null; review: string | null },
  ) => {
    const raw = run.rawRecord(prints[i]!, 'xlsx', {
      ...l,
      cardId: card.id,
      referenceMonth: f.referenceMonth,
    });
    const plastic = plasticFor(l);
    const person = personFor(l, plastic);
    const kind = (extra.kind as string | undefined) ?? l.kind;
    const id = ulid();
    tx.insert(transactions)
      .values({
        id,
        kind,
        direction: l.amountCents < 0 ? 'credit' : 'debit',
        amountCents: Math.abs(l.amountCents),
        originalAmount: l.foreign?.amountCents ?? null,
        originalCurrency: l.foreign?.currency ?? null,
        fxRate: l.foreign?.rate ?? null,
        isInternational: !!l.foreign || /internacional/i.test(l.description),
        purchaseDate: l.purchaseDate,
        postingDate,
        cardId: card.id,
        plasticId: plastic?.id ?? null,
        statementId,
        personId: person?.id ?? null,
        competenceDate: l.installment ? competenceDate(l.purchaseDate, l.installment.number) : l.purchaseDate,
        descriptionRaw: l.description,
        merchantId: MERCHANT_KINDS.has(l.kind) ? run.merchant(stripPrefix(l.description)) : null,
        installmentNumber: l.installment?.number ?? null,
        installmentTotal: l.installment?.total ?? null,
        importBatchId: run.batchId,
        treatment: treatmentFor(kind, person, plastic),
        ...extra,
      })
      .run();
    run.source(id, raw.id);
    statementTxIds.add(id);
    run.counts.new++;
    run.lines.push(
      lineOut(l, {
        kind,
        treatment: (extra.treatment as string | undefined) ?? treatmentFor(kind, person, plastic),
        person: person?.name ?? null,
        status: 'new',
        ...meta,
      }),
    );
    return { id, raw, person };
  };

  // 1) Linhas já conhecidas (mesma impressão digital com transação ativa).
  const pending: number[] = [];
  f.lines.forEach((l, i) => {
    run.counts.lines++;
    const raw = tx
      .select({ id: schema.rawRecords.id })
      .from(schema.rawRecords)
      .where(eq(schema.rawRecords.fingerprint, prints[i]!))
      .get();
    const active = raw ? run.activeTransactionOf(raw.id) : undefined;
    if (!active) return pending.push(i);
    statementTxIds.add(active.id);
    if (active.statementId !== statementId) {
      // Compra no dia do fechamento que a fatura aberta mostrava num mês e a fechada em outro.
      tx.update(transactions)
        .set({ statementId, postingDate, version: sql`${transactions.version} + 1`, updatedAt: NOW })
        .where(eq(transactions.id, active.id))
        .run();
      tx.update(reviewQueue)
        .set({
          status: 'resolved',
          resolutionJson: JSON.stringify({ by: 'import', movedTo: f.referenceMonth }),
          version: sql`${reviewQueue.version} + 1`,
          updatedAt: NOW,
        })
        .where(
          and(
            eq(reviewQueue.transactionId, active.id),
            eq(reviewQueue.reason, 'missing_in_reimport'),
            eq(reviewQueue.status, 'open'),
          ),
        )
        .run();
      run.counts.moved++;
      run.lines.push(lineOut(l, { status: 'moved' }));
    } else {
      run.counts.known++;
      run.lines.push(lineOut(l, { status: 'known' }));
    }
  });

  // 1b) Pagamento já lançado nesta fatura com outro final: o banco passa a mostrar o final novo depois da troca
  // do cartão, e a impressão digital muda (#32). Fica o lançamento que já existe.
  for (const i of [...pending]) {
    const l = f.lines[i]!;
    if (l.kind !== 'card_payment') continue;
    const same = tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.statementId, statementId),
          eq(transactions.kind, 'card_payment'),
          eq(transactions.direction, l.amountCents < 0 ? 'credit' : 'debit'),
          eq(transactions.amountCents, Math.abs(l.amountCents)),
          eq(transactions.purchaseDate, l.purchaseDate),
          isNull(transactions.deletedAt),
          sql`${transactions.importBatchId} IS NOT NULL`,
        ),
      )
      .all()
      .find((t) => !statementTxIds.has(t.id));
    if (!same) continue;
    statementTxIds.add(same.id);
    pending.splice(pending.indexOf(i), 1);
    run.counts.known++;
    run.lines.push(lineOut(l, { status: 'known' }));
  }

  // 2) Débitos novos (e pagamentos), para que os créditos achem as compras.
  for (const i of pending) {
    const l = f.lines[i]!;
    if (CREDIT_KINDS.has(l.kind)) continue;
    const extra: Partial<typeof transactions.$inferInsert> = {};
    let link: string | null = null;
    if (l.kind === 'installment' && l.installment) {
      const { number, total } = l.installment;
      const candidates = tx
        .select()
        .from(installmentGroups)
        .where(
          and(
            eq(installmentGroups.cardId, card.id),
            eq(installmentGroups.purchaseDate, l.purchaseDate),
            eq(installmentGroups.installmentTotal, total),
            ne(installmentGroups.status, 'cancelled'),
          ),
        )
        .all()
        .filter((g) => !groupsUsedHere.has(g.id) && sameMerchant(g.description, l.description))
        .sort(
          (a, b) =>
            Math.abs(a.installmentAmountCents - l.amountCents) -
            Math.abs(b.installmentAmountCents - l.amountCents),
        );
      let g = candidates[0];
      if (g) {
        const last = Math.max(g.lastSeenNumber, number);
        tx.update(installmentGroups)
          .set({
            lastSeenNumber: last,
            status: last >= total ? 'finished' : 'active',
            version: sql`${installmentGroups.version} + 1`,
            updatedAt: NOW,
          })
          .where(eq(installmentGroups.id, g.id))
          .run();
      } else {
        const plastic = plasticFor(l);
        g = {
          id: ulid(),
          cardId: card.id,
          personId: personFor(l, plastic)?.id ?? null,
          merchantId: run.merchant(stripPrefix(l.description)),
          description: l.description,
          purchaseDate: l.purchaseDate,
          installmentAmountCents: l.amountCents,
          installmentTotal: total,
          lastSeenNumber: number,
          status: number >= total ? 'finished' : 'active',
          createdAt: '',
          updatedAt: '',
          version: 1,
        };
        const { createdAt: _c, updatedAt: _u, ...values } = g;
        tx.insert(installmentGroups).values(values).run();
      }
      groupsUsedHere.add(g.id);
      extra.installmentGroupId = g.id;

      // O banco avisou a parcela no celular antes de ela aparecer na fatura (#32).
      const competence = competenceDate(l.purchaseDate, number);
      const captured = capturedInstallmentCandidates(tx, {
        cardId: card.id,
        amountCents: l.amountCents,
        competenceDate: competence,
        description: l.description,
      }).filter((c) => !statementTxIds.has(c));
      if (captured.length === 1) {
        const capturedId = captured[0]!;
        const raw = run.rawRecord(prints[i]!, 'xlsx', {
          ...l,
          cardId: card.id,
          referenceMonth: f.referenceMonth,
        });
        const before = mergeIntoCaptured(tx, capturedId, {
          rawRecordId: raw.id,
          statementId,
          postingDate,
          purchaseDate: l.purchaseDate,
          description: l.description,
          merchantId: run.merchant(stripPrefix(l.description)),
          plasticId: plasticFor(l)?.id ?? null,
          installment: { groupId: g.id, number, total, competenceDate: competence },
        });
        statementTxIds.add(capturedId);
        run.capturedMerged.push({ transactionId: capturedId, rawRecordId: raw.id, before });
        run.counts.known++;
        run.lines.push(lineOut(l, { status: 'known', link: 'compra capturada no celular' }));
        continue;
      }
    }
    if (l.kind === 'fee' || l.kind === 'interest' || (l.kind === 'iof' && /financ/i.test(l.description))) {
      run.feesCents += l.amountCents;
    }
    // 2.4/4.1: compra já capturada no celular ou lançada à mão (mesmo cartão e valor, data próxima) recebe a
    // linha da fatura.
    if (l.kind === 'purchase' && !l.installment && l.amountCents > 0 && !Object.keys(extra).length) {
      const cands = capturedCandidates(tx, {
        cardId: card.id,
        amountCents: l.amountCents,
        purchaseDate: l.purchaseDate,
      }).filter((c) => !statementTxIds.has(c));
      // Sem compra igual neste cartão: pode ser uma compra do app do banco lançada no cartão padrão.
      const guessed = cands.length
        ? []
        : guessedCardCandidates(tx, {
            cardId: card.id,
            amountCents: l.amountCents,
            purchaseDate: l.purchaseDate,
          }).filter((c) => !statementTxIds.has(c));
      if (guessed.length === 1) cands.push(guessed[0]!);
      if (cands.length === 1) {
        const capturedId = cands[0]!;
        const raw = run.rawRecord(prints[i]!, 'xlsx', {
          ...l,
          cardId: card.id,
          referenceMonth: f.referenceMonth,
        });
        const plastic = plasticFor(l);
        const captured = isCaptured(tx, capturedId);
        const before = mergeIntoCaptured(tx, capturedId, {
          rawRecordId: raw.id,
          statementId,
          postingDate,
          purchaseDate: l.purchaseDate,
          description: l.description,
          merchantId: run.merchant(stripPrefix(l.description)),
          plasticId: plastic?.id ?? null,
          ...(guessed.length === 1 ? { cardId: card.id } : {}),
        });
        statementTxIds.add(capturedId);
        run.capturedMerged.push({ transactionId: capturedId, rawRecordId: raw.id, before });
        run.counts.known++;
        run.lines.push(
          lineOut(l, {
            status: 'known',
            link: captured ? 'compra capturada no celular' : 'lançamento manual',
          }),
        );
        continue;
      }
      if (cands.length > 1) {
        const { id } = insertLine(l, i, extra, { link: null, review: 'possible_duplicate' });
        run.review('possible_duplicate', {
          transactionId: id,
          statementId,
          detail: { row: l.row, captured: cands },
        });
        continue;
      }
    }
    const { id } = insertLine(l, i, extra, { link, review: null });
    if (l.foreign) foreignHere.push({ id, date: l.purchaseDate, desc: l.description });
    if (l.kind === 'iof') iofHere.push({ id, line: l });
    if (l.kind === 'card_payment') {
      const other = linkCardPayment(tx, {
        id,
        amountCents: Math.abs(l.amountCents),
        date: l.purchaseDate,
        cardId: card.id,
        leg: 'in',
      });
      if (other) {
        link = 'pagamento conciliado com a conta';
        run.lines[run.lines.length - 1]!.link = link;
      }
    }
  }

  // IOF internacional ⇒ compra em moeda estrangeira (pelo estabelecimento citado ou pela data).
  for (const { id, line } of iofHere) {
    const named = line.description.replace(/^iof[^-]*-\s*/i, '');
    const target =
      (named !== line.description && foreignHere.find((p) => sameMerchant(p.desc, named))) ||
      foreignHere.find((p) => p.date === line.purchaseDate);
    if (target) {
      tx.update(transactions)
        .set({ relatedTransactionId: target.id, isInternational: true })
        .where(eq(transactions.id, id))
        .run();
    }
  }

  // 3) Créditos: ajuste de centavos, estorno total/parcelado/parcial e estorno de IOF (2.4.4).
  const pool: PoolTx[] = tx
    .select(poolCols)
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, card.id),
        eq(transactions.direction, 'debit'),
        isNull(transactions.deletedAt),
        inArray(transactions.kind, ['purchase', 'installment', 'iof']),
      ),
    )
    .all();
  const groupInfo = new Map(
    tx
      .select()
      .from(installmentGroups)
      .where(eq(installmentGroups.cardId, card.id))
      .all()
      .map((g) => [g.id, g]),
  );
  const remaining = (p: PoolTx) => p.amountCents - (refunded.get(p.id) ?? 0);
  const byRecency = (date: string) => (a: PoolTx, b: PoolTx) => {
    const da = a.purchaseDate ?? '';
    const db = b.purchaseDate ?? '';
    const aBefore = da <= date;
    const bBefore = db <= date;
    if (aBefore !== bBefore) return aBefore ? -1 : 1;
    return aBefore ? db.localeCompare(da) : da.localeCompare(db);
  };

  for (const i of pending) {
    const l = f.lines[i]!;
    if (!CREDIT_KINDS.has(l.kind)) continue;
    const amount = -l.amountCents;
    let related: PoolTx | null = null;
    let kind = l.kind as string;
    let groupId: string | null = null;
    let link: string | null = null;

    if (l.kind === 'iof_refund') {
      const iofs = pool.filter((p) => p.kind === 'iof' && remaining(p) >= amount);
      related =
        iofs.filter((p) => p.amountCents === amount).sort(byRecency(l.purchaseDate))[0] ??
        iofs.sort(byRecency(l.purchaseDate))[0] ??
        null;
      if (related) link = 'estorno do IOF';
    } else {
      const desc = stripPrefix(l.description);
      const same = pool.filter((p) => p.kind !== 'iof' && sameMerchant(p.descriptionRaw, desc));
      const rounding =
        amount <= 100 &&
        !l.installment &&
        same.find((p) => p.installmentGroupId && p.purchaseDate === l.purchaseDate);
      if (rounding) {
        related = rounding;
        kind = 'installment_rounding';
        groupId = rounding.installmentGroupId;
        link = 'ajuste de centavos do parcelamento';
      } else {
        const tolerance = (p: PoolTx) =>
          p.originalCurrency ? Math.max(100, Math.round(p.amountCents * 0.03)) : 0;
        const exact = same
          .filter(
            (p) => remaining(p) >= amount - tolerance(p) && Math.abs(p.amountCents - amount) <= tolerance(p),
          )
          .sort(byRecency(l.purchaseDate))[0];
        const wholeGroup = !exact
          ? same
              .filter((p) => {
                const g = p.installmentGroupId ? groupInfo.get(p.installmentGroupId) : undefined;
                return g && groupTotalMatches(amount, g.installmentAmountCents, g.installmentTotal);
              })
              .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))[0]
          : undefined;
        if (exact) {
          related = exact;
          kind = 'refund';
          groupId = exact.installmentGroupId;
          link = 'estorno da compra';
        } else if (wholeGroup) {
          related = wholeGroup;
          kind = 'refund';
          groupId = wholeGroup.installmentGroupId;
          link = 'estorno da compra parcelada';
        } else {
          const partial = same
            .filter((p) => {
              const g = p.installmentGroupId ? groupInfo.get(p.installmentGroupId) : undefined;
              const total = g ? g.installmentAmountCents * g.installmentTotal : p.amountCents;
              return total > amount;
            })
            .sort(byRecency(l.purchaseDate))[0];
          if (partial) {
            related = partial;
            kind = 'partial_refund';
            groupId = partial.installmentGroupId;
            link = 'estorno parcial da compra';
          }
        }
      }
    }

    const extra: Partial<typeof transactions.$inferInsert> = {
      kind,
      relatedTransactionId: related?.id ?? null,
      installmentGroupId: groupId,
      competenceDate: refundCompetence(l.purchaseDate, related),
    };
    if (related) {
      extra.treatment = related.treatment;
      extra.personId = related.personId;
      refunded.set(related.id, (refunded.get(related.id) ?? 0) + amount);
      if (related.purchaseDate) link = `${link} de ${brDate(related.purchaseDate)}`;
    } else {
      extra.reviewStatus = 'pending';
    }
    const { id, raw } = insertLine(l, i, extra, {
      link,
      review: related ? null : 'unmatched_refund',
    });
    if (!related) {
      run.review('unmatched_refund', {
        transactionId: id,
        rawRecordId: raw.id,
        statementId,
        detail: { row: l.row, amountCents: amount },
      });
    }
  }

  // 4) Linhas que estavam na fatura e sumiram desta versão: sinaliza, nunca apaga (2.4).
  if (!stale) {
    const fileSet = new Set(prints);
    const previous = tx
      .select({ id: transactions.id, fingerprint: schema.rawRecords.fingerprint })
      .from(transactions)
      .innerJoin(schema.transactionSources, eq(schema.transactionSources.transactionId, transactions.id))
      .innerJoin(schema.rawRecords, eq(schema.rawRecords.id, schema.transactionSources.rawRecordId))
      .where(
        and(
          eq(transactions.statementId, statementId),
          isNull(transactions.deletedAt),
          sql`${transactions.importBatchId} IS NOT NULL`,
        ),
      )
      .all();
    for (const p of previous) {
      if (fileSet.has(p.fingerprint) || !p.fingerprint.startsWith('card:')) continue;
      if (statementTxIds.has(p.id)) continue; // reconhecido por outra impressão digital (1b)
      const open = tx
        .select({ id: reviewQueue.id })
        .from(reviewQueue)
        .where(
          and(
            eq(reviewQueue.transactionId, p.id),
            eq(reviewQueue.reason, 'missing_in_reimport'),
            eq(reviewQueue.status, 'open'),
          ),
        )
        .get();
      run.counts.missing++;
      if (open) continue;
      tx.update(transactions)
        .set({ reviewStatus: 'pending', version: sql`${transactions.version} + 1`, updatedAt: NOW })
        .where(eq(transactions.id, p.id))
        .run();
      run.review('missing_in_reimport', {
        transactionId: p.id,
        statementId,
        detail: { referenceMonth: f.referenceMonth },
      });
    }
  }

  // 5) Total: conferido com as transações ativas da fatura no banco (não só com o arquivo).
  const active = tx
    .select({
      kind: transactions.kind,
      direction: transactions.direction,
      amountCents: transactions.amountCents,
    })
    .from(transactions)
    .where(and(eq(transactions.statementId, statementId), isNull(transactions.deletedAt)))
    .all();
  const computed = statementTotal(active);
  const bank = stale ? existing!.bankTotalCents : f.totalCents;
  const integrity = bank === null ? 'unknown' : computed === bank ? 'ok' : 'mismatch';
  tx.update(statements)
    .set({ computedTotalCents: computed, integrity })
    .where(eq(statements.id, statementId))
    .run();
  if (integrity === 'mismatch' && !run.hasOpenReview('statement_mismatch', { statementId })) {
    run.review('statement_mismatch', {
      statementId,
      detail: { bankCents: bank, computedCents: computed, fileComputedCents: f.computedTotalCents },
    });
    run.notify('total_mismatch', 'statements', statementId);
  }
  if (run.feesCents > 0) {
    run.review('late_fees', { statementId, detail: { cents: run.feesCents } });
    run.notify('late_fee', 'statements', statementId);
  }

  const st = tx.select().from(statements).where(eq(statements.id, statementId)).get()!;
  run.card = {
    id: card.id,
    name: card.name,
    last4: card.last4Main,
    referenceMonth: f.referenceMonth,
    status: st.status,
    closingDate: st.closingDate,
    dueDate: st.dueDate,
    staleSnapshot: stale,
  };
  run.totals = { bankCents: bank, computedCents: computed, integrity };
  return { statementId, statementBefore };
}

/** "Cancelamento Parcial De Compra - Rappi" → "Rappi". */
function stripPrefix(description: string): string {
  return description.replace(/^cancelamento parcial de compra\s*-\s*/i, '');
}

function brDate(d: string): string {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

function lineOut(
  l: CardLine,
  o: {
    kind?: string;
    treatment?: string;
    person?: string | null;
    status: 'new' | 'known' | 'moved';
    link?: string | null;
    review?: string | null;
  },
) {
  return {
    row: l.row,
    date: l.purchaseDate,
    description: l.description,
    amountCents: l.amountCents,
    kind: o.kind ?? l.kind,
    treatment: o.treatment ?? '',
    installment: l.installment ? `${l.installment.number}/${l.installment.total}` : null,
    person: o.person ?? l.holderName,
    plasticLast4: l.plasticLast4,
    status: o.status,
    link: o.link ?? null,
    review: o.review ?? null,
  };
}
