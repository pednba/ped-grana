import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AutomationApi } from './api.js';
import type {
  InvestmentPositionUpload,
  AutomationPlan,
  AutomationReason,
  AutomationRunStatus,
  AutomationRunUpdate,
  AutomationTrigger,
} from './contract.js';
import { FORBIDDEN_TERMS, ITAU_ALLOWED_HOSTS, RobotStop, SafetyGuard } from './guard.js';
import { CARD_NOT_FOUND, ITAU_LOGIN_URL, itauNotMapped, type BankPagesFactory } from './itau.js';
import type { LoginDetector } from './login.js';
import type { LaunchBrowser, LoginFieldPolicy, RobotBrowser } from './page.js';
import { RobotSession, type DownloadedFile, type SessionOptions } from './session.js';

/** Avisos para o app mostrar ao usuário (notificação do sistema). Sem conteúdo do banco. */
export type RobotEvent =
  { type: 'login_needed'; timeoutMs: number; automatic: boolean } | { type: 'finished'; outcome: RunOutcome };

export interface RunOutcome {
  runId: string | null;
  status: AutomationRunStatus;
  reason: AutomationReason | null;
  filesDownloaded: number;
  filesImported: number;
}

export interface RunOptions {
  api: AutomationApi;
  trigger: AutomationTrigger;
  launchBrowser: LaunchBrowser;
  loginDetector: LoginDetector;
  notify?: (event: RobotEvent) => void;
  /** Se o Edge está instalado; falso ⇒ `browser_missing` sem tentar abrir. */
  browserAvailable?: () => boolean;
  bank?: BankPagesFactory;
  loginUrl?: string;
  /** Campos que o login automático pode preencher (só na tela de login). Sem isso, nada é digitado. */
  loginFields?: LoginFieldPolicy;
  allowedHosts?: readonly string[];
  forbiddenTerms?: readonly string[];
  loginTimeoutMs?: number;
  /** Onde criar a pasta temporária da execução (padrão: pasta temporária do sistema). */
  tempRoot?: string;
  session?: SessionOptions;
}

export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Status final de cada motivo de parada. */
export function statusForReason(reason: AutomationReason): AutomationRunStatus {
  switch (reason) {
    case 'login_timeout':
    case 'login_rejected':
    case 'layout_changed':
    case 'not_mapped':
      return 'needs_human';
    case 'forbidden_page':
    case 'host_not_allowed':
    case 'user_cancelled':
      return 'aborted';
    case 'download_failed':
    case 'upload_failed':
    case 'browser_missing':
      return 'failed';
  }
}

/** Paradas de segurança descartam tudo o que foi baixado, sem enviar. */
const DISCARD_ON: ReadonlySet<AutomationReason> = new Set(['forbidden_page', 'host_not_allowed']);

export function isPlanEmpty(plan: AutomationPlan): boolean {
  return plan.statements.length === 0 && (plan.accounts ?? []).length === 0 && plan.investments.length === 0;
}

function withTimeout<T>(work: Promise<T>, ms: number, reason: AutomationReason, signal: AbortController) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      signal.abort(new RobotStop(reason));
      reject(new RobotStop(reason));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Uma execução completa (seção 4.2): plano → (nada a fazer? encerra) → Edge visível → você faz o login
 * → page objects só leitura → fecha o navegador e apaga cookies → envia os arquivos → apaga tudo.
 * Nunca lança: o resultado vai para o servidor e volta como `RunOutcome`.
 */
export async function runAutomation(options: RunOptions): Promise<RunOutcome> {
  const { api } = options;
  const notify = options.notify ?? (() => undefined);
  const counts = { filesDownloaded: 0, filesImported: 0 };
  let position: InvestmentPositionUpload | null = null;
  let runId: string | null = null;

  const update = async (patch: AutomationRunUpdate) => {
    if (!runId) return;
    try {
      await api.updateRun(runId, { ...patch, ...counts });
    } catch {
      // Falha ao registrar um passo não interrompe a execução; o resultado final tenta de novo.
    }
  };
  let stopDetail: string | null = null;
  const finish = async (status: AutomationRunStatus, reason: AutomationReason | null) => {
    await update({ status, reason, step: reason ? stopDetail : null });
    const outcome: RunOutcome = { runId, status, reason, ...counts };
    notify({ type: 'finished', outcome });
    return outcome;
  };

  let plan: AutomationPlan;
  try {
    runId = await api.startRun(options.trigger);
    plan = await api.getPlan();
  } catch {
    return finish('failed', null);
  }
  if (isPlanEmpty(plan)) return finish('nothing_to_do', null);
  if (options.browserAvailable && !options.browserAvailable()) return finish('failed', 'browser_missing');

  const guard = new SafetyGuard({
    allowedHosts: options.allowedHosts ?? ITAU_ALLOWED_HOSTS,
    forbiddenTerms: options.forbiddenTerms ?? FORBIDDEN_TERMS,
  });
  const tempDir = await mkdtemp(join(options.tempRoot ?? tmpdir(), 'ped-grana-robo-'));
  const downloaded: DownloadedFile[] = [];
  let browser: RobotBrowser | null = null;
  let stopReason: AutomationReason | null = null;

  try {
    await update({ status: 'running', step: 'launch' });
    try {
      browser = await options.launchBrowser({ downloadsPath: tempDir, loginFields: options.loginFields });
    } catch {
      throw new RobotStop('browser_missing');
    }
    const page = browser.page;
    guard.watch(page);
    browser.onNewPage((other) => guard.watch(other));
    page.on('close', () => guard.stop('user_cancelled'));

    const loginUrl = options.loginUrl ?? ITAU_LOGIN_URL;
    guard.checkUrl(loginUrl);
    await guard.run(page.goto(loginUrl, { waitUntil: 'domcontentloaded' }));

    await update({ status: 'running', step: 'login_wait' });
    const loginTimeoutMs = options.loginTimeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
    const loginAbort = new AbortController();
    try {
      // A espera começa antes do aviso, para que a confirmação "já entrei" nunca se perca.
      const waiting = withTimeout(
        options.loginDetector.waitForLogin({
          page,
          signal: loginAbort.signal,
          input: browser.loginInput,
          progress: (step) => void update({ status: 'running', step }),
        }),
        loginTimeoutMs,
        'login_timeout',
        loginAbort,
      );
      waiting.catch(() => undefined); // quem decide é o `guard.run` abaixo
      notify({
        type: 'login_needed',
        timeoutMs: loginTimeoutMs,
        automatic: !!options.loginDetector.automatic && !!browser.loginInput,
      });
      await guard.run(waiting);
    } finally {
      if (!loginAbort.signal.aborted) loginAbort.abort(new Error('fim da espera'));
    }

    guard.enableContentChecks();
    await guard.run(guard.inspect(page));
    const bank = (options.bank ?? itauNotMapped)(new RobotSession(page, guard, tempDir, options.session));

    for (const account of plan.accounts ?? []) {
      await update({ status: 'running', step: 'account_statement' });
      const file = await guard.run(bank.downloadAccountStatement(account));
      if (file) {
        downloaded.push(file);
        counts.filesDownloaded++;
      }
    }
    // Finais dos cartões pulados (o servidor já os conhece; a tela mostra o nome do cartão).
    const skippedCards: string[] = [];
    for (const card of plan.statements) {
      await update({ status: 'running', step: 'statements' });
      let handles;
      try {
        handles = await guard.run(bank.listStatements(card));
      } catch (error) {
        // Cartão que não está no seletor do banco não trava os outros; no fim a execução pede você.
        if (!(error instanceof RobotStop) || error.detail !== CARD_NOT_FOUND || guard.reason) throw error;
        skippedCards.push(card.last4 && /^\d{4}$/.test(card.last4) ? card.last4 : 'x');
        continue;
      }
      for (const handle of handles) {
        await update({ status: 'running', step: 'download' });
        downloaded.push(await guard.run(bank.downloadStatement(handle)));
        counts.filesDownloaded++;
      }
    }
    if (skippedCards.length > 0) {
      stopReason = 'layout_changed';
      // Cabe no código de passo (até 40 caracteres): no máximo 4 finais, "cartao_nao_achado_8137_1234".
      stopDetail = `${CARD_NOT_FOUND}_${skippedCards.slice(0, 4).join('_')}`;
    }
    if (plan.investments.length > 0) {
      await update({ status: 'running', step: 'investments' });
      // Só em memória até o envio (depois de fechar o navegador); nunca vai para log.
      position = await guard.run(bank.readInvestments(plan.investments));
    }
  } catch (error) {
    stopReason = error instanceof RobotStop ? error.reason : (guard.reason ?? 'layout_changed');
    stopDetail = error instanceof RobotStop ? error.detail : null;
  } finally {
    // Fecha o navegador e apaga os cookies antes de qualquer envio.
    await browser?.close().catch(() => undefined);
  }

  try {
    if (stopReason && DISCARD_ON.has(stopReason))
      return await finish(statusForReason(stopReason), stopReason);
    let uploadFailed = false;
    if (downloaded.length > 0 || position) await update({ status: 'running', step: 'upload' });
    for (const file of downloaded) {
      try {
        const bytes = await readFile(file.path);
        const result = await api.uploadFile(file.fileName, bytes);
        // Só conta o que entrou de fato; o que ficou na caixa de entrada espera o usuário.
        if (result.outcome === 'committed') counts.filesImported++;
      } catch {
        uploadFailed = true;
      } finally {
        await rm(file.path, { force: true });
      }
    }
    if (position) {
      try {
        await api.uploadInvestments(position);
      } catch {
        uploadFailed = true;
      }
      position = null;
    }
    if (stopReason) return await finish(statusForReason(stopReason), stopReason);
    if (uploadFailed) return await finish('failed', 'upload_failed');
    return await finish('ok', null);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
