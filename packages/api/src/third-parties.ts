/**
 * Acerto com terceiros (pedido de 06/12/2026): para cada pessoa cadastrada como Terceiro, o que ela gastou
 * (lançamentos dela com tratamento Terceiro) contra o que ela mandou de volta (créditos em conta com
 * tratamento Terceiro e a pessoa dela), mês a mês, com saldo acumulado.
 *
 * - `GET /api/third-parties`: pessoas, saldos e sugestões. Sugestão = Pix recebido ainda na revisão cujo
 *   remetente tem o nome da pessoa, ou cujo valor é exatamente a parte dela numa fatura com vencimento até
 *   10 dias antes ou depois do Pix. Aceitar a sugestão é a decisão "De terceiro" do Pix recebido.
 * - `GET /api/third-parties/:personId/items?month=AAAA-MM`: os lançamentos do mês.
 *
 * Só leitura: nada aqui altera lançamento. O início do acerto (`settleFrom`, meses antes dele ficam fora do
 * saldo, para histórico incompleto) é gravado na pessoa, pelo PATCH de /api/people.
 */
import { diffDays, monthOf, systemTreatment, type Treatment } from '@ped/core';
import { schema, type Db } from '@ped/db';
import {
  thirdPartyItemsQuery,
  type ThirdPartyInfo,
  type ThirdPartyItem,
  type ThirdPartyMonth,
  type ThirdPartySettlement,
  type ThirdPartySuggestion,
} from '@ped/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { notFound } from './errors';
import { INCOMING_REASONS } from './transfers';

const { transactions: t, people, statements, accounts, cards, reviewQueue: q } = schema;
const MAX_MONTHS = 24;
/** Janela, em dias, entre o vencimento da fatura e o Pix para reconhecer o valor. */
const DUE_WINDOW = 10;

const dateExpr = sql<string>`coalesce(${t.postingDate}, ${t.purchaseDate}, ${t.competenceDate})`;

interface Row {
  id: string;
  kind: string;
  direction: 'debit' | 'credit';
  amountCents: number;
  treatment: string;
  personId: string | null;
  cardId: string | null;
  accountId: string | null;
  statementId: string | null;
  competenceDate: string;
  date: string;
}

const eff = (r: Pick<Row, 'kind' | 'treatment'>): Treatment =>
  systemTreatment(r.kind) ?? (r.treatment as Treatment);

/** Compra/estorno no cartão ou pagamento (crédito fora do cartão). */
const typeOf = (r: Row): ThirdPartyItem['type'] =>
  r.direction === 'debit' ? 'purchase' : r.cardId ? 'refund' : 'payment';

/** Sem acento, maiúsculas, só letras e espaços. */
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** O primeiro nome da pessoa (3+ letras) aparece no nome do remetente. */
function sameName(person: string, counterparty: string | null): boolean {
  if (!counterparty) return false;
  const first = norm(person)[0];
  return !!first && first.length >= 3 && norm(counterparty).includes(first);
}

function rowsOf(db: Db, personIds: string[]): Row[] {
  if (!personIds.length) return [];
  return db
    .select({
      id: t.id,
      kind: t.kind,
      direction: t.direction,
      amountCents: t.amountCents,
      treatment: t.treatment,
      personId: t.personId,
      cardId: t.cardId,
      accountId: t.accountId,
      statementId: t.statementId,
      competenceDate: t.competenceDate,
      date: dateExpr,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), inArray(t.personId, personIds)))
    .all();
}

export function settlement(db: Db): ThirdPartySettlement {
  const persons = db
    .select({ id: people.id, name: people.name, version: people.version, settleFrom: people.settleFrom })
    .from(people)
    .where(and(eq(people.role, 'third_party'), eq(people.active, true)))
    .orderBy(people.name)
    .all();
  const stmts = new Map(
    db
      .select({ id: statements.id, referenceMonth: statements.referenceMonth, dueDate: statements.dueDate })
      .from(statements)
      .all()
      .map((s) => [s.id, s]),
  );
  const monthKey = (r: Row) =>
    r.cardId && r.statementId
      ? (stmts.get(r.statementId)?.referenceMonth ?? monthOf(r.competenceDate))
      : monthOf(r.competenceDate);

  const all = rowsOf(
    db,
    persons.map((p) => p.id),
  );
  /** Parte de cada pessoa em cada fatura, para reconhecer o Pix pelo valor. */
  const shareByStmt = new Map<string, Map<string, number>>();
  const result: ThirdPartyInfo[] = persons.map((p) => {
    const mine = all.filter((r) => r.personId === p.id);
    const counted = mine.filter((r) => eff(r) === 'third_party');
    const byMonth = new Map<string, { spent: number; paid: number }>();
    let lastPayment: ThirdPartyInfo['lastPayment'] = null;
    for (const r of counted) {
      const m = monthKey(r);
      const cur = byMonth.get(m) ?? { spent: 0, paid: 0 };
      const type = typeOf(r);
      if (type === 'purchase') cur.spent += r.amountCents;
      else if (type === 'refund') cur.spent -= r.amountCents;
      else {
        cur.paid += r.amountCents;
        if (!lastPayment || r.date > lastPayment.date)
          lastPayment = { date: r.date, amountCents: r.amountCents };
      }
      byMonth.set(m, cur);
      if (r.cardId && r.statementId && type !== 'payment') {
        const shares = shareByStmt.get(r.statementId) ?? new Map<string, number>();
        shares.set(p.id, (shares.get(p.id) ?? 0) + (type === 'purchase' ? r.amountCents : -r.amountCents));
        shareByStmt.set(r.statementId, shares);
      }
    }
    let balance = 0;
    const months: ThirdPartyMonth[] = [...byMonth.keys()].sort().map((month) => {
      const v = byMonth.get(month)!;
      const excluded = !!p.settleFrom && month < p.settleFrom;
      if (!excluded) balance += v.spent - v.paid;
      return {
        month,
        spentCents: v.spent,
        paidCents: v.paid,
        balanceCents: excluded ? null : balance,
        excluded,
      };
    });
    return {
      personId: p.id,
      version: p.version,
      name: p.name,
      settleFrom: p.settleFrom,
      balanceCents: balance,
      months: months.reverse().slice(0, MAX_MONTHS),
      lastPayment,
      notThirdPartyCount: mine.filter((r) => eff(r) !== 'third_party' && eff(r) !== 'transfer').length,
    };
  });

  return { people: result, suggestions: suggestions(db, persons, stmts, shareByStmt) };
}

function suggestions(
  db: Db,
  persons: { id: string; name: string }[],
  stmts: Map<string, { referenceMonth: string; dueDate: string | null }>,
  shareByStmt: Map<string, Map<string, number>>,
): ThirdPartySuggestion[] {
  if (!persons.length) return [];
  const open = db
    .select({
      reviewId: q.id,
      reviewVersion: q.version,
      transactionId: t.id,
      date: dateExpr,
      description: t.descriptionRaw,
      counterparty: t.counterparty,
      amountCents: t.amountCents,
      detailJson: q.detailJson,
    })
    .from(q)
    .innerJoin(t, eq(t.id, q.transactionId))
    // Pix recebido e "Transferência Recebida - Fulano" (crédito marcado como possível transferência própria).
    .where(
      and(
        inArray(q.reason, [...INCOMING_REASONS]),
        eq(q.status, 'open'),
        eq(t.direction, 'credit'),
        isNull(t.deletedAt),
      ),
    )
    .all();
  const out: ThirdPartySuggestion[] = [];
  for (const { detailJson, ...pix } of open) {
    // "Não é dela": essa pessoa não volta a ser sugerida para este Pix.
    const not = new Set((JSON.parse(detailJson ?? '{}') as { notPersonIds?: string[] }).notPersonIds ?? []);
    const scored = persons
      .filter((p) => !not.has(p.id))
      .map((p) => {
        const name = sameName(p.name, pix.counterparty);
        let stmtMonth: string | null = null;
        for (const [sid, shares] of shareByStmt) {
          const s = stmts.get(sid);
          if (!s?.dueDate || shares.get(p.id) !== pix.amountCents) continue;
          if (Math.abs(diffDays(s.dueDate, pix.date.slice(0, 10))) <= DUE_WINDOW) {
            stmtMonth = s.referenceMonth;
            break;
          }
        }
        return { p, name, stmtMonth, score: (name ? 1 : 0) + (stmtMonth ? 1 : 0) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    // Empate entre duas pessoas: na dúvida, não sugere.
    if (!best || scored[1]?.score === best.score) continue;
    const [y, m] = (best.stmtMonth ?? '').split('-');
    const why = [
      best.name ? 'o remetente tem o mesmo nome' : null,
      best.stmtMonth ? `o valor é a parte da pessoa na fatura de ${m}/${y}` : null,
    ]
      .filter(Boolean)
      .join(' e ');
    out.push({ ...pix, personId: best.p.id, personName: best.p.name, why });
  }
  return out;
}

export function itemsOf(db: Db, personId: string, query: unknown): ThirdPartyItem[] {
  const { month } = thirdPartyItemsQuery.parse(query);
  const p = db.select().from(people).where(eq(people.id, personId)).get();
  if (!p || p.role !== 'third_party') throw notFound('pessoa');
  const stmts = new Map(
    db
      .select({ id: statements.id, referenceMonth: statements.referenceMonth })
      .from(statements)
      .all()
      .map((s) => [s.id, s.referenceMonth]),
  );
  const rows = rowsOf(db, [personId]).filter(
    (r) =>
      eff(r) === 'third_party' &&
      (r.cardId && r.statementId
        ? (stmts.get(r.statementId) ?? monthOf(r.competenceDate))
        : monthOf(r.competenceDate)) === month,
  );
  if (!rows.length) return [];
  const names = new Map(
    db
      .select({ id: t.id, description: t.descriptionRaw, account: accounts.name, card: cards.name })
      .from(t)
      .leftJoin(accounts, eq(accounts.id, t.accountId))
      .leftJoin(cards, eq(cards.id, t.cardId))
      .where(
        inArray(
          t.id,
          rows.map((r) => r.id),
        ),
      )
      .all()
      .map((r) => [r.id, r]),
  );
  return rows
    .map((r) => ({
      id: r.id,
      date: r.date,
      description: names.get(r.id)!.description,
      amountCents: r.amountCents,
      direction: r.direction,
      type: typeOf(r),
      where: names.get(r.id)!.card ?? names.get(r.id)!.account ?? null,
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function registerThirdParties(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  const opts = { preHandler: auth };
  app.get('/api/third-parties', opts, async () => settlement(getDb()));
  app.get<{ Params: { personId: string } }>('/api/third-parties/:personId/items', opts, async (req) =>
    itemsOf(getDb(), req.params.personId, req.query),
  );
}
