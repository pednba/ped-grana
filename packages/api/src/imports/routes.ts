/**
 * Rotas da importação manual (marco 1.3). O arquivo vai no corpo como application/octet-stream; o conteúdo
 * nunca é registrado em log nem guardado inteiro (só as linhas lidas, em raw_records, no banco cifrado).
 */
import { schema, withActor, type Db } from '@ped/db';
import { FormatError, parseFile, type ParsedFile } from '@ped/importers';
import {
  FILE_NAME_HEADER,
  IMPORT_MAX_BYTES,
  importQuery,
  undoImportBody,
  type ImportBatchInfo,
  type ImportSummary,
  type StatementInfo,
} from '@ped/shared';
import { and, asc, count, desc, eq, gt, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { unmergeCaptured, type MergedEntry } from '../captured';
import { conflict, HttpError, notFound } from '../errors';
import { applyHistory } from '../categorize';
import { reconcile } from '../rules';
import { deleteSplitParts, syncSplitParts } from '../splits';
import { importCardStatement } from './card';
import { ImportRun, NOW, PARSER_VERSION, POSITION_PARSER, sha256, ulid } from './common';
import { importInbox, inboxPath, listInbox, removeInboxFile } from './inbox';
import { importOfx } from './ofx';

const { importBatches, statements, cards, transactions, transferLinks, reviewQueue, installmentGroups } =
  schema;

/** Sinaliza o fim da pré-visualização: a transação é desfeita e o resumo devolvido. */
class PreviewDone extends Error {
  constructor(readonly summary: ImportSummary) {
    super('preview');
  }
}

interface BatchStats {
  target: { kind: 'statement' | 'account'; id: string; label: string };
  sha256: string;
  statementBefore?: Record<string, unknown> | null;
  counts: ImportSummary['counts'];
  reviews: ImportSummary['reviews'];
  /** Capturados no celular fundidos com linhas desta fatura (2.4). */
  capturedMerged?: MergedEntry[];
}

export function fileNameOf(req: FastifyRequest): string | null {
  const h = req.headers[FILE_NAME_HEADER];
  if (typeof h !== 'string' || !h) return null;
  let name: string;
  try {
    name = decodeURIComponent(h);
  } catch {
    return null;
  }
  return (
    name
      .split(/[\\/]/)
      .pop()!
      .replace(/\p{Cc}/gu, '')
      .slice(0, 200) || null
  );
}

export function runImport(
  db: Db,
  bytes: Uint8Array,
  opts: {
    fileName: string | null;
    commit: boolean;
    accountId?: string;
    /** Quem grava, para a auditoria (padrão `import:<lote>`; o robô usa `device:<id>`). */
    actor?: string;
    /** Origem do lote quando não é o upload manual (ex.: `automation`, o robô do computador). */
    source?: 'automation';
  },
): ImportSummary {
  if (!bytes.length) throw new HttpError(400, 'arquivo vazio');
  let parsed: ParsedFile;
  try {
    parsed = parseFile(bytes);
  } catch (e) {
    if (e instanceof FormatError) throw new HttpError(422, e.message);
    throw e;
  }
  const fileSha = sha256(bytes);
  const dup = db
    .select({ id: importBatches.id, createdAt: importBatches.createdAt })
    .from(importBatches)
    .where(eq(importBatches.fileSha256, fileSha))
    .get();
  if (dup && opts.commit) throw new HttpError(409, 'este arquivo já foi importado');

  const batchId = ulid();
  try {
    const result = withActor(db, opts.actor ?? `import:${batchId}`, (tx) => {
      tx.insert(importBatches)
        .values({
          id: batchId,
          source: opts.source ?? (parsed.format === 'ofx' ? 'ofx' : 'xlsx'),
          fileName: opts.fileName,
          fileSha256: dup ? null : fileSha,
          parser: parsed.format,
          parserVersion: PARSER_VERSION,
          status: opts.commit ? 'committed' : 'preview',
        })
        .run();
      const run = new ImportRun(tx, batchId);
      let stats: BatchStats | null = null;
      if (parsed.format === 'ofx') {
        const t = importOfx(run, parsed, opts.accountId);
        if (t.accountId) {
          stats = {
            target: { kind: 'account', id: t.accountId, label: run.account?.name ?? '' },
            sha256: fileSha,
            counts: run.counts,
            reviews: run.summaryReviews(),
            capturedMerged: run.capturedMerged,
          };
        } else if (opts.commit) {
          throw new HttpError(422, 'escolha a conta deste extrato');
        }
      } else {
        const t = importCardStatement(run, parsed);
        stats = {
          target: {
            kind: 'statement',
            id: t.statementId,
            label: `${run.card!.name} · ${run.card!.referenceMonth}`,
          },
          sha256: fileSha,
          statementBefore: t.statementBefore,
          counts: run.counts,
          reviews: run.summaryReviews(),
          capturedMerged: run.capturedMerged,
        };
      }
      tx.update(importBatches)
        .set({
          statsJson: stats ? JSON.stringify(stats) : null,
          statementId: stats?.target.kind === 'statement' ? stats.target.id : null,
        })
        .where(eq(importBatches.id, batchId))
        .run();
      const summary: ImportSummary = {
        batchId,
        committed: opts.commit,
        format: parsed.format,
        fileName: opts.fileName,
        duplicateOf: dup ? { batchId: dup.id, createdAt: dup.createdAt } : null,
        card: run.card,
        account: run.account,
        totals: run.totals,
        balance: run.balance,
        counts: run.counts,
        reviews: run.summaryReviews(),
        newPlastics: run.newPlastics,
        feesCents: run.feesCents,
        lines: run.lines,
      };
      if (!opts.commit) throw new PreviewDone(summary);
      return summary;
    });
    applyRulesToBatch(db, batchId);
    return result;
  } catch (e) {
    if (e instanceof PreviewDone) return e.summary;
    throw e;
  }
}

/** Regras do usuário e depois o histórico do estabelecimento nos lançamentos do lote. */
function applyRulesToBatch(db: Db, batchId: string) {
  const ids = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.importBatchId, batchId), isNull(transactions.deletedAt)))
    .all()
    .map((r) => r.id);
  reconcile(db, ids);
  applyHistory(db, ids);
}

/** Estatísticas de um lote de arquivo; null para lote sem elas ou de outro formato (ex.: posição). */
function parseStats(json: string | null): BatchStats | null {
  if (!json) return null;
  const s = JSON.parse(json) as Partial<BatchStats>;
  return s.target ? (s as BatchStats) : null;
}

/** Motivo pelo qual a importação não pode ser desfeita agora, ou null. */
function undoBlocker(db: Db, batch: typeof importBatches.$inferSelect): string | null {
  if (batch.status !== 'committed') return 'só importações confirmadas podem ser desfeitas';
  if (batch.parser === POSITION_PARSER) return 'leitura de investimentos não é uma importação de arquivo';
  const stats = parseStats(batch.statsJson);
  if (stats) {
    const later = db
      .select({ statsJson: importBatches.statsJson })
      .from(importBatches)
      .where(and(eq(importBatches.status, 'committed'), gt(importBatches.id, batch.id)))
      .all()
      .some((b) => parseStats(b.statsJson)?.target.id === stats.target.id);
    if (later) return 'há uma importação mais recente desta fatura/conta; desfaça aquela primeiro';
  }
  const mine = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.importBatchId, batch.id), isNull(transactions.deletedAt)));
  const dependent = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        inArray(transactions.relatedTransactionId, mine),
        isNull(transactions.deletedAt),
        sql`coalesce(${transactions.importBatchId}, '') != ${batch.id}`,
      ),
    )
    .get();
  if (dependent) return 'um lançamento de outra importação depende desta (estorno ou ajuste vinculado)';
  return null;
}

/**
 * Desfazer (1.3): exclusão lógica das transações do lote, revisões abertas descartadas, vínculos de
 * transferência rejeitados e cabeçalho da fatura restaurado. Nada é apagado; o arquivo pode ser
 * importado de novo.
 */
export function undoImport(db: Db, id: string, version: number): void {
  withActor(db, 'user', (tx) => {
    const batch = tx.select().from(importBatches).where(eq(importBatches.id, id)).get();
    if (!batch) throw notFound('importação');
    if (batch.version !== version) throw conflict();
    const blocker = undoBlocker(tx, batch);
    if (blocker) throw new HttpError(409, blocker);
    const stats = parseStats(batch.statsJson);
    const mergedIds = (stats?.capturedMerged ?? []).map((m) => m.transactionId);
    // Parcela fundida num aviso: o grupo dela também é recalculado, e só dá para saber qual é antes de soltar.
    const mergedGroups = tx
      .select({ g: transactions.installmentGroupId })
      .from(transactions)
      .where(and(inArray(transactions.id, mergedIds), sql`${transactions.installmentGroupId} IS NOT NULL`))
      .all()
      .map((r) => r.g!);
    unmergeCaptured(tx, stats?.capturedMerged ?? []);
    syncSplitParts(tx, mergedIds);

    const txIds = tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.importBatchId, id), isNull(transactions.deletedAt)))
      .all()
      .map((t) => t.id);
    const groups = new Set<string>(mergedGroups);
    for (let i = 0; i < txIds.length; i += 500) {
      const chunk = txIds.slice(i, i + 500);
      for (const g of tx
        .select({ g: transactions.installmentGroupId })
        .from(transactions)
        .where(and(inArray(transactions.id, chunk), sql`${transactions.installmentGroupId} IS NOT NULL`))
        .all())
        groups.add(g.g!);
      tx.update(transactions)
        .set({
          deletedAt: NOW,
          deletedBy: 'import_undo',
          version: sql`${transactions.version} + 1`,
          updatedAt: NOW,
        })
        .where(inArray(transactions.id, chunk))
        .run();
      // As partes de um lançamento desmembrado saem junto com ele.
      deleteSplitParts(tx, chunk, 'import_undo');
      tx.update(transferLinks)
        .set({ status: 'rejected', version: sql`${transferLinks.version} + 1`, updatedAt: NOW })
        .where(
          and(
            sql`(${inArray(transferLinks.outTransactionId, chunk)} OR ${inArray(transferLinks.inTransactionId, chunk)})`,
            sql`${transferLinks.status} != 'rejected'`,
          ),
        )
        .run();
      tx.update(reviewQueue)
        .set({
          status: 'dismissed',
          resolutionJson: JSON.stringify({ by: 'undo_import', batchId: id }),
          version: sql`${reviewQueue.version} + 1`,
          updatedAt: NOW,
        })
        .where(and(inArray(reviewQueue.transactionId, chunk), eq(reviewQueue.status, 'open')))
        .run();
    }
    tx.update(reviewQueue)
      .set({
        status: 'dismissed',
        resolutionJson: JSON.stringify({ by: 'undo_import', batchId: id }),
        version: sql`${reviewQueue.version} + 1`,
        updatedAt: NOW,
      })
      .where(and(eq(reviewQueue.importBatchId, id), eq(reviewQueue.status, 'open')))
      .run();

    // Grupos de parcelas: última parcela vista recalculada; sem parcelas ativas, o grupo é cancelado.
    for (const g of groups) {
      const row = tx
        .select({ n: sql<number | null>`max(${transactions.installmentNumber})` })
        .from(transactions)
        .where(
          and(
            eq(transactions.installmentGroupId, g),
            isNull(transactions.deletedAt),
            eq(transactions.direction, 'debit'),
          ),
        )
        .get();
      const info = tx.select().from(installmentGroups).where(eq(installmentGroups.id, g)).get()!;
      const n = row?.n ?? null;
      tx.update(installmentGroups)
        .set({
          lastSeenNumber: n ?? info.lastSeenNumber,
          status: n === null ? 'cancelled' : n >= info.installmentTotal ? 'finished' : 'active',
          version: sql`${installmentGroups.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(installmentGroups.id, g))
        .run();
    }

    if (stats?.target.kind === 'statement') {
      const before = stats.statementBefore;
      const remaining = tx
        .select({
          kind: transactions.kind,
          direction: transactions.direction,
          amountCents: transactions.amountCents,
        })
        .from(transactions)
        .where(and(eq(transactions.statementId, stats.target.id), isNull(transactions.deletedAt)))
        .all();
      const computed = remaining
        .filter((t) => t.kind !== 'card_payment')
        .reduce((s, t) => s + (t.direction === 'debit' ? t.amountCents : -t.amountCents), 0);
      tx.update(statements)
        .set({
          ...(before
            ? (before as Partial<typeof statements.$inferInsert>)
            : { bankTotalCents: null, paidCents: null, integrity: 'unknown' as const }),
          computedTotalCents: computed,
          version: sql`${statements.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(statements.id, stats.target.id))
        .run();
    }

    tx.update(importBatches)
      .set({
        status: 'rolled_back',
        fileSha256: null,
        version: sql`${importBatches.version} + 1`,
        updatedAt: NOW,
      })
      .where(eq(importBatches.id, id))
      .run();
  });
}

export function listImports(db: Db): ImportBatchInfo[] {
  const rows = db
    .select()
    .from(importBatches)
    .where(and(notInArray(importBatches.status, ['preview']), ne(importBatches.parser, POSITION_PARSER)))
    .orderBy(desc(importBatches.id))
    .limit(200)
    .all();
  return rows.map((b) => {
    const stats = parseStats(b.statsJson);
    return {
      id: b.id,
      source: b.source,
      parser: b.parser,
      fileName: b.fileName,
      status: b.status,
      createdAt: b.createdAt,
      version: b.version,
      target: stats?.target.label ?? null,
      counts: stats?.counts ?? null,
      undoable: undoBlocker(db, b) === null,
    };
  });
}

export function listStatements(db: Db, cardId?: string): StatementInfo[] {
  const txCount = db
    .select({ statementId: transactions.statementId, n: count().as('n') })
    .from(transactions)
    .where(and(isNull(transactions.deletedAt), sql`${transactions.cardId} IS NOT NULL`))
    .groupBy(transactions.statementId)
    .as('c');
  return db
    .select({
      id: statements.id,
      cardId: statements.cardId,
      cardName: cards.name,
      referenceMonth: statements.referenceMonth,
      status: statements.status,
      closingDate: statements.closingDate,
      dueDate: statements.dueDate,
      bankTotalCents: statements.bankTotalCents,
      computedTotalCents: statements.computedTotalCents,
      paidCents: statements.paidCents,
      integrity: statements.integrity,
      transactions: sql<number>`coalesce(${txCount.n}, 0)`,
      version: statements.version,
    })
    .from(statements)
    .innerJoin(cards, eq(cards.id, statements.cardId))
    .leftJoin(txCount, eq(txCount.statementId, statements.id))
    .where(cardId ? eq(statements.cardId, cardId) : undefined)
    .orderBy(desc(statements.referenceMonth), asc(cards.name))
    .all();
}

export function registerImports(
  app: FastifyInstance,
  db: () => Db,
  requireAuth: preHandlerHookHandler,
  inboxDir?: string,
): void {
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: IMPORT_MAX_BYTES },
    (_req, body, done) => done(null, body),
  );
  const opts = { preHandler: requireAuth };
  const upload = { preHandler: requireAuth, bodyLimit: IMPORT_MAX_BYTES };
  const bytesOf = (req: FastifyRequest) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'envie o arquivo como application/octet-stream');
    return new Uint8Array(req.body);
  };

  app.post('/api/imports/preview', upload, async (req) => {
    const q = importQuery.parse(req.query);
    return runImport(db(), bytesOf(req), {
      fileName: fileNameOf(req),
      commit: false,
      accountId: q.accountId,
    });
  });
  app.post('/api/imports', upload, async (req, reply) => {
    const q = importQuery.parse(req.query);
    const summary = runImport(db(), bytesOf(req), {
      fileName: fileNameOf(req),
      commit: true,
      accountId: q.accountId,
    });
    return reply.code(201).send(summary);
  });
  app.get('/api/imports', opts, async () => listImports(db()));
  if (inboxDir) registerInbox(app, db, opts, inboxDir);
  app.post<{ Params: { id: string } }>('/api/imports/:id/undo', opts, async (req) => {
    const { version } = undoImportBody.parse(req.body);
    undoImport(db(), req.params.id, version);
    return { ok: true };
  });
  app.get<{ Querystring: { cardId?: string } }>('/api/statements', opts, async (req) =>
    listStatements(db(), typeof req.query.cardId === 'string' ? req.query.cardId : undefined),
  );
}

function registerInbox(
  app: FastifyInstance,
  db: () => Db,
  opts: { preHandler: preHandlerHookHandler },
  dir: string,
): void {
  app.get('/api/imports/inbox', opts, async () => listInbox(dir));
  app.post('/api/imports/inbox', opts, async () => importInbox(db(), dir));
  // Devolve o arquivo para a tela conferir pelo fluxo normal (pré-visualizar, escolher a conta, confirmar).
  app.get<{ Params: { name: string } }>('/api/imports/inbox/:name', opts, async (req, reply) =>
    reply
      .header('content-type', 'application/octet-stream')
      .header('cache-control', 'no-store')
      .send(readFileSync(inboxPath(dir, req.params.name))),
  );
  app.delete<{ Params: { name: string } }>('/api/imports/inbox/:name', opts, async (req, reply) => {
    removeInboxFile(dir, req.params.name);
    return reply.code(204).send();
  });
}
