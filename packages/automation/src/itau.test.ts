import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakePage, fakeBrowser, type FakeElement, type FakeScreen } from './__fixtures__/fake-page.js';
import type { AutomationApi } from './api.js';
import type { AutomationPlan, AutomationRunUpdate } from './contract.js';
import { cardNameOption, cardOption, itauPages } from './itau.js';
import { ITAU_LOGIN_FIELDS, ItauLogin } from './itau-login.js';
import type { LoginDetector } from './login.js';
import { runAutomation } from './robot.js';

const LOGIN = 'https://www.itau.com.br/';
const LOGGED = 'https://internetpf6.itau.com.br/router-app/router';
const KEYS = ['1 ou 5', '2 ou 8', '3 ou 0', '4 ou 9', '6 ou 7'];

function homeScreen(extra: FakeElement[] = []): FakeScreen {
  return {
    url: LOGGED,
    elements: [
      { role: 'heading', name: 'Esta é sua página inicial', level: 1 },
      { role: 'heading', name: 'pagamentos', level: 2 },
      { role: 'button', name: 'Saldo e Extrato da Conta' },
      ...extra,
    ],
  };
}

/** Home pública → teclado virtual → área logada, registrando as teclas clicadas. */
function itauLoginSite(page: FakePage, expectedKeys: string[]) {
  const pressed: string[] = [];
  const keyboard: FakeScreen = {
    url: LOGGED,
    elements: [
      { role: 'heading', name: 'Teclado virtual', level: 2 },
      ...KEYS.map((name): FakeElement => ({ role: 'button', name, onClick: () => pressed.push(name) })),
      { role: 'button', name: 'apagar todo o campo de senha de acesso', onClick: () => pressed.splice(0) },
      {
        role: 'button',
        name: 'acessar',
        onClick: (p) => {
          if (pressed.join('|') === expectedKeys.join('|')) p.navigate(homeScreen());
        },
      },
    ],
  };
  // Como na 1ª sessão real: agência e conta só aparecem depois do aviso de cookies.
  const fields: FakeScreen = {
    url: LOGIN,
    elements: [
      { role: 'textbox', name: 'Agência' },
      { role: 'textbox', name: 'Conta' },
      { role: 'button', name: 'Acessar', onClick: (p) => p.navigate(keyboard) },
    ],
  };
  page.routes.set(LOGIN, {
    url: LOGIN,
    elements: [
      { role: 'button', name: 'Aceitar todos' },
      { role: 'button', name: 'Rejeitar não essenciais', onClick: (p) => p.navigate(fields) },
    ],
  });
  return Object.assign(pressed, { fields, keyboard });
}

const sendButton = (screen: FakeScreen) => screen.elements!.find((e) => e.name === 'acessar')!;

const ACCESS = { agency: '0123', account: '456789', password: '135790' };
const EXPECTED = ['1 ou 5', '3 ou 0', '1 ou 5', '6 ou 7', '4 ou 9', '3 ou 0'];

async function openLogin(page: FakePage) {
  const browser = fakeBrowser(page);
  const opened = await browser.launch({ downloadsPath: '/nao-usado', loginFields: ITAU_LOGIN_FIELDS });
  await page.goto(LOGIN);
  return { browser, input: opened.loginInput };
}

describe('login do Itaú', () => {
  it('preenche agência e conta na home, clica a senha no teclado virtual e reconhece a área logada', async () => {
    const page = new FakePage();
    const pressed = itauLoginSite(page, EXPECTED);
    const { browser, input } = await openLogin(page);
    const login = new ItauLogin({ access: () => ACCESS, pollMs: 5, keyPauseMs: 0 });
    expect(login.automatic).toBe(true);
    await login.waitForLogin({ page, signal: new AbortController().signal, input });
    expect(browser.fills).toEqual([
      { field: 'Agência', value: '0123' },
      { field: 'Conta', value: '456789' },
    ]);
    expect([...pressed]).toEqual(EXPECTED);
  });

  it('tela inesperada depois de "Acessar" (iToken, captcha…): para de agir, avisa e espera você', async () => {
    const page = new FakePage();
    const site = itauLoginSite(page, EXPECTED);
    site.fields.elements![2]!.onClick = (p) =>
      p.navigate({ url: LOGGED, elements: [{ role: 'heading', name: 'Confirme no app', level: 1 }] });
    const { input } = await openLogin(page);
    let warned = 0;
    const login = new ItauLogin({
      access: () => ACCESS,
      onManualNeeded: () => warned++,
      pollMs: 5,
      stepTimeoutMs: 10,
    });
    const steps: string[] = [];
    const done = login.waitForLogin({
      page,
      signal: new AbortController().signal,
      input,
      progress: (step) => steps.push(step),
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(warned).toBe(1);
    // A etapa em que parou vai para o servidor como código fixo, sem nada do que foi digitado.
    expect(steps).toEqual([
      'login_home',
      'login_cookies',
      'login_home',
      'login_campos',
      'login_acessar',
      'login_teclado',
      'login_teclado_falhou_tempo',
    ]);
    expect(steps.join()).not.toMatch(/\d{4}/);
    expect(login.manual.waiting).toBe(true);
    login.manual.confirm();
    await expect(done).resolves.toBeUndefined();
  });

  it('senha recusada ou bloqueada: para na hora com login_rejected, sem tentar de novo', async () => {
    const page = new FakePage();
    const pressed = itauLoginSite(page, EXPECTED);
    let sent = 0;
    sendButton(pressed.keyboard).onClick = (p) => {
      sent++;
      p.navigate({
        url: `${LOGGED}#30horas`,
        elements: [{ role: 'heading', name: 'Sua senha de acesso foi bloqueada', level: 1 }],
      });
    };
    const { input } = await openLogin(page);
    let warned = 0;
    const login = new ItauLogin({
      access: () => ACCESS,
      onManualNeeded: () => warned++,
      pollMs: 5,
      keyPauseMs: 0,
    });
    const done = login.waitForLogin({ page, signal: new AbortController().signal, input });
    await expect(done).rejects.toMatchObject({ name: 'RobotStop', reason: 'login_rejected' });
    expect(sent).toBe(1);
    expect(warned).toBe(0);
  });

  it('home pública com links de ajuda sobre senha bloqueada não conta como recusa', async () => {
    const page = new FakePage();
    page.routes.set(LOGIN, {
      url: LOGIN,
      elements: [{ role: 'link', name: 'Senha bloqueada? Saiba como desbloquear' }],
    });
    await page.goto(LOGIN);
    const login = new ItauLogin({ access: () => null, pollMs: 5 });
    const done = login.waitForLogin({ page, signal: new AbortController().signal });
    await new Promise((r) => setTimeout(r, 30));
    page.navigate(homeScreen());
    await expect(done).resolves.toBeUndefined();
  });

  it('sem acesso guardado não digita nada e segue quando você chega na área logada', async () => {
    const page = new FakePage();
    itauLoginSite(page, EXPECTED);
    const { browser, input } = await openLogin(page);
    const login = new ItauLogin({ access: () => null, pollMs: 5 });
    expect(login.automatic).toBe(false);
    const done = login.waitForLogin({ page, signal: new AbortController().signal, input });
    setTimeout(() => page.navigate(homeScreen()), 20);
    await done;
    expect(browser.fills).toEqual([]);
  });

  it('a digitação só vale nos campos da política e na tela de login', async () => {
    const page = new FakePage();
    itauLoginSite(page, EXPECTED);
    const { input } = await openLogin(page);
    await expect(input!.fill('Senha', '1')).rejects.toThrow();
    page.navigate(homeScreen([{ role: 'textbox', name: 'Agência' }]));
    await expect(input!.fill('Agência', '0123')).rejects.toThrow(/tela de login/);
  });

  it('teclado virtual fora do padrão (dígito em duas teclas): não clica nada da senha e chama você', async () => {
    const page = new FakePage();
    const site = itauLoginSite(page, EXPECTED);
    site.keyboard.elements!.push({ role: 'button', name: '1 ou 8' });
    const { input } = await openLogin(page);
    let warned = 0;
    const steps: string[] = [];
    const login = new ItauLogin({
      access: () => ACCESS,
      onManualNeeded: () => warned++,
      pollMs: 5,
      keyPauseMs: 0,
    });
    const done = login.waitForLogin({
      page,
      signal: new AbortController().signal,
      input,
      progress: (step) => steps.push(step),
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(warned).toBe(1);
    expect(steps.at(-1)).toBe('login_senha_falhou_teclas6com2');
    expect([...site]).toEqual([]);
    login.manual.confirm();
    await done;
  });
});

describe('faturas do Itaú', () => {
  let tempRoot: string;
  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ped-itau-teste-'));
  });
  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  /** Tela "consulta de fatura": cartão escolhido e meses para trás definem o arquivo baixado. */
  function statementSite(page: FakePage, nativeSelect: boolean) {
    const state = { card: 'nenhum', back: 0, tab: '' };
    const cards = ['Visa Infinite final 1234', 'Mastercard final 9876'];
    const pick = (label: string) => {
      state.card = label.slice(-4);
    };
    const options: FakeElement[] = cards.map((name) => ({ role: 'option', name, onClick: () => pick(name) }));
    const statement: FakeScreen = {
      url: LOGGED,
      elements: [
        { role: 'heading', name: 'consulta de fatura', level: 1 },
        {
          role: 'combobox',
          name: 'Selecionar cartão',
          ...(nativeSelect
            ? { selectLabels: cards, onSelect: (_p, label) => pick(label) }
            : { onClick: () => statement.elements!.push(...options) }),
        },
        ...(nativeSelect ? options : []),
        { role: 'button', name: 'mês anterior', onClick: () => state.back++ },
        { role: 'button', name: 'próximo mês', onClick: () => state.back-- },
        { role: 'tab', name: 'Tudo', onClick: () => (state.tab = 'tudo') },
        {
          role: 'button',
          name: 'salvar planilha',
          download: {
            get fileName() {
              return `Fatura-${state.card}-${state.back}-${state.tab}.xlsx`;
            },
            content: 'planilha',
          },
        },
      ],
    };
    const home = homeScreen([
      {
        role: 'button',
        name: 'Cartões',
        onClick: (p) =>
          p.screen.elements!.push({
            role: 'button',
            name: 'ver faturas',
            onClick: (q) => q.navigate(statement),
          }),
      },
    ]);
    const login: LoginDetector = {
      async waitForLogin() {
        page.navigate(home);
      },
    };
    return { login, state };
  }

  function fakeApi(plan: AutomationPlan) {
    const updates: AutomationRunUpdate[] = [];
    const uploads: string[] = [];
    const api: AutomationApi = {
      getPlan: async () => plan,
      startRun: async () => 'run-1',
      updateRun: async (_id, update) => {
        updates.push(update);
      },
      uploadFile: async (fileName) => {
        uploads.push(fileName);
        return { outcome: 'committed', batchId: 'b' };
      },
      uploadInvestments: async () => ({ positionId: 'p', accountsUpdated: 0, unlinked: 0 }),
    };
    return { api, updates, uploads };
  }

  const plan: AutomationPlan = {
    institution: 'itau',
    accounts: [],
    investments: [],
    statements: [
      { cardId: 'c1', cardName: 'Visa', last4: '1234', referenceMonth: '2026-12', reason: 'open_stale' },
      { cardId: 'c1', cardName: 'Visa', last4: '1234', referenceMonth: '2026-11', reason: 'closed_missing' },
      { cardId: 'c2', cardName: 'Master', last4: '9876', referenceMonth: '2026-12', reason: 'open_stale' },
    ],
  };

  for (const nativeSelect of [true, false]) {
    it(`baixa a fatura que abre e a do mês anterior de cada cartão (${nativeSelect ? 'select nativo' : 'lista em script'})`, async () => {
      const page = new FakePage();
      const { login } = statementSite(page, nativeSelect);
      const { api, updates, uploads } = fakeApi(plan);
      const outcome = await runAutomation({
        api,
        trigger: 'manual',
        launchBrowser: fakeBrowser(page).launch,
        loginDetector: login,
        bank: itauPages,
        tempRoot,
        loginTimeoutMs: 2_000,
        session: { pauseScale: 0, actionTimeoutMs: 50 },
      });
      expect(outcome).toMatchObject({ status: 'ok', reason: null, filesDownloaded: 4, filesImported: 4 });
      expect(uploads).toEqual([
        'Fatura-1234-0-tudo.xlsx',
        'Fatura-1234-1-tudo.xlsx',
        'Fatura-9876-0-tudo.xlsx',
        'Fatura-9876-1-tudo.xlsx',
      ]);
      expect(updates.at(-1)).toMatchObject({ status: 'ok' });
    });
  }

  it('cartão que não está no seletor: pula, baixa os outros e no fim pede você', async () => {
    const page = new FakePage();
    const { login } = statementSite(page, true);
    const { api, updates, uploads } = fakeApi({
      ...plan,
      statements: [
        { ...plan.statements[0]!, cardId: 'c9', cardName: 'Amex Gold', last4: '5555' },
        plan.statements[2]!,
      ],
    });
    const outcome = await runAutomation({
      api,
      trigger: 'manual',
      launchBrowser: fakeBrowser(page).launch,
      loginDetector: login,
      bank: itauPages,
      tempRoot,
      loginTimeoutMs: 2_000,
      session: { pauseScale: 0, actionTimeoutMs: 50 },
    });
    expect(outcome).toMatchObject({ status: 'needs_human', reason: 'layout_changed', filesImported: 2 });
    expect(uploads).toEqual(['Fatura-9876-0-tudo.xlsx', 'Fatura-9876-1-tudo.xlsx']);
    // O servidor fica sabendo o final do cartão que ficou de fora (nada da página do banco).
    expect(updates.at(-1)).toMatchObject({ status: 'needs_human', step: 'cartao_nao_achado_5555' });
  });

  it('4 dígitos do app de um cartão virtual: acha o cartão pelo nome', async () => {
    const page = new FakePage();
    const { login } = statementSite(page, false);
    const { api, uploads } = fakeApi({
      ...plan,
      investments: [],
      statements: [{ ...plan.statements[2]!, cardName: 'Itaú Personnalité Mastercard', last4: '4321' }],
    });
    const outcome = await runAutomation({
      api,
      trigger: 'manual',
      launchBrowser: fakeBrowser(page).launch,
      loginDetector: login,
      bank: itauPages,
      tempRoot,
      loginTimeoutMs: 2_000,
      session: { pauseScale: 0, actionTimeoutMs: 50 },
    });
    expect(outcome).toMatchObject({ status: 'ok' });
    expect(uploads).toEqual(['Fatura-9876-0-tudo.xlsx', 'Fatura-9876-1-tudo.xlsx']);
  });

  it('extrato da conta: maior período "últimos N dias" em OFX, uma vez por login, e depois as faturas', async () => {
    const page = new FakePage();
    const { login } = statementSite(page, true);
    const state = { days: '' };
    const home = () => page.screen;
    let homeScreenRef: FakeScreen | null = null;
    const extract: FakeScreen = {
      url: LOGGED,
      elements: [
        { role: 'heading', name: 'extrato', level: 1 },
        { role: 'link', name: 'Home', onClick: (p) => p.navigate(homeScreenRef!) },
        {
          role: 'button',
          name: 'selecione o período últimos 7 dias',
          onClick: () =>
            extract.elements!.push(
              ...['últimos 7 dias', 'últimos 90 dias', 'últimos 30 dias', 'mês completo (desde 01/12)'].map(
                (name): FakeElement => ({ role: 'option', name, onClick: () => (state.days = name) }),
              ),
            ),
        },
        {
          role: 'button',
          name: 'salvar como',
          onClick: () =>
            extract.elements!.push({
              role: 'button',
              name: 'salvar em OFX',
              download: {
                get fileName() {
                  return `Extrato-${state.days.replace(/\D/g, '')}.ofx`;
                },
                content: 'ofx',
              },
            }),
        },
      ],
    };
    const wait = login.waitForLogin.bind(login);
    login.waitForLogin = async (ctx) => {
      await wait(ctx);
      homeScreenRef = home();
      homeScreenRef.elements!.push({
        role: 'button',
        name: 'ver extrato',
        onClick: (p) => p.navigate(extract),
      });
    };
    const accounts = [
      { accountId: 'a1', accountName: 'Corrente' },
      { accountId: 'a2', accountName: 'Corrente 2' },
    ];
    const { api, updates, uploads } = fakeApi({ ...plan, accounts, statements: plan.statements.slice(0, 1) });
    const outcome = await runAutomation({
      api,
      trigger: 'manual',
      launchBrowser: fakeBrowser(page).launch,
      loginDetector: login,
      bank: itauPages,
      tempRoot,
      loginTimeoutMs: 2_000,
      session: { pauseScale: 0, actionTimeoutMs: 50 },
    });
    expect(outcome).toMatchObject({ status: 'ok', filesDownloaded: 3, filesImported: 3 });
    expect(uploads).toEqual(['Extrato-90.ofx', 'Fatura-1234-0-tudo.xlsx', 'Fatura-1234-1-tudo.xlsx']);
    expect(updates.map((u) => u.step)).toContain('account_statement');
  });

  it('final principal fora do seletor: acha pelo final de outro plástico do cartão', async () => {
    const page = new FakePage();
    const { login } = statementSite(page, true);
    const { api, uploads } = fakeApi({
      ...plan,
      investments: [],
      statements: [{ ...plan.statements[2]!, cardName: 'Amex', last4: '4321', otherLast4: ['9876'] }],
    });
    const outcome = await runAutomation({
      api,
      trigger: 'manual',
      launchBrowser: fakeBrowser(page).launch,
      loginDetector: login,
      bank: itauPages,
      tempRoot,
      loginTimeoutMs: 2_000,
      session: { pauseScale: 0, actionTimeoutMs: 50 },
    });
    expect(outcome).toMatchObject({ status: 'ok' });
    expect(uploads).toEqual(['Fatura-9876-0-tudo.xlsx', 'Fatura-9876-1-tudo.xlsx']);
  });

  it('4 últimos dígitos casam como número inteiro', () => {
    expect(cardOption('1234').test('Visa final 1234')).toBe(true);
    expect(cardOption('1234').test('Visa final 91234')).toBe(false);
  });

  it('nome do cartão: só as palavras que distinguem, sem caixa nem acento', () => {
    const re = cardNameOption('Personnalité Mult Black Mastercard')!;
    expect(re.test('MULT BLACK MASTERCARD final 1111')).toBe(true);
    expect(re.test('Black Visa final 2222')).toBe(false);
    expect(cardNameOption('Cartão Itaú')).toBeNull();
  });
});

describe('investimentos do Itaú', () => {
  let tempRoot: string;
  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ped-itau-inv-'));
  });
  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  // Dados inventados. Previdência já vem aberta e completa: não é clicada (clicar a fecharia).
  const FUNDOS = [
    { role: 'row', name: 'Fundo Exemplo DI\t-\nNenhum valor\t800,00\tresgatar\taplicar' },
  ] as const;
  const PREV = [
    { role: 'row', name: 'Prev Exemplo Pgbl\tR$ 5,00\n0,5%\t1.000,10\tresgatar\taplicar' },
    { role: 'row', name: 'Prev Exemplo Vgbl\tR$ 2,00\n0,2%\t199,90\tresgatar\taplicar' },
  ] as const;

  function investmentSite(page: FakePage, prevValue = '199,90') {
    const prev = PREV.map((r) => ({ ...r, name: r.name.replace('199,90', prevValue) }));
    const rows: FakeElement[] = [];
    const open = { fundos: false, prev: true };
    const render = () => {
      rows.splice(
        0,
        rows.length,
        { role: 'row', name: 'tipo de investimento\trendimento\tdistribuição\tvalor investido\topções' },
        { role: 'row', name: 'Fundos de Investimento\tR$ 1,00\t40,00%\tR$ 800,00\t' },
        ...(open.fundos ? FUNDOS : []),
        { role: 'row', name: 'Previdência\tR$ 7,00\t60,00%\tR$ 1.200,00\t' },
        ...(open.prev ? prev : []),
        { role: 'row', name: 'Ações\t-Nenhum valor\t-Nenhum valor\tcomprar' },
        { role: 'row', name: 'total investido\tR$ 2.000,00\t' },
      );
      positions.elements = [...buttons, ...rows];
    };
    const clicks: string[] = [];
    const toggle = (key: 'fundos' | 'prev', name: string) => () => {
      clicks.push(name);
      open[key] = !open[key];
      render();
    };
    const buttons: FakeElement[] = [
      { role: 'heading', name: 'investimentos', level: 1 },
      { role: 'button', name: 'Posição consolidada' },
      { role: 'button', name: 'Fundos de Investimento', onClick: toggle('fundos', 'Fundos de Investimento') },
      { role: 'button', name: 'Previdência', onClick: toggle('prev', 'Previdência') },
    ];
    const positions: FakeScreen = { url: LOGGED, elements: [] };
    render();
    const home = homeScreen([
      {
        role: 'button',
        name: 'Investimentos',
        onClick: (p) =>
          p.screen.elements!.push({
            role: 'button',
            name: 'ver investimentos',
            onClick: (q) => q.navigate(positions),
          }),
      },
    ]);
    const login: LoginDetector = {
      async waitForLogin() {
        page.navigate(home);
      },
    };
    return { login, clicks };
  }

  const plan: AutomationPlan = {
    institution: 'itau',
    accounts: [],
    statements: [],
    investments: [{ accountId: 'i1', accountName: 'Previdência' }],
  };

  async function run(page: FakePage, login: LoginDetector) {
    const sent: unknown[] = [];
    const updates: AutomationRunUpdate[] = [];
    const api: AutomationApi = {
      getPlan: async () => plan,
      startRun: async () => 'run-1',
      updateRun: async (_id, update) => {
        updates.push(update);
      },
      uploadFile: async () => ({ outcome: 'committed', batchId: 'b' }),
      uploadInvestments: async (position) => {
        sent.push(position);
        return { positionId: 'p', accountsUpdated: 1, unlinked: 0 };
      },
    };
    const outcome = await runAutomation({
      api,
      trigger: 'manual',
      launchBrowser: fakeBrowser(page).launch,
      loginDetector: login,
      bank: itauPages,
      tempRoot,
      loginTimeoutMs: 2_000,
      session: { pauseScale: 0, actionTimeoutMs: 50 },
    });
    return { outcome, sent, updates };
  }

  it('abre a posição consolidada, abre os tipos com valor e envia as aplicações conferidas', async () => {
    const page = new FakePage();
    const { login, clicks } = investmentSite(page);
    const { outcome, sent } = await run(page, login);
    expect(outcome).toMatchObject({ status: 'ok', reason: null });
    expect(clicks).toEqual(['Fundos de Investimento']);
    expect(sent).toEqual([
      {
        institution: 'itau',
        totalCents: 200000,
        positions: [
          { group: 'Fundos de Investimento', product: 'Fundo Exemplo DI', cents: 80000 },
          { group: 'Previdência', product: 'Prev Exemplo Pgbl', cents: 100010 },
          { group: 'Previdência', product: 'Prev Exemplo Vgbl', cents: 19990 },
        ],
      },
    ]);
  });

  it('soma que não confere: para com layout_changed e não envia nada', async () => {
    const page = new FakePage();
    const { login } = investmentSite(page, '199,91');
    const { outcome, sent } = await run(page, login);
    expect(outcome).toMatchObject({ status: 'needs_human', reason: 'layout_changed' });
    expect(sent).toEqual([]);
  });
});
