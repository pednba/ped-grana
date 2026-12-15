/**
 * Notificações do sino (documento interno 2.9). O conteúdo é calculado a cada consulta a partir das fontes
 * (fila de revisão, faturas, importações); a tabela `notifications` guarda só quando cada assunto foi
 * lido. Um assunto lido volta a "não lido" quando muda depois da leitura (item novo do mesmo motivo,
 * fatura reimportada, extrato que continua parado).
 */
import {
  addDays,
  addMonthsToDate,
  cents,
  diffDays,
  formatBRL,
  monthOf,
  today as todayOf,
  type LocalDate,
} from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  notificationsReadBody,
  REVIEW_REASON_LABELS,
  type NotificationItem,
  type NotificationKind,
  type NotificationList,
} from '@ped/shared';
import { and, count, eq, isNotNull, isNull, max, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { goalAlerts } from './goals';
import { ulid } from './imports/common';

const {
  accounts,
  accountBalances,
  cards,
  notifications: n,
  reviewQueue: q,
  statements,
  transactions: t,
} = schema;

/** Conta que recebe OFX sem lançamento novo há mais que isso pede extrato novo. */
export const STALE_ACCOUNT_DAYS = 30;
/** Folga depois do fechamento antes de cobrar a fatura (o banco leva um ou dois dias para liberar). */
export const STALE_CARD_DAYS = 3;
/** Motivos de revisão que viram notificação própria (com a fatura), e não o grupo da revisão. */
const OWN_KIND = new Set(['late_fees', 'statement_mismatch']);

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}`;
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Draft = Omit<NotificationItem, 'key' | 'read'> & { ref: [string, string] };

function drafts(db: Db, todayDate: LocalDate): Draft[] {
  const out: Draft[] = [];

  // Revisão: um item por motivo, com a contagem; "muda" quando entra item novo daquele motivo.
  const groups = db
    .select({ reason: q.reason, n: count(), at: max(q.createdAt) })
    .from(q)
    .where(eq(q.status, 'open'))
    .groupBy(q.reason)
    .all();
  for (const g of groups) {
    if (OWN_KIND.has(g.reason) || !g.n) continue;
    out.push({
      kind: 'review',
      ref: ['review_reason', g.reason],
      title: cap(REVIEW_REASON_LABELS[g.reason] ?? g.reason),
      detail: `${g.n} ${g.n === 1 ? 'item' : 'itens'} para revisar`,
      at: g.at ?? '',
      target: { screen: 'review', reason: g.reason },
    });
  }

  // Encargos por atraso: os itens abertos da revisão, com a fatura.
  const fees = db
    .select({
      id: q.id,
      at: q.createdAt,
      detail: q.detailJson,
      month: statements.referenceMonth,
      card: cards,
    })
    .from(q)
    .innerJoin(statements, eq(statements.id, q.statementId))
    .innerJoin(cards, eq(cards.id, statements.cardId))
    .where(and(eq(q.status, 'open'), eq(q.reason, 'late_fees')))
    .all();
  for (const f of fees) {
    const c = f.detail ? (JSON.parse(f.detail) as { cents?: number }).cents : undefined;
    out.push({
      kind: 'late_fee',
      ref: ['review_queue', f.id],
      title: `Encargos na fatura ${monthLabel(f.month)} · ${f.card.name}`,
      detail: c
        ? `${formatBRL(cents(c))} de juros, multa ou IOF por atraso`
        : 'Juros, multa ou IOF por atraso',
      at: f.at,
      target: { screen: 'bills', cardId: f.card.id },
    });
  }

  // Faturas cujo total somado não bate com o do banco.
  const mismatches = db
    .select({ s: statements, card: cards })
    .from(statements)
    .innerJoin(cards, eq(cards.id, statements.cardId))
    .where(eq(statements.integrity, 'mismatch'))
    .all();
  for (const { s, card } of mismatches) {
    const diff =
      s.bankTotalCents !== null && s.computedTotalCents !== null
        ? ` (diferença de ${formatBRL(cents(Math.abs(s.bankTotalCents - s.computedTotalCents)))})`
        : '';
    out.push({
      kind: 'total_mismatch',
      ref: ['statements', s.id],
      title: `Fatura ${monthLabel(s.referenceMonth)} · ${card.name} não confere`,
      detail: `A soma dos lançamentos difere do total do banco${diff}.`,
      at: s.updatedAt,
      target: { screen: 'bills', cardId: card.id },
    });
  }

  // Extrato de conta parado: contas que já receberam OFX e não têm lançamento importado recente.
  const ofxAccounts = db
    .select()
    .from(accounts)
    .where(and(isNull(accounts.deletedAt), eq(accounts.active, true), isNotNull(accounts.ofxAcctIdHash)))
    .all();
  for (const a of ofxAccounts) {
    const lastTx = db
      .select({ d: max(t.competenceDate) })
      .from(t)
      .where(and(eq(t.accountId, a.id), isNull(t.deletedAt), isNotNull(t.importBatchId)))
      .get()?.d;
    const lastBal = db
      .select({ d: max(accountBalances.asOfDate) })
      .from(accountBalances)
      .where(and(eq(accountBalances.accountId, a.id), isNotNull(accountBalances.sourceImportBatchId)))
      .get()?.d;
    const last = [lastTx, lastBal]
      .filter((d): d is string => !!d)
      .sort()
      .at(-1);
    if (!last) continue;
    const due = addDays(last as LocalDate, STALE_ACCOUNT_DAYS);
    if (due > todayDate) continue;
    out.push({
      kind: 'stale_import',
      ref: ['accounts', a.id],
      title: `Extrato de ${a.name} desatualizado`,
      detail: `O último lançamento importado é de ${ddmm(last)}, há ${diffDays(last as LocalDate, todayDate)} dias. Importe um OFX novo.`,
      at: due,
      target: { screen: 'accounts', accountId: a.id },
    });
  }

  // Fatura de cartão: a aberta já fechou, ou a seguinte à última fechada já deveria ter saído.
  const activeCards = db.select().from(cards).where(eq(cards.status, 'active')).all();
  for (const c of activeCards) {
    const last = db
      .select()
      .from(statements)
      .where(eq(statements.cardId, c.id))
      .orderBy(sql`${statements.referenceMonth} DESC`)
      .limit(1)
      .get();
    if (!last?.closingDate) continue;
    const closing =
      last.status === 'open' ? last.closingDate : addMonthsToDate(last.closingDate as LocalDate, 1);
    const due = addDays(closing as LocalDate, STALE_CARD_DAYS);
    if (due > todayDate) continue;
    const month =
      last.status === 'open' ? last.referenceMonth : monthOf(addMonthsToDate(last.dueDate as LocalDate, 1));
    out.push({
      kind: 'stale_import',
      ref: ['cards', c.id],
      title:
        last.status === 'open'
          ? `Fatura ${monthLabel(month)} · ${c.name} já fechou`
          : `Fatura ${monthLabel(month)} · ${c.name} ainda não importada`,
      detail:
        last.status === 'open'
          ? `Fechou em ${ddmm(closing)}; importe a versão fechada para conferir o total.`
          : `Deve ter fechado por volta de ${ddmm(closing)}. Exporte o Excel no app do Itaú e importe.`,
      at: due,
      target: { screen: 'bills', cardId: c.id },
    });
  }

  // Metas em tendência crítica ou estouradas no ciclo vigente; muda de assunto quando a situação muda.
  const goals = goalAlerts(db, todayDate);
  for (const g of goals.goals) {
    const pct = Math.round((g.actualCents / Math.max(g.targetCents, 1)) * 100);
    out.push({
      kind: 'goal',
      ref: ['goals', `${g.id}:${goals.cycle.month}:${g.state}`],
      title: g.state === 'over' ? `Meta ${g.name} estourou` : `Meta ${g.name} em tendência crítica`,
      detail: `${formatBRL(cents(g.actualCents))} de ${formatBRL(cents(g.targetCents))} (${pct}%), ${goals.cycle.days - goals.cycle.elapsed} dias para o fechamento.`,
      at: goals.cycle.from,
      target: { screen: 'goals' },
    });
  }
  // Sugestões do fechamento esperando decisão.
  const pending = db
    .select({
      n: count(),
      at: max(schema.goalSuggestions.createdAt),
      cycle: max(schema.goalSuggestions.cycle),
    })
    .from(schema.goalSuggestions)
    .where(eq(schema.goalSuggestions.status, 'pending'))
    .get();
  if (pending?.n)
    out.push({
      kind: 'goal',
      ref: ['goal_suggestions', pending.cycle ?? ''],
      title: `Sugestões de metas do fechamento de ${monthLabel(pending.cycle ?? '')}`,
      detail: `${pending.n} ${pending.n === 1 ? 'sugestão' : 'sugestões'} para aceitar ou recusar`,
      at: pending.at ?? '',
      target: { screen: 'goals' },
    });
  return out;
}

const keyOf = (kind: NotificationKind | 'ai_suggestion', [table, id]: [string, string]) =>
  `${kind}:${table}:${id}`;

export function listNotifications(db: Db, todayDate: LocalDate = todayOf()): NotificationList {
  const reads = new Map(
    db
      .select()
      .from(n)
      .all()
      .map((r) => [keyOf(r.kind, [r.refTable ?? '', r.refId ?? '']), r.readAt]),
  );
  const items: NotificationItem[] = drafts(db, todayDate).map(({ ref, ...d }) => {
    const key = keyOf(d.kind, ref);
    const readAt = reads.get(key);
    return { ...d, key, read: !!readAt && readAt >= d.at };
  });
  items.sort((a, b) => Number(a.read) - Number(b.read) || b.at.localeCompare(a.at));
  return { items, unread: items.filter((i) => !i.read).length };
}

/** Marca como lidas as notificações atuais (todas, ou só as `keys` informadas). */
export function markNotificationsRead(db: Db, raw: unknown, todayDate: LocalDate = todayOf()): number {
  const v = notificationsReadBody.parse(raw ?? {});
  const wanted = v.keys ? new Set(v.keys) : null;
  const targets = drafts(db, todayDate)
    .map((d) => ({ kind: d.kind, ref: d.ref, key: keyOf(d.kind, d.ref) }))
    .filter((d) => !wanted || wanted.has(d.key));
  const now = new Date().toISOString();
  withActor(db, 'user', (tx) => {
    for (const d of targets) {
      const [table, id] = d.ref;
      const row = tx
        .select({ id: n.id })
        .from(n)
        .where(and(eq(n.kind, d.kind), eq(n.refTable, table), eq(n.refId, id)))
        .get();
      if (row) tx.update(n).set({ readAt: now }).where(eq(n.id, row.id)).run();
      else tx.insert(n).values({ id: ulid(), kind: d.kind, refTable: table, refId: id, readAt: now }).run();
    }
  });
  return targets.length;
}

export function registerNotifications(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  const opts = { preHandler: auth };
  app.get('/api/notifications', opts, async () => listNotifications(getDb()));
  app.post('/api/notifications/read', opts, async (req) => ({
    marked: markNotificationsRead(getDb(), req.body),
  }));
}
