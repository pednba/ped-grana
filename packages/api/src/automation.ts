/**
 * Fase 3, marco 3.0 (documento interno, seção 9): o computador como aparelho.
 *
 * - O app do computador (token de aparelho `desktop`) pergunta o que buscar (`/api/device/automation/plan`),
 *   registra cada execução do robô (`automation_runs`) e envia os arquivos baixados para a mesma importação da
 *   seção 4.1 (`/api/device/imports`).
 * - Toda escrita leva o ator `device:<id>` (auditoria). Nos logs, só ids, códigos e contagens: nenhum valor,
 *   descrição, nome de cartão ou nome de arquivo.
 */
import {
  addDays,
  addMonths,
  statementDates,
  statementForPurchase,
  today as todayOf,
  type LocalDate,
} from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { parseFile } from '@ped/importers';
import {
  automationRunStart,
  automationRunUpdate,
  IMPORT_MAX_BYTES,
  INBOX_FILE_RE,
  type AutomationPlan,
  type AutomationRun,
  type DeviceImportInboxReason,
  type DeviceImportResult,
  type ImportSummary,
} from '@ped/shared';
import { and, desc, eq, gte, isNull, max } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authDevice } from './devices';
import { HttpError, notFound } from './errors';
import { fold, sha256, ulid } from './imports/common';
import { fileNameOf, runImport } from './imports/routes';

const { accounts, accountBalances, automationRuns, cards, devices, importBatches, institutions, statements } =
  schema;

/** A fatura aberta é buscada de novo quando a última importação dela tem mais que isso. */
export const OPEN_STALE_DAYS = 3;
/** Folga depois do fechamento antes de pedir a fatura fechada (o banco pode levar um dia para liberar). */
export const CLOSED_GRACE_DAYS = 1;
const DAY = 86_400_000;

/** Hoje o robô só conhece o Itaú: cartões e contas de outras instituições ficam fora do plano. */
const isItau = (i: { name: string; code: string | null }) =>
  i.code === '341' || fold(i.name).startsWith('itau');

/**
 * O que o robô precisa buscar agora. Critérios:
 *
 * - Cartões: ativos, não excluídos, do Itaú. As faturas do cartão são as da regra do ciclo (2.4.2) com as datas
 *   reais das já importadas (`statementForPurchase`/`statementDates`):
 *   - `open_stale`: a fatura em que uma compra de hoje cairia (a aberta) não existe ou está `open` e não teve
 *     importação confirmada (`import_batches.status = committed`) nos últimos {@link OPEN_STALE_DAYS} dias.
 *     Se ela já está fechada/paga no banco local, não entra.
 *   - `closed_missing`: a fatura anterior (a última que fechou) não existe ou continua `open` no banco local,
 *     isto é, só a versão aberta foi importada; o arquivo da fatura fechada traz o status fechado/pago, então
 *     "existe e não está `open`" equivale a "houve importação depois do fechamento". Só entra a partir de
 *     {@link CLOSED_GRACE_DAYS} dia(s) depois do fechamento. Faturas mais antigas não entram (o robô não
 *     reconstrói histórico).
 * - Investimentos: contas `investment` ativas, não excluídas, do Itaú, sem saldo no mês corrente: nenhum
 *   `account_balances.as_of_date` (acerto manual ou de extrato) nem saldo inicial com data no mês.
 */
export function automationPlan(db: Db, now: Date = new Date()): AutomationPlan {
  const todayDate = todayOf('America/Sao_Paulo', now);
  const out: AutomationPlan = { statements: [], investments: [], institution: 'itau' };

  const cardRows = db
    .select({ card: cards, inst: institutions })
    .from(cards)
    .innerJoin(institutions, eq(institutions.id, cards.institutionId))
    .where(and(eq(cards.status, 'active'), isNull(cards.deletedAt)))
    .all()
    .filter((r) => isItau(r.inst))
    .map((r) => r.card)
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const card of cardRows) {
    const known = db.select().from(statements).where(eq(statements.cardId, card.id)).all();
    const rule = { dueDay: card.dueDay, closingDaysBeforeDue: card.closingDaysBeforeDue };
    const openMonth = statementForPurchase(todayDate, rule, known, 0).referenceMonth;
    const prevMonth = addMonths(openMonth, -1);
    const base = { cardId: card.id, cardName: card.name, last4: card.last4Main };

    const prev = known.find((s) => s.referenceMonth === prevMonth);
    const prevClosing = statementDates(prevMonth, rule, known).closingDate;
    if ((!prev || prev.status === 'open') && addDays(prevClosing, CLOSED_GRACE_DAYS) <= todayDate)
      out.statements.push({ ...base, referenceMonth: prevMonth, reason: 'closed_missing' });

    const open = known.find((s) => s.referenceMonth === openMonth);
    if (open && open.status !== 'open') continue;
    const last = open
      ? db
          .select({ at: max(importBatches.createdAt) })
          .from(importBatches)
          .where(and(eq(importBatches.statementId, open.id), eq(importBatches.status, 'committed')))
          .get()?.at
      : null;
    if (!last || now.getTime() - Date.parse(last) > OPEN_STALE_DAYS * DAY)
      out.statements.push({ ...base, referenceMonth: openMonth, reason: 'open_stale' });
  }

  const monthStart = `${todayDate.slice(0, 7)}-01` as LocalDate;
  const investRows = db
    .select({ account: accounts, inst: institutions })
    .from(accounts)
    .innerJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(and(eq(accounts.kind, 'investment'), eq(accounts.active, true), isNull(accounts.deletedAt)))
    .all()
    .filter((r) => isItau(r.inst))
    .map((r) => r.account)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const a of investRows) {
    if (a.openingBalanceDate && a.openingBalanceDate >= monthStart) continue;
    const bal = db
      .select({ id: accountBalances.id })
      .from(accountBalances)
      .where(and(eq(accountBalances.accountId, a.id), gte(accountBalances.asOfDate, monthStart)))
      .get();
    if (!bal) out.investments.push({ accountId: a.id, accountName: a.name });
  }
  return out;
}

/**
 * Por que o arquivo não pode ser confirmado sozinho (ou null): a confirmação automática exige que o total
 * confira (fatura com `integrity = ok`; extrato com conta reconhecida e saldo conferido) e que nenhuma linha
 * abra revisão.
 */
export function autoCommitBlocker(s: ImportSummary): DeviceImportInboxReason | null {
  if (s.format === 'ofx') {
    if (!s.account?.id || s.account.needsChoice) return 'needs_account';
    if (s.balance?.status !== 'ok') return 'total_mismatch';
  } else if (s.totals?.integrity !== 'ok') return 'total_mismatch';
  if (s.reviews.some((r) => r.count > 0)) return 'needs_review';
  return null;
}

/** Guarda o arquivo na caixa de entrada do servidor (pasta 0700, arquivo 0600) para o usuário conferir. */
function saveToInbox(dir: string, bytes: Uint8Array, fileName: string | null): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = bytes[0] === 0x50 && bytes[1] === 0x4b ? 'xlsx' : 'ofx';
  let name =
    fileName && INBOX_FILE_RE.test(fileName) && fileName.toLowerCase().endsWith(`.${ext}`)
      ? fileName
      : `robo-${ulid()}.${ext}`;
  const hash = sha256(bytes);
  for (let i = 2; existsSync(join(dir, name)); i++) {
    // O mesmo arquivo já está esperando: nada a gravar.
    if (sha256(readFileSync(join(dir, name))) === hash) return;
    name = name.replace(/( \(\d+\))?\.(\w+)$/, ` (${i}).$2`);
  }
  writeFileSync(join(dir, name), bytes, { mode: 0o600, flag: 'wx' });
}

/**
 * Importação de um arquivo enviado pelo robô: pré-visualiza; confirma sozinho só se o arquivo é novo e
 * {@link autoCommitBlocker} não acusa nada; senão o arquivo vai para a caixa de entrada.
 */
export function deviceImport(
  db: Db,
  deviceId: string,
  bytes: Uint8Array,
  fileName: string | null,
  inboxDir: string,
): DeviceImportResult {
  let preview: ImportSummary;
  try {
    preview = runImport(db, bytes, { fileName, commit: false });
  } catch (e) {
    if (!(e instanceof HttpError) || e.statusCode !== 422) throw e;
    // Formato desconhecido não serve nem para a caixa de entrada; o resto (cartão não cadastrado, conta a
    // escolher) o usuário resolve abrindo o arquivo de lá.
    try {
      parseFile(bytes);
    } catch {
      throw e;
    }
    saveToInbox(inboxDir, bytes, fileName);
    return { outcome: 'inbox', batchId: null, inboxReason: 'needs_account' };
  }
  if (preview.duplicateOf) return { outcome: 'duplicate', batchId: preview.duplicateOf.batchId };
  const blocker = autoCommitBlocker(preview);
  if (blocker) {
    saveToInbox(inboxDir, bytes, fileName);
    return { outcome: 'inbox', batchId: null, inboxReason: blocker };
  }
  const s = runImport(db, bytes, {
    fileName,
    commit: true,
    actor: `device:${deviceId}`,
    source: 'automation',
  });
  return { outcome: 'committed', batchId: s.batchId };
}

const toRun = (r: typeof automationRuns.$inferSelect, deviceName: string): AutomationRun => ({
  id: r.id,
  deviceId: r.deviceId,
  deviceName,
  trigger: r.trigger,
  status: r.status,
  step: r.step,
  reason: r.reason as AutomationRun['reason'],
  filesDownloaded: r.filesDownloaded,
  filesImported: r.filesImported,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
});

export function registerAutomation(
  app: FastifyInstance,
  getDb: () => Db | null,
  auth: preHandlerHookHandler,
  inboxDir: string,
): void {
  const desktop = (req: FastifyRequest, reply: FastifyReply) => authDevice(getDb, req, reply, 'desktop');

  // ---- Rotas do computador (token de aparelho `desktop`) ----

  app.get('/api/device/automation/plan', async (req, reply) => {
    const ctx = desktop(req, reply);
    if (!ctx) return reply;
    const plan = automationPlan(ctx.db);
    req.log.info(
      {
        event: 'automation_plan',
        deviceId: ctx.dev.id,
        statements: plan.statements.length,
        investments: plan.investments.length,
      },
      'plano do robô',
    );
    return plan;
  });

  app.post('/api/device/automation/runs', async (req, reply) => {
    const ctx = desktop(req, reply);
    if (!ctx) return reply;
    const { trigger } = automationRunStart.parse(req.body);
    const id = ulid();
    const at = new Date().toISOString();
    withActor(ctx.db, `device:${ctx.dev.id}`, (tx) => {
      // Uma execução nova do mesmo computador encerra a anterior que ficou "rodando" (app fechado no meio).
      for (const r of tx
        .select({ id: automationRuns.id, version: automationRuns.version })
        .from(automationRuns)
        .where(and(eq(automationRuns.deviceId, ctx.dev.id), eq(automationRuns.status, 'running')))
        .all())
        tx.update(automationRuns)
          .set({ status: 'aborted', finishedAt: at, updatedAt: at, version: r.version + 1 })
          .where(eq(automationRuns.id, r.id))
          .run();
      tx.insert(automationRuns)
        .values({ id, deviceId: ctx.dev.id, trigger, status: 'running', startedAt: at })
        .run();
    });
    req.log.info({ event: 'automation_run', deviceId: ctx.dev.id, runId: id, trigger }, 'execução iniciada');
    return reply.code(201).send({ id });
  });

  app.patch<{ Params: { id: string } }>('/api/device/automation/runs/:id', async (req, reply) => {
    const ctx = desktop(req, reply);
    if (!ctx) return reply;
    const v = automationRunUpdate.parse(req.body);
    const run = ctx.db.select().from(automationRuns).where(eq(automationRuns.id, req.params.id)).get();
    // Execução de outro aparelho: responde como inexistente (não confirma que o id existe).
    if (!run || run.deviceId !== ctx.dev.id) throw notFound('execução');
    const at = new Date().toISOString();
    withActor(ctx.db, `device:${ctx.dev.id}`, (tx) =>
      tx
        .update(automationRuns)
        .set({
          status: v.status,
          ...(v.step !== undefined ? { step: v.step } : {}),
          ...(v.reason !== undefined ? { reason: v.reason } : {}),
          ...(v.filesDownloaded !== undefined ? { filesDownloaded: v.filesDownloaded } : {}),
          ...(v.filesImported !== undefined ? { filesImported: v.filesImported } : {}),
          finishedAt: v.status === 'running' ? null : (run.finishedAt ?? at),
          updatedAt: at,
          version: run.version + 1,
        })
        .where(eq(automationRuns.id, run.id))
        .run(),
    );
    req.log.info(
      {
        event: 'automation_run',
        deviceId: ctx.dev.id,
        runId: run.id,
        status: v.status,
        step: v.step,
        reason: v.reason,
        filesDownloaded: v.filesDownloaded,
        filesImported: v.filesImported,
      },
      'execução atualizada',
    );
    return { ok: true };
  });

  app.post('/api/device/imports', { bodyLimit: IMPORT_MAX_BYTES }, async (req, reply) => {
    const ctx = desktop(req, reply);
    if (!ctx) return reply;
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'envie o arquivo como application/octet-stream');
    const result = deviceImport(ctx.db, ctx.dev.id, new Uint8Array(req.body), fileNameOf(req), inboxDir);
    // Só o resultado e o lote: nada do nome do arquivo nem do conteúdo.
    req.log.info(
      { event: 'device_import', deviceId: ctx.dev.id, ...result, sizeBytes: req.body.length },
      'arquivo do robô',
    );
    return reply.code(result.outcome === 'committed' ? 201 : 200).send(result);
  });

  // ---- Histórico (sessão do usuário) ----

  app.get('/api/automation/runs', { preHandler: auth }, async (): Promise<AutomationRun[]> =>
    getDb()!
      .select({ r: automationRuns, deviceName: devices.name })
      .from(automationRuns)
      .innerJoin(devices, eq(devices.id, automationRuns.deviceId))
      .orderBy(desc(automationRuns.startedAt), desc(automationRuns.id))
      .limit(30)
      .all()
      .map(({ r, deviceName }) => toRun(r, deviceName)),
  );
}
