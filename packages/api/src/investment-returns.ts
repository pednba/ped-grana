/**
 * Histórico de rentabilidade do Itaú (#25). O texto colado da página do banco vira um registro por mês
 * (`investment_returns`); a leitura devolve cada mês com a conferência: o que o app estimou a partir da leitura
 * diária (variação do valor − aportes e resgates) contra o "rendeu" oficial. O mês corrente vem do banco até a
 * data do último cálculo; os fechados batem com a estimativa quando há leituras cobrindo o mês.
 */
import { parseItauReturns } from '@ped/importers';
import { schema, withActor, type Db } from '@ped/db';
import { ulid } from '@ped/core';
import type {
  InvestmentReturnMonth,
  InvestmentReturns,
  InvestmentReturnsImport,
  ReturnCheck,
} from '@ped/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { HttpError } from './errors';
import { flowBetween, flows, readings, type Reading } from './investment-yield';

const { investmentReturns: ir } = schema;

const body = z.object({ text: z.string().min(1).max(200_000) });

/** Tolerância da conferência: R$ 50 ou 2% do rendimento oficial, o que for maior. */
const tolerance = (officialCents: number) => Math.max(5000, Math.abs(officialCents) * 0.02);
const SLACK_DAYS = 5;

const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};
const dayBefore = (month: string) =>
  new Date(Date.parse(`${month}-01`) - 86_400_000).toISOString().slice(0, 10);

/** Última leitura com data ≤ `date`, desde que a menos de SLACK_DAYS dela. */
function nearest(all: Reading[], date: string): Reading | null {
  let found: Reading | null = null;
  for (const r of all) if (r.date <= date) found = r;
  return found && daysBetween(found.date, date) <= SLACK_DAYS ? found : null;
}

export function investmentReturns(db: Db, institution = 'itau'): InvestmentReturns {
  const rows = db.select().from(ir).where(eq(ir.institution, institution)).orderBy(asc(ir.month)).all();
  const all = readings(db, institution);
  const f = all.length ? flows(db) : [];
  const months: InvestmentReturnMonth[] = rows.map((r) => {
    const end = r.partialUntil ?? lastDay(r.month);
    const start = nearest(all, dayBefore(r.month));
    const last = nearest(all, end);
    let estimated: number | null = null;
    if (start && last && last.date > start.date) {
      estimated = last.totalCents - start.totalCents - flowBetween(f, start.date, last.date);
    }
    const diff = estimated !== null && r.yieldCents !== null ? estimated - r.yieldCents : null;
    const check: ReturnCheck =
      r.partialUntil !== null
        ? 'partial'
        : diff === null
          ? 'none'
          : Math.abs(diff) <= tolerance(r.yieldCents!)
            ? 'ok'
            : 'diff';
    return {
      month: r.month,
      effectivePct: r.effectivePct,
      adjustedPct: r.adjustedPct,
      cdiPct: r.cdiPct,
      dollarPct: r.dollarPct,
      ibovespaPct: r.ibovespaPct,
      inflationPct: r.inflationPct,
      savingsPct: r.savingsPct,
      pctOfCdi: r.effectivePct !== null && r.cdiPct ? (r.effectivePct / r.cdiPct) * 100 : null,
      yieldCents: r.yieldCents,
      grossCents: r.grossCents,
      netCents: r.netCents,
      partialUntil: r.partialUntil,
      estimatedYieldCents: estimated,
      diffCents: diff,
      check,
    };
  });
  return { months };
}

export function importInvestmentReturns(db: Db, raw: unknown, institution = 'itau'): InvestmentReturnsImport {
  const { text } = body.parse(raw);
  const parsed = parseItauReturns(text);
  if (!parsed.months.length) {
    throw new HttpError(
      400,
      'não encontrei a tabela de rentabilidade; cole as tabelas com o cabeçalho "Mês"',
    );
  }
  const lastMonth = parsed.months[parsed.months.length - 1]!.month;
  let created = 0;
  let updated = 0;
  withActor(db, 'user', (tx) => {
    for (const m of parsed.months) {
      // O "até dd/mm" vale para o mês mais recente; os anteriores estão fechados.
      const partialUntil =
        m.month === lastMonth && parsed.partialUntil?.startsWith(m.month) ? parsed.partialUntil : null;
      const values = { ...m, partialUntil };
      const found = tx
        .select({ id: ir.id })
        .from(ir)
        .where(and(eq(ir.institution, institution), eq(ir.month, m.month)))
        .get();
      if (found) {
        tx.update(ir).set(values).where(eq(ir.id, found.id)).run();
        updated++;
      } else {
        tx.insert(ir)
          .values({ id: ulid(), institution, ...values })
          .run();
        created++;
      }
    }
  });
  return { months: parsed.months.length, created, updated, partialUntil: parsed.partialUntil };
}

export function registerInvestmentReturns(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  app.get('/api/investments/returns', { preHandler: auth }, async () => investmentReturns(getDb()));
  app.post('/api/investments/returns/import', { preHandler: auth }, async (req) =>
    importInvestmentReturns(getDb(), req.body),
  );
}
