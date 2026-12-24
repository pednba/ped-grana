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
import { sameMerchant } from '@ped/importers';
import type { CaptureLinks } from '@ped/shared';
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { applyHistory } from './categorize';
import { bankAmountSql, syncSplitParts } from './splits';
import { merchantIdFor, NOW } from './imports/common';
import { reconcile } from './rules';

const {
  accounts,
  captures,
  cards,
  cardPlastics,
  institutions,
  people,
  reviewQueue,
  settings,
  transactions,
  transactionSources,
} = schema;

/** Texto do lançamento quando a notificação não trouxe o estabelecimento. */
export const CAPTURED_DESCRIPTION = 'Compra capturada';
export const PIX_OUT_DESCRIPTION = 'Pix enviado';
export const PIX_IN_DESCRIPTION = 'Pix recebido';
/** Status de captura que viram lançamento. */
export const BOOKABLE = ['purchase', 'pix_out', 'pix_in'] as const;
/** Dois avisos do mesmo valor, de apps diferentes, nesta janela, são o mesmo gasto (carteira e SMS). */
export const CAPTURE_TWIN_MINUTES = 30;

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
/** O nome do banco cadastrado bate com o banco do aviso? */
const isInstitution = (name: string, inst: string) =>
  inst === 'nubank' ? /\bnu(bank| pagamentos)\b/.test(fold(name)) : fold(name).includes(inst);

// ---- Escolhas do usuário: conta do Pix por app e cartão por nome da carteira ----

export const CAPTURE_LINKS_KEY = 'capture_links';

export function readCaptureLinks(tx: Db): CaptureLinks {
  const row = tx.select().from(settings).where(eq(settings.key, CAPTURE_LINKS_KEY)).get();
  const v = row ? (JSON.parse(row.valueJson) as Partial<CaptureLinks>) : {};
  return { pixAccounts: v.pixAccounts ?? {}, cardLabels: v.cardLabels ?? {}, cardApps: v.cardApps ?? {} };
}

export function writeCaptureLinks(tx: Db, links: CaptureLinks): void {
  const valueJson = JSON.stringify(links);
  tx.insert(settings)
    .values({ key: CAPTURE_LINKS_KEY, valueJson })
    .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt: NOW } })
    .run();
}

/** Conta do Pix: a escolhida para o app; senão, a única conta corrente (ou poupança) do banco do aviso. */
export function pixAccountOf(
  tx: Db,
  c: { packageName: string; institution: string | null },
  links = readCaptureLinks(tx),
): { id: string; ownerPersonId: string | null } | null {
  const live = tx
    .select({
      id: accounts.id,
      ownerPersonId: accounts.ownerPersonId,
      kind: accounts.kind,
      inst: institutions.name,
    })
    .from(accounts)
    .innerJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(and(eq(accounts.active, true), isNull(accounts.deletedAt)))
    .all();
  const chosen = links.pixAccounts[c.packageName];
  if (chosen) {
    const a = live.find((x) => x.id === chosen);
    if (a) return { id: a.id, ownerPersonId: a.ownerPersonId };
  }
  // Sem banco no aviso (carteira do celular): só quando há uma conta corrente ou poupança ao todo.
  const of = live.filter(
    (a) =>
      (a.kind === 'checking' || a.kind === 'savings') &&
      (!c.institution || isInstitution(a.inst, c.institution)),
  );
  const checking = of.filter((a) => a.kind === 'checking');
  const pick = checking.length === 1 ? checking[0] : of.length === 1 ? of[0] : undefined;
  return pick ? { id: pick.id, ownerPersonId: pick.ownerPersonId } : null;
}

/**
 * Cartão pelo nome da carteira ("Itau Personnalite Visa Infinite"): o escolhido para o nome; senão o único
 * cartão ativo do banco do aviso, ou o único cujo nome e bandeira mais se parecem com o da carteira.
 */
export function cardByLabel(
  tx: Db,
  label: string,
  institution: string | null,
  links = readCaptureLinks(tx),
): string | null {
  const live = tx
    .select({ id: cards.id, name: cards.name, brand: cards.brand, inst: institutions.name })
    .from(cards)
    .innerJoin(institutions, eq(institutions.id, cards.institutionId))
    .where(and(isNull(cards.deletedAt), ne(cards.status, 'cancelled')))
    .all();
  const chosen = links.cardLabels[label];
  if (chosen && live.some((c) => c.id === chosen)) return chosen;
  const pool = institution ? live.filter((c) => isInstitution(c.inst, institution)) : live;
  if (pool.length === 1) return pool[0]!.id;
  const words = new Set(
    fold(label)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2),
  );
  const scored = pool
    .map((c) => ({
      id: c.id,
      n: fold(`${c.name} ${c.brand ?? ''}`)
        .split(/[^a-z0-9]+/)
        .filter((w) => words.has(w)).length,
    }))
    .sort((a, b) => b.n - a.n);
  return scored[0] && scored[0].n > 0 && scored[0].n > (scored[1]?.n ?? 0) ? scored[0].id : null;
}
/** Cartão das compras de um app sem final nem nome do cartão: só o escolhido para o app (não adivinha). */
export function cardByApp(tx: Db, packageName: string, links = readCaptureLinks(tx)): string | null {
  const chosen = links.cardApps[packageName];
  if (!chosen) return null;
  return (
    tx
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.id, chosen), isNull(cards.deletedAt), ne(cards.status, 'cancelled')))
      .get()?.id ?? null
  );
}

/** Dias de diferença aceitos entre a notificação e a data da compra na fatura. */
export const CAPTURE_MATCH_DAYS = 3;
/** Dias aceitos entre o aviso e o mês da parcela; meio mês, para nunca alcançar duas parcelas seguidas. */
export const INSTALLMENT_MATCH_DAYS = 15;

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
 * O mesmo gasto avisado por dois apps (Samsung Wallet e SMS do banco) ou por dois aparelhos (o app do banco
 * nos dois celulares): lançamento já criado por outra captura do mesmo tipo e valor, de outro app ou de
 * outro aparelho, até [CAPTURE_TWIN_MINUTES] de diferença, e que ainda não tem captura desta mesma origem
 * (app e aparelho). Só quando há um único candidato.
 */
function twinOf(tx: Db, c: Capture, direction: 'debit' | 'credit'): string | null {
  const at = new Date(c.postedAt).getTime();
  const w = CAPTURE_TWIN_MINUTES * 60_000;
  const rows = tx
    .select({ tid: captures.transactionId, pkg: captures.packageName, dev: captures.deviceId })
    .from(captures)
    .innerJoin(transactions, eq(transactions.id, captures.transactionId))
    .where(
      and(
        ne(captures.id, c.id),
        eq(captures.status, c.status),
        eq(captures.amountCents, c.amountCents!),
        gte(captures.postedAt, new Date(at - w).toISOString()),
        lte(captures.postedAt, new Date(at + w).toISOString()),
        eq(transactions.direction, direction),
        isNull(transactions.deletedAt),
      ),
    )
    .all();
  const byTx = new Map<string, Set<string>>();
  const origin = (pkg: string, dev: string) => `${pkg}|${dev}`;
  for (const r of rows) byTx.set(r.tid!, (byTx.get(r.tid!) ?? new Set()).add(origin(r.pkg, r.dev)));
  // Todos os avisos de um lançamento contam: se algum já é deste app, é outro gasto igual.
  for (const r of tx
    .select({ tid: captures.transactionId, pkg: captures.packageName, dev: captures.deviceId })
    .from(captures)
    .where(inArray(captures.transactionId, [...byTx.keys(), '']))
    .all())
    byTx.get(r.tid!)?.add(origin(r.pkg, r.dev));
  const mine = origin(c.packageName, c.deviceId);
  const ids = [...byTx].filter(([, origins]) => !origins.has(mine)).map(([id]) => id);
  return ids.length === 1 ? ids[0]! : null;
}

/**
 * Compra de cartão que já veio da fatura e ainda não tem aviso ligado: mesmo cartão, valor e data (até
 * [CAPTURE_MATCH_DAYS] dias). É o caminho inverso de [capturedCandidates]: o aviso chegou depois da fatura
 * (fila do celular, cofre trancado). Com mais de uma igual, fica a de data mais próxima (são
 * intercambiáveis); a que já tem aviso não conta, para duas compras iguais não virarem uma.
 */
function billedCandidate(
  tx: Db,
  line: { cardId: string; amountCents: number; purchaseDate: string },
): string | null {
  const rows = tx
    .select({ id: transactions.id, date: transactions.purchaseDate })
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, line.cardId),
        eq(transactions.direction, 'debit'),
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
        isNotNull(transactions.statementId),
        isNull(transactions.deletedAt),
        sql`NOT ${capturedSql}`,
        gte(transactions.purchaseDate, addDays(line.purchaseDate, -CAPTURE_MATCH_DAYS)),
        lte(transactions.purchaseDate, addDays(line.purchaseDate, CAPTURE_MATCH_DAYS)),
      ),
    )
    .all();
  const gap = (d: string | null) =>
    Math.abs(Date.parse(d ?? line.purchaseDate) - Date.parse(line.purchaseDate));
  rows.sort((x, y) => gap(x.date) - gap(y.date) || x.id.localeCompare(y.id));
  return rows[0]?.id ?? null;
}

/**
 * Parcela que já veio da fatura e que o banco avisou de novo (#32; visto na troca do cartão): mesmo cartão,
 * valor e estabelecimento, no mês da parcela. A data da compra não serve, porque é a da compra original.
 */
function billedInstallment(
  tx: Db,
  line: { cardId: string; amountCents: number; date: string; merchant: string },
): string | null {
  const rows = tx
    .select({ id: transactions.id, date: transactions.competenceDate, desc: transactions.descriptionRaw })
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, line.cardId),
        eq(transactions.kind, 'installment'),
        eq(transactions.direction, 'debit'),
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
        isNotNull(transactions.statementId),
        isNull(transactions.deletedAt),
        sql`NOT ${capturedSql}`,
        gte(transactions.competenceDate, addDays(line.date, -INSTALLMENT_MATCH_DAYS)),
        lte(transactions.competenceDate, addDays(line.date, INSTALLMENT_MATCH_DAYS)),
      ),
    )
    .all()
    .filter((t) => sameMerchant(t.desc, line.merchant));
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(line.date));
  rows.sort((x, y) => gap(x.date) - gap(y.date) || x.id.localeCompare(y.id));
  return rows[0]?.id ?? null;
}

/** O aviso confirma a compra que a fatura já trouxe: vira origem que corrobora, sem mexer no lançamento. */
function joinBilled(tx: Db, c: Capture, id: string): null {
  tx.insert(transactionSources)
    .values({
      transactionId: id,
      rawRecordId: c.rawRecordId,
      role: 'corroborating',
      matchedBy: 'capture',
      score: 0.7,
    })
    .run();
  linkCapture(tx, c.id, id);
  return null;
}

/** Junta a captura ao lançamento gêmeo; o nome de quem recebeu entra se o lançamento não tinha. */
function joinTwin(tx: Db, c: Capture, id: string): string {
  const t = tx
    .select({ desc: transactions.descriptionRaw, party: transactions.counterparty, kind: transactions.kind })
    .from(transactions)
    .where(eq(transactions.id, id))
    .get()!;
  const generic = [CAPTURED_DESCRIPTION, PIX_OUT_DESCRIPTION, PIX_IN_DESCRIPTION].includes(t.desc);
  if (c.merchant && generic) {
    tx.update(transactions)
      .set({
        descriptionRaw: c.merchant,
        ...(t.kind.startsWith('pix') ? { counterparty: c.merchant } : {}),
        version: sql`${transactions.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(transactions.id, id))
      .run();
  }
  tx.insert(transactionSources)
    .values({
      transactionId: id,
      rawRecordId: c.rawRecordId,
      role: 'corroborating',
      matchedBy: 'capture',
      score: 0.7,
    })
    .run();
  linkCapture(tx, c.id, id);
  return id;
}

function linkCapture(tx: Db, captureId: string, transactionId: string): void {
  tx.update(captures)
    .set({ transactionId, version: sql`${captures.version} + 1`, updatedAt: NOW })
    .where(eq(captures.id, captureId))
    .run();
}

function treatmentOf(tx: Db, personId: string | null): 'personal' | 'dependent' | 'third_party' {
  const role = personId
    ? tx.select({ role: people.role }).from(people).where(eq(people.id, personId)).get()?.role
    : undefined;
  return role === 'dependent' ? 'dependent' : role === 'third_party' ? 'third_party' : 'personal';
}

/**
 * Cria o lançamento de uma captura reconhecida (compra no cartão ou Pix na conta), se ainda não tem e o
 * destino é inequívoco; ou a junta ao lançamento de outro aviso do mesmo gasto. Devolve o ID do lançamento
 * novo (null quando não criou).
 */
export function materializeCapture(tx: Db, c: Capture, links = readCaptureLinks(tx)): string | null {
  if (c.transactionId || !c.amountCents || c.amountCents <= 0) return null;
  if (!(BOOKABLE as readonly string[]).includes(c.status)) return null;
  const pix = c.status !== 'purchase';
  const direction = c.status === 'pix_in' ? 'credit' : 'debit';

  // O outro aviso do mesmo gasto já virou lançamento: junta, mesmo sem saber a conta ou o cartão deste.
  const twin = twinOf(tx, c, direction);
  if (twin) {
    joinTwin(tx, c, twin);
    return null;
  }

  let target: {
    cardId: string | null;
    plasticId: string | null;
    accountId: string | null;
    personId: string | null;
  };
  if (pix) {
    const acc = pixAccountOf(tx, c, links);
    if (!acc) return null;
    target = { cardId: null, plasticId: null, accountId: acc.id, personId: acc.ownerPersonId };
  } else {
    const byLast4 = c.cardLast4 ? cardOf(tx, c.cardLast4) : null;
    const named = !byLast4 && c.cardLabel ? cardByLabel(tx, c.cardLabel, c.institution, links) : null;
    // Nome ambíguo ou desconhecido ("Itau"): cai no cartão padrão do app, como antes de ler o nome.
    const byLabel = !byLast4 ? (named ?? cardByApp(tx, c.packageName, links)) : null;
    let holder = byLabel
      ? (tx.select({ holder: cards.holderPersonId }).from(cards).where(eq(cards.id, byLabel)).get()?.holder ??
        null)
      : null;
    if (named) {
      // Aviso só com o nome do cartão: se ele tem um único plástico adicional ativo com pessoa, a compra é dela
      // (a fatura confirma o plástico depois). Sem adicional cadastrado, segue com o titular.
      const extra = tx
        .select({ personId: cardPlastics.personId })
        .from(cardPlastics)
        .where(
          and(
            eq(cardPlastics.cardId, named),
            eq(cardPlastics.kind, 'additional'),
            eq(cardPlastics.active, true),
          ),
        )
        .all();
      if (extra.length === 1 && extra[0]!.personId) holder = extra[0]!.personId;
    }
    const card = byLast4 ?? (byLabel ? { cardId: byLabel, plasticId: null, personId: holder } : null);
    if (!card) return null;
    target = { ...card, accountId: null };
  }

  const date = today('America/Sao_Paulo', new Date(c.postedAt));
  // A fatura já trouxe esta compra (o robô leu antes de o aviso chegar): o aviso a confirma, não cria outra.
  if (!pix && target.cardId) {
    const { cardId } = target;
    const billed =
      billedCandidate(tx, { cardId, amountCents: c.amountCents, purchaseDate: date }) ??
      (c.merchant
        ? billedInstallment(tx, { cardId, amountCents: c.amountCents, date, merchant: c.merchant })
        : null);
    if (billed) return joinBilled(tx, c, billed);
  }
  const id = ulid();
  const description =
    c.merchant ??
    (c.status === 'pix_in' ? PIX_IN_DESCRIPTION : pix ? PIX_OUT_DESCRIPTION : CAPTURED_DESCRIPTION);
  tx.insert(transactions)
    .values({
      id,
      kind: c.status,
      direction,
      amountCents: c.amountCents,
      purchaseDate: date,
      competenceDate: date,
      cardId: target.cardId,
      plasticId: target.plasticId,
      accountId: target.accountId,
      personId: target.personId,
      descriptionRaw: description,
      counterparty: pix ? c.merchant : null,
      merchantId: c.merchant && c.status !== 'pix_in' ? merchantIdFor(tx, c.merchant) : null,
      // Pix recebido é receita até o usuário dizer o contrário (reembolso, transferência sua): vai à Revisão.
      treatment: c.status === 'pix_in' ? 'income' : treatmentOf(tx, target.personId),
      ...(c.status === 'pix_in' ? { reviewStatus: 'pending' as const } : {}),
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
  if (c.status === 'pix_in') {
    tx.insert(reviewQueue)
      .values({
        id: ulid(),
        reason: 'incoming_pix',
        transactionId: id,
        rawRecordId: c.rawRecordId,
        accountId: target.accountId,
      })
      .run();
  }
  linkCapture(tx, c.id, id);
  return id;
}

/** Capturas reconhecidas ainda sem lançamento (conta ou cartão escolhidos depois, parser melhorado). */
export function materializePendingCaptures(tx: Db): string[] {
  const links = readCaptureLinks(tx);
  const rows = tx
    .select()
    .from(captures)
    .where(and(inArray(captures.status, [...BOOKABLE]), isNull(captures.transactionId)))
    .orderBy(captures.postedAt)
    .all();
  return rows.map((c) => materializeCapture(tx, c, links)).filter((id): id is string => !!id);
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
> &
  // Ausentes nos lotes anteriores à fusão de parcelas (#32).
  Partial<
    Pick<typeof transactions.$inferSelect, 'installmentGroupId' | 'installmentNumber' | 'installmentTotal'>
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
      installmentGroupId: transactions.installmentGroupId,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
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
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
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
 * Aviso do celular, ainda sem fatura, que pode ser esta parcela (#32): mesmo cartão, valor e estabelecimento,
 * no mês da parcela. Só capturados: um lançamento manual com data longe da compra fica como está.
 */
export function capturedInstallmentCandidates(
  tx: Db,
  line: { cardId: string; amountCents: number; competenceDate: string; description: string },
): string[] {
  return tx
    .select({ id: transactions.id, desc: transactions.descriptionRaw })
    .from(transactions)
    .where(
      and(
        eq(transactions.cardId, line.cardId),
        eq(transactions.kind, 'purchase'),
        eq(transactions.direction, 'debit'),
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
        isNull(transactions.statementId),
        isNull(transactions.importBatchId),
        isNull(transactions.deletedAt),
        capturedSql,
        gte(transactions.purchaseDate, addDays(line.competenceDate, -INSTALLMENT_MATCH_DAYS)),
        lte(transactions.purchaseDate, addDays(line.competenceDate, INSTALLMENT_MATCH_DAYS)),
      ),
    )
    .all()
    .filter((t) => sameMerchant(t.desc, line.description))
    .map((t) => t.id);
}

/**
 * Compras avisadas pelo app do banco sem o cartão no texto entram no cartão padrão do app (`cardApps`). Se a
 * fatura de OUTRO cartão traz a mesma compra (valor e data), ela é desse cartão: devolve o único candidato
 * assim, para a fatura corrigir o cartão. Mais de um (ou nenhum) devolve [].
 */
export function guessedCardCandidates(
  tx: Db,
  line: { cardId: string; amountCents: number; purchaseDate: string },
): string[] {
  const defaults = Object.values(readCaptureLinks(tx).cardApps);
  if (!defaults.length) return [];
  return tx
    .select({ id: transactions.id })
    .from(transactions)
    .innerJoin(captures, eq(captures.transactionId, transactions.id))
    .where(
      and(
        inArray(transactions.cardId, defaults),
        ne(transactions.cardId, line.cardId),
        isNull(captures.cardLast4),
        isNull(captures.cardLabel),
        eq(transactions.direction, 'debit'),
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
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
    /** Cartão da fatura, quando a compra tinha sido lançada no cartão padrão do app e era de outro. */
    cardId?: string;
    /** Parcela da fatura: o lançamento passa a ser ela, no mês dela. */
    installment?: { groupId: string; number: number; total: number; competenceDate: string };
  },
): MergeBefore {
  const before = snapshot(tx, capturedId);
  tx.update(transactions)
    .set({
      statementId: line.statementId,
      postingDate: line.postingDate,
      purchaseDate: line.purchaseDate,
      competenceDate: line.installment?.competenceDate ?? line.purchaseDate,
      ...(line.installment
        ? {
            kind: 'installment' as const,
            installmentGroupId: line.installment.groupId,
            installmentNumber: line.installment.number,
            installmentTotal: line.installment.total,
          }
        : {}),
      descriptionRaw: line.description,
      merchantId: line.merchantId,
      ...(line.plasticId ? { plasticId: line.plasticId } : {}),
      ...(line.cardId ? { cardId: line.cardId } : {}),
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
  syncSplitParts(tx, [capturedId]);
  return before;
}

/**
 * Lançamentos que podem ser este débito do extrato (4.1): manuais da própria conta (sem cartão) e compras
 * capturadas num cartão do titular da conta que ainda não apareceram em fatura (cartão usado na função
 * débito). Fora de importação, mesmo valor, data até 3 dias.
 */
export function accountCandidates(
  tx: Db,
  line: {
    accountId: string;
    ownerPersonId: string | null;
    amountCents: number;
    date: string;
    /** Entrada: só o Pix recebido capturado no celular (lançamento manual de entrada fica como está). */
    direction?: 'debit' | 'credit';
  },
): string[] {
  if (line.direction === 'credit')
    return tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.direction, 'credit'),
          eq(transactions.accountId, line.accountId),
          eq(bankAmountSql, line.amountCents),
          isNull(transactions.splitParentId),
          isNull(transactions.statementId),
          isNull(transactions.importBatchId),
          isNull(transactions.deletedAt),
          gte(transactions.purchaseDate, addDays(line.date, -CAPTURE_MATCH_DAYS)),
          lte(transactions.purchaseDate, addDays(line.date, CAPTURE_MATCH_DAYS)),
          capturedSql,
        ),
      )
      .all()
      .map((r) => r.id);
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
        eq(bankAmountSql, line.amountCents),
        isNull(transactions.splitParentId),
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
  promoteSource(tx, id, line.rawRecordId, isCaptured(tx, id) ? 'capture_match' : 'manual_match');
  syncSplitParts(tx, [id]);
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
