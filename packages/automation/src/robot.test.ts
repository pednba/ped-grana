import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser, type FakePage } from './__fixtures__/fake-page.js';
import type { AutomationApi } from './api.js';
import type { AutomationPlan, AutomationRunUpdate } from './contract.js';
import { RobotStop } from './guard.js';
import type { BankPages, StatementHandle } from './itau.js';
import { ManualConfirmLogin, type LoginDetector } from './login.js';
import { runAutomation, type RobotEvent, type RunOptions } from './robot.js';
import type { RobotSession } from './session.js';

const LOGIN = 'https://www.itau.com.br/';
const HOME = 'https://internetpf5.itau.com.br/router-app/home';

const emptyPlan: AutomationPlan = { statements: [], accounts: [], investments: [], institution: 'itau' };
const onePlan: AutomationPlan = {
  statements: [
    { cardId: 'c1', cardName: 'Cartão', last4: '1234', referenceMonth: '2026-12', reason: 'open_stale' },
  ],
  accounts: [],
  investments: [],
  institution: 'itau',
};

function fakeApi(plan: AutomationPlan) {
  const updates: AutomationRunUpdate[] = [];
  const uploads: { fileName: string; text: string }[] = [];
  const api: AutomationApi = {
    getPlan: async () => plan,
    startRun: async () => 'run-1',
    updateRun: async (_id, update) => {
      updates.push(update);
    },
    uploadFile: async (fileName, bytes) => {
      uploads.push({ fileName, text: Buffer.from(bytes).toString('utf8') });
      return { outcome: 'committed', batchId: 'b1' };
    },
    uploadInvestments: async () => ({ positionId: 'p1', accountsUpdated: 0, unlinked: 0 }),
  };
  return { api, updates, uploads, last: () => updates.at(-1) };
}

/** Login que "acontece" assim que o robô começa a esperar: a página vai para a área logada. */
function loginLandingOn(page: FakePage, url = HOME, headings: string[] = ['Olá']): LoginDetector {
  return {
    async waitForLogin() {
      page.navigate({ url, elements: headings.map((name) => ({ role: 'heading', name, level: 1 })) });
    },
  };
}

/** Banco de mentira mapeado: uma fatura por cartão, baixada por um botão. */
function mappedBank(session: RobotSession): BankPages {
  return {
    async listStatements(card) {
      return [{ cardId: card.cardId, referenceMonth: card.referenceMonth, format: 'xlsx' }];
    },
    async downloadStatement(_handle: StatementHandle) {
      return session.download({ role: 'button', name: 'Exportar fatura' });
    },
    async downloadAccountStatement() {
      return null;
    },
    async readInvestments() {
      return null;
    },
  };
}

let tempRoot: string;
beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'ped-robo-teste-'));
});
afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

function options(
  overrides: Partial<RunOptions> & Pick<RunOptions, 'api' | 'launchBrowser' | 'loginDetector'>,
) {
  return { trigger: 'manual' as const, tempRoot, loginTimeoutMs: 2_000, ...overrides };
}

describe('runAutomation', () => {
  it('plano vazio: registra nothing_to_do sem abrir o navegador', async () => {
    const { api, last } = fakeApi(emptyPlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({ api, launchBrowser: browser.launch, loginDetector: new ManualConfirmLogin() }),
    );
    expect(outcome.status).toBe('nothing_to_do');
    expect(last()).toMatchObject({ status: 'nothing_to_do' });
    expect(browser.launched).toBe(0);
    expect(await readdir(tempRoot)).toEqual([]);
  });

  it('sem Edge: browser_missing sem tentar abrir', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: new ManualConfirmLogin(),
        browserAvailable: () => false,
      }),
    );
    expect(outcome).toMatchObject({ status: 'failed', reason: 'browser_missing' });
    expect(browser.launched).toBe(0);
  });

  it('login não feito a tempo: needs_human com login_timeout, avisando antes', async () => {
    const { api, last } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const events: RobotEvent[] = [];
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: new ManualConfirmLogin(),
        loginTimeoutMs: 30,
        notify: (e) => events.push(e),
      }),
    );
    expect(outcome).toMatchObject({ status: 'needs_human', reason: 'login_timeout' });
    expect(last()).toMatchObject({ status: 'needs_human', reason: 'login_timeout' });
    expect(events.map((e) => e.type)).toEqual(['login_needed', 'finished']);
    expect(browser.page.visited[0]).toBe(LOGIN);
    expect(browser.closed).toBe(1);
  });

  it('login confirmado pelo usuário segue para os page objects (Itaú ainda não mapeado)', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const login = new ManualConfirmLogin();
    const run = runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: login,
        notify: (e) => {
          if (e.type === 'login_needed') setTimeout(() => login.confirm(), 5);
        },
      }),
    );
    expect(await run).toMatchObject({ status: 'needs_human', reason: 'not_mapped' });
  });

  it('host fora da lista durante o login: aborta com host_not_allowed', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: loginLandingOn(browser.page, 'https://itau-seguro.example/home'),
      }),
    );
    expect(outcome).toMatchObject({ status: 'aborted', reason: 'host_not_allowed' });
    expect(browser.closed).toBe(1);
  });

  it('tela com termo proibido depois do login: aborta com forbidden_page e não envia nada', async () => {
    const { api, uploads } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: loginLandingOn(browser.page, HOME, ['Transferência entre contas']),
        bank: mappedBank,
      }),
    );
    expect(outcome).toMatchObject({ status: 'aborted', reason: 'forbidden_page' });
    expect(uploads).toEqual([]);
  });

  it('não clica em elemento com nome proibido', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    let clicked = false;
    browser.page.routes.set(LOGIN, {
      url: LOGIN,
      elements: [{ role: 'button', name: 'Pagar fatura', onClick: () => (clicked = true) }],
    });
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: { waitForLogin: async () => undefined },
        bank: (session) => ({
          ...mappedBank(session),
          async listStatements() {
            await session.click({ role: 'button', name: /fatura/ });
            return [];
          },
        }),
      }),
    );
    expect(outcome).toMatchObject({ status: 'aborted', reason: 'forbidden_page' });
    expect(clicked).toBe(false);
  });

  it('baixa, fecha o navegador, envia e apaga a pasta temporária', async () => {
    const { api, uploads, last } = fakeApi(onePlan);
    const browser = fakeBrowser();
    browser.page.routes.set(LOGIN, {
      url: LOGIN,
      elements: [
        { role: 'button', name: 'Exportar fatura', download: { fileName: 'Fatura.xls', content: 'x' } },
      ],
    });
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: { waitForLogin: async () => undefined },
        bank: mappedBank,
      }),
    );
    expect(outcome).toMatchObject({ status: 'ok', filesDownloaded: 1, filesImported: 1 });
    expect(last()).toMatchObject({ status: 'ok', filesDownloaded: 1, filesImported: 1 });
    expect(uploads).toEqual([{ fileName: 'Fatura.xls', text: 'x' }]);
    expect(browser.closed).toBe(1);
    expect(browser.downloadsPath?.startsWith(tempRoot)).toBe(true);
    expect(await readdir(tempRoot)).toEqual([]);
  });

  it('apaga a pasta temporária também quando a execução falha', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: { waitForLogin: async () => undefined },
        bank: () => ({
          listStatements: async () => {
            throw new RobotStop('layout_changed');
          },
          downloadStatement: async () => {
            throw new Error('não chega aqui');
          },
          downloadAccountStatement: async () => null,
          readInvestments: async () => null,
        }),
      }),
    );
    expect(outcome).toMatchObject({ status: 'needs_human', reason: 'layout_changed' });
    expect(await readdir(tempRoot)).toEqual([]);
  });

  it('fechar o Edge durante o login conta como user_cancelled', async () => {
    const { api } = fakeApi(onePlan);
    const browser = fakeBrowser();
    const outcome = await runAutomation(
      options({
        api,
        launchBrowser: browser.launch,
        loginDetector: new ManualConfirmLogin(),
        notify: (e) => {
          if (e.type === 'login_needed') setTimeout(() => browser.page.close(), 5);
        },
      }),
    );
    expect(outcome).toMatchObject({ status: 'aborted', reason: 'user_cancelled' });
  });
});
