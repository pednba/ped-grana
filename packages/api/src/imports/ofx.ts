/**
 * Importação do extrato OFX da conta corrente (documento interno 2.4.3): dedupe por FITID com impressão de
 * conteúdo como segunda barreira, classificação pelo MEMO, encadeamento de saldo e conciliação do
 * "FATURA PAGA" com a fatura do cartão.
 */
import { systemTreatment } from '@ped/core';
import { schema } from '@ped/db';
import { classifyMemo, type OfxStatement } from '@ped/importers';
import { and, asc, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { accountCandidates, isCaptured, mergeIntoAccount } from '../captured';
import { HttpError } from '../errors';
import { findPaidStatement, ImportRun, linkCardPayment, NOW, sha256, ulid } from './common';

const { accounts, accountBalances, cards, importBatches, transactions } = schema;

/** Motivo de revisão para o que o classificador marcou como incerto. Pix enviado só pede categoria. */
function reviewReason(kind: string, flagged: boolean) {
  if (kind === 'pix_in') return 'incoming_pix' as const;
  if (kind === 'transfer_in' || kind === 'transfer_out') return 'possible_own_transfer' as const;
  if (kind === 'pix_out') return null;
  return flagged ? ('low_confidence' as const) : null;
}

export interface OfxTarget {
  accountId: string | null;
}

export function importOfx(run: ImportRun, f: OfxStatement, chosenAccountId?: string): OfxTarget {
  const { tx } = run;
  if (f.currency !== 'BRL') throw new HttpError(422, `moeda ${f.currency} ainda não é suportada`);
  const acctHash = sha256(`${f.bankId ?? ''}|${f.branchId ?? ''}|${f.accountId}`);

  let account = tx.select().from(accounts).where(eq(accounts.ofxAcctIdHash, acctHash)).get();
  if (!account && chosenAccountId) {
    const chosen = tx.select().from(accounts).where(eq(accounts.id, chosenAccountId)).get();
    if (!chosen || chosen.deletedAt) throw new HttpError(404, 'conta não encontrada');
    // Conta já ligada a outro extrato (ex.: arquivo de teste, conta encerrada e reaberta): a escolha explícita
    // do usuário transfere o vínculo. A troca fica na auditoria do lote (ator import:<lote>).
    tx.update(accounts)
      .set({
        ofxAcctIdHash: acctHash,
        ofxBankId: f.bankId,
        version: sql`${accounts.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(accounts.id, chosen.id))
      .run();
    account = { ...chosen, ofxAcctIdHash: acctHash };
  }
  const candidates = tx
    .select({ id: accounts.id, name: accounts.name, hash: accounts.ofxAcctIdHash })
    .from(accounts)
    .where(and(isNull(accounts.deletedAt), eq(accounts.active, true)))
    .all()
    .map(({ id, name, hash }) => ({ id, name, linked: !!hash }));
  run.account = {
    id: account?.id ?? null,
    name: account?.name ?? null,
    needsChoice: !account,
    candidates: account ? [] : candidates,
    startDate: f.startDate,
    endDate: f.endDate,
  };

  // Sem conta: só a classificação, para o usuário conferir antes de escolher (nada é gravado).
  if (!account) {
    f.transactions.forEach((t, i) => {
      const dir = t.amountCents < 0 ? 'debit' : 'credit';
      const cls = classifyMemo(t.memo, dir);
      run.counts.lines++;
      run.lines.push({
        row: i + 1,
        date: t.postedDate,
        description: t.memo,
        amountCents: -t.amountCents, // contrato da prévia: positivo = saída
        kind: cls.kind,
        treatment: systemTreatment(cls.kind) ?? cls.treatment,
        installment: null,
        person: null,
        plasticLast4: null,
        status: 'new',
        link: null,
        review: reviewReason(cls.kind, cls.review),
      });
    });
    return { accountId: null };
  }

  const cardList = tx.select({ id: cards.id, name: cards.name }).from(cards).all();
  const seenHere = new Set<string>();
  const mergedHere = new Set<string>();

  f.transactions.forEach((t, i) => {
    run.counts.lines++;
    const dir = t.amountCents < 0 ? 'debit' : 'credit';
    const cls = classifyMemo(t.memo, dir);
    const kind = cls.kind;
    const treatment = systemTreatment(kind) ?? cls.treatment;
    const fp = `ofx:${sha256(`${acctHash}|${t.fitId}`)}`;
    const content = sha256(`${t.postedDate}|${t.amountCents}|${t.memo}`);
    const parsed = { ...t, accountHash: acctHash, contentHash: content };
    const base = {
      row: i + 1,
      date: t.postedDate,
      description: t.memo,
      amountCents: -t.amountCents, // contrato da prévia: positivo = saída
      kind,
      treatment,
      installment: null,
      person: null,
      plasticLast4: null,
      link: null as string | null,
      review: null as string | null,
    };
    if (seenHere.has(fp)) {
      run.counts.known++;
      run.lines.push({ ...base, status: 'known' });
      return;
    }
    seenHere.add(fp);

    const existing = tx
      .select({ id: schema.rawRecords.id, parsedJson: schema.rawRecords.parsedJson })
      .from(schema.rawRecords)
      .where(eq(schema.rawRecords.fingerprint, fp))
      .get();
    // Mesmo FITID com outro conteúdo, mas a versão anterior não tem lançamento vivo (importação desfeita): a
    // linha entra como nova, presa à versão deste conteúdo — senão ficaria só no "conteúdo mudou", sem lançamento.
    let revived: { id: string; existed: boolean } | null = null;
    if (existing) {
      const before = JSON.parse(existing.parsedJson ?? '{}') as { contentHash?: string };
      if (before.contentHash !== content && !run.activeTransactionOf(existing.id)) {
        const again = tx
          .select({ id: schema.rawRecords.id })
          .from(schema.rawRecords)
          .where(eq(schema.rawRecords.fingerprint, `${fp}:${content}`))
          .get();
        if (again && run.activeTransactionOf(again.id)) {
          run.counts.known++;
          run.lines.push({ ...base, status: 'known' });
          return;
        }
        revived = again ? { id: again.id, existed: true } : run.rawRecord(`${fp}:${content}`, 'ofx', parsed);
      } else if (before.contentHash !== content) {
        // FITID conhecido com conteúdo diferente: vai para revisão em vez de sobrescrever.
        const changed = run.rawRecord(`${fp}:${content}`, 'ofx', parsed);
        run.counts.changed++;
        if (!changed.existed) {
          run.review('content_changed', {
            rawRecordId: changed.id,
            accountId: account.id,
            detail: { row: i + 1, previousRawRecordId: existing.id },
          });
        }
        run.lines.push({ ...base, status: 'changed', review: 'content_changed' });
        return;
      }
      if (run.activeTransactionOf(existing.id)) {
        run.counts.known++;
        run.lines.push({ ...base, status: 'known' });
        return;
      }
    }

    const raw = revived ?? (existing ? { id: existing.id, existed: true } : run.rawRecord(fp, 'ofx', parsed));
    const reason = reviewReason(kind, cls.review);
    const id = ulid();
    let cardId: string | null = null;
    let statementId: string | null = null;
    let link: string | null = null;

    if (kind === 'card_payment' && dir === 'debit') {
      ({ cardId, statementId } = findPaidStatement(tx, {
        hint: cls.cardHint ?? '',
        amountCents: -t.amountCents,
        date: t.postedDate,
        cards: cardList,
      }));
      if (cardId) link = `fatura de ${cardList.find((c) => c.id === cardId)?.name ?? 'cartão'}`;
    }

    // 4.1: débito já lançado à mão na conta, ou compra capturada num cartão do titular usado no débito.
    // Pix capturado no celular (enviado ou recebido) é confirmado aqui, sem virar outro lançamento.
    let dupReview: 'possible_duplicate' | null = null;
    let dupOf: string[] = [];
    if (kind !== 'card_payment') {
      const cands = accountCandidates(tx, {
        accountId: account.id,
        ownerPersonId: account.ownerPersonId,
        amountCents: Math.abs(t.amountCents),
        date: t.postedDate,
        direction: dir,
      }).filter((c) => !mergedHere.has(c));
      // Candidatos indistinguíveis (mesmo valor, dia e contraparte; ex.: dois Pix iguais) formam um grupo:
      // a linha do extrato funde com o primeiro e a seguinte, igual, com o próximo.
      if (cands.length > 1) {
        const rows = tx
          .select({
            id: transactions.id,
            counterparty: transactions.counterparty,
            purchaseDate: transactions.purchaseDate,
            cardId: transactions.cardId,
          })
          .from(transactions)
          .where(inArray(transactions.id, cands))
          .orderBy(asc(transactions.id))
          .all();
        const k = (r: (typeof rows)[number]) => `${r.counterparty ?? ''}|${r.purchaseDate}|${r.cardId ?? ''}`;
        if (rows.length === cands.length && rows.every((r) => isCaptured(tx, r.id) && k(r) === k(rows[0]!)))
          cands.splice(0, cands.length, rows[0]!.id);
      }
      if (cands.length === 1) {
        const target = cands[0]!;
        const captured = isCaptured(tx, target);
        const before = mergeIntoAccount(tx, target, {
          rawRecordId: raw.id,
          accountId: account.id,
          date: t.postedDate,
          description: t.memo,
          counterparty: cls.counterparty ?? null,
          merchantId:
            (kind === 'debit' || kind === 'bill_payment') && cls.counterparty
              ? run.merchant(cls.counterparty)
              : null,
        });
        mergedHere.add(target);
        run.capturedMerged.push({ transactionId: target, rawRecordId: raw.id, before });
        run.counts.known++;
        run.lines.push({
          ...base,
          status: 'known',
          link: captured
            ? kind.startsWith('pix')
              ? 'Pix capturado no celular'
              : 'compra capturada no celular'
            : 'lançamento manual',
        });
        return;
      }
      if (cands.length > 1) {
        dupReview = 'possible_duplicate';
        dupOf = cands;
      }
    }

    tx.insert(transactions)
      .values({
        id,
        kind,
        direction: dir,
        amountCents: Math.abs(t.amountCents),
        purchaseDate: t.postedDate,
        postingDate: t.postedDate,
        accountId: account.id,
        cardId,
        statementId,
        personId: account.ownerPersonId,
        competenceDate: t.postedDate,
        descriptionRaw: t.memo,
        counterparty: cls.counterparty ?? null,
        merchantId:
          (kind === 'debit' || kind === 'bill_payment') && cls.counterparty
            ? run.merchant(cls.counterparty)
            : null,
        importBatchId: run.batchId,
        treatment,
        reviewStatus: reason || dupReview ? 'pending' : 'reviewed',
      })
      .run();
    run.source(id, raw.id);
    if (reason) {
      run.review(reason, { transactionId: id, rawRecordId: raw.id, accountId: account.id });
    }
    if (dupReview) {
      run.review(dupReview, {
        transactionId: id,
        rawRecordId: raw.id,
        accountId: account.id,
        detail: { row: i + 1, existing: dupOf },
      });
    }
    if (kind === 'card_payment' && dir === 'debit') {
      const other = linkCardPayment(tx, {
        id,
        amountCents: -t.amountCents,
        date: t.postedDate,
        cardId,
        leg: 'out',
      });
      if (other) link = `${link ?? 'pagamento'} · conciliado com a fatura`;
    }
    run.counts.new++;
    run.lines.push({ ...base, status: 'new', link, review: reason ?? dupReview });
  });

  // Encadeamento de saldo: um saldo conhecido (anterior, ou posterior quando o arquivo é mais antigo) mais
  // ou menos os lançamentos entre as duas datas tem de dar o saldo final do arquivo.
  if (f.ledgerBalanceCents !== null && f.ledgerBalanceDate) {
    const asOf = f.ledgerBalanceDate;
    const known = (after: boolean, skip = 0) =>
      tx
        .select({
          date: accountBalances.asOfDate,
          cents: accountBalances.balanceCents,
          batch: accountBalances.sourceImportBatchId,
        })
        .from(accountBalances)
        .leftJoin(importBatches, eq(importBatches.id, accountBalances.sourceImportBatchId))
        .where(
          and(
            eq(accountBalances.accountId, account.id),
            after ? sql`${accountBalances.asOfDate} >= ${asOf}` : sql`${accountBalances.asOfDate} < ${asOf}`,
            // Só saldos de extrato: um acerto manual (ex.: zerar para acertar contas) não é saldo do banco.
            eq(importBatches.status, 'committed'),
          ),
        )
        .orderBy(
          after ? asc(accountBalances.asOfDate) : desc(accountBalances.asOfDate),
          desc(accountBalances.id),
        )
        .limit(1)
        .offset(skip)
        .get();
    /** Σ com sinal dos lançamentos ativos da conta em (from, to]. */
    const net = (from: string, to: string) =>
      Number(
        tx
          .select({
            s: sql<number>`coalesce(sum(case when ${transactions.direction} = 'credit' then ${transactions.amountCents} else -${transactions.amountCents} end), 0)`,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.accountId, account.id),
              isNull(transactions.deletedAt),
              gt(transactions.postingDate, from),
              lte(transactions.postingDate, to),
            ),
          )
          .get()?.s ?? 0,
      );
    /**
     * O saldo de um extrato é o do momento em que foi baixado: lançamentos do mesmo dia feitos depois (Pix da
     * tarde, num extrato da madrugada) não estão nele. Soma os lançamentos ativos da conta nesse dia que não
     * vieram desse extrato (nem por linha dele, nem fundidos a uma linha dele).
     */
    const laterSameDay = (date: string, batchId: string | null) =>
      batchId === null
        ? 0
        : Number(
            tx
              .select({
                s: sql<number>`coalesce(sum(case when ${transactions.direction} = 'credit' then ${transactions.amountCents} else -${transactions.amountCents} end), 0)`,
              })
              .from(transactions)
              .where(
                and(
                  eq(transactions.accountId, account.id),
                  isNull(transactions.deletedAt),
                  eq(transactions.postingDate, date),
                  sql`coalesce(${transactions.importBatchId}, '') <> ${batchId}`,
                  sql`not exists (select 1 from transaction_sources ts join raw_records rr on rr.id = ts.raw_record_id where ts.transaction_id = ${transactions.id} and rr.import_batch_id = ${batchId})`,
                ),
              )
              .get()?.s ?? 0,
          );
    const opening =
      account.openingBalanceCents !== null && account.openingBalanceDate && account.openingBalanceDate < asOf
        ? { date: account.openingBalanceDate, cents: account.openingBalanceCents }
        : undefined;
    const expectedFrom = (p: { date: string; cents: number; batch?: string | null }) =>
      p.cents + net(p.date, asOf) + laterSameDay(p.date, p.batch ?? null);
    let prev = known(false) ?? opening;
    // Um saldo anterior gravado errado não deve travar o extrato: se o mais recente não fecha, tenta os
    // anteriores mais antigos e usa o primeiro que bate exato.
    if (prev && expectedFrom(prev) !== f.ledgerBalanceCents) {
      for (let skip = 1; skip <= 4; skip++) {
        const older = known(false, skip);
        if (!older) break;
        if (expectedFrom(older) === f.ledgerBalanceCents) {
          prev = older;
          break;
        }
      }
    }
    const next = prev ? undefined : known(true);
    const base = prev ?? next ?? null;
    let expected: number | null = null;
    if (prev) {
      expected = expectedFrom(prev);
    } else if (next) expected = next.cents - net(asOf, next.date);
    const status = expected === null ? 'unchecked' : expected === f.ledgerBalanceCents ? 'ok' : 'mismatch';
    run.balance = {
      status,
      previousCents: base?.cents ?? null,
      previousDate: base?.date ?? null,
      expectedCents: expected,
      ledgerCents: f.ledgerBalanceCents,
      ledgerDate: asOf,
    };
    tx.insert(accountBalances)
      .values({
        id: ulid(),
        accountId: account.id,
        asOfDate: asOf,
        balanceCents: f.ledgerBalanceCents,
        sourceImportBatchId: run.batchId,
      })
      .run();
    if (status === 'mismatch') {
      run.review('balance_mismatch', {
        accountId: account.id,
        detail: { asOf, expectedCents: expected, ledgerCents: f.ledgerBalanceCents },
      });
    }
  }
  return { accountId: account.id };
}
