/**
 * App do computador (Fase 3, marco 3.1): bandeja, janela com a UI do servidor, ponte `PedDesktop`,
 * token do aparelho cifrado pelo sistema, agendador diário e o robô de faturas (`@ped/automation`).
 * Nada de conteúdo do banco passa por aqui: só códigos de status e motivo.
 */
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from 'electron';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createHttpApi,
  findEdge,
  ITAU_ALLOWED_HOSTS,
  ITAU_LOGIN_FIELDS,
  ItauLogin,
  itauPages,
  launchEdge,
  runAutomation,
  runReconnaissance,
  type AutomationTrigger,
  type RobotEvent,
} from '@ped/automation';
import { CredentialStore } from './credential-store.js';
import { openCredentialsWindow, registerCredentialChannels } from './credentials-window.js';
import { IPC, isTrustedSender } from './ipc.js';
import { localDay, Scheduler } from './scheduler.js';
import { loadSettings, parseSchedule, parseServerUrl, saveSettings, type Settings } from './settings.js';
import { InsecureStorageError, TokenStore } from './token-store.js';
import { checkForUpdate, markHealthy } from './updater.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAMElEQVR42mNgoDaQ7/L5jw9TpBmvIcRqxmoIqZoxDBk1YFgYQHFCokpSpkpmIgcAAL6LUACmdzmtAAAAAElFTkSuQmCC';

if (!app.requestSingleInstanceLock()) app.quit();

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
let settings: Settings;
let serverOrigin: string;
let tokens: TokenStore;
let tray: Tray | null = null;
let mainWindow: BrowserWindow | null = null;
let quitting = false;
let running = false;
let reconActive = false;
let credentials: CredentialStore | null = null;
/** Login do Itaú: automático se houver acesso guardado; 2FA e telas inesperadas sempre com você. */
const login = new ItauLogin({
  access: () => {
    if (settings.loginPaused) return null;
    try {
      return credentials?.load() ?? null;
    } catch {
      return null;
    }
  },
  onManualNeeded: () =>
    notify(
      'Termine o login no Edge',
      'O robô não conseguiu seguir sozinho (confirmação, iToken ou tela diferente). Termine no Edge; ' +
        'quando a página inicial do Itaú abrir, ele continua. Ou clique aqui depois de entrar.',
      () => login.manual.confirm(),
    ),
});

/**
 * package.json ao lado deste main.js: o do zip ou o da versão baixada pelo atualizador (o `boot.js` carrega uma
 * ou outra; `app.getVersion()` sempre diria a do zip). Traz a versão e o `pedServerUrl` gravado no pacote.
 */
const ownPackage: Record<string, unknown> = (() => {
  try {
    return JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
})();
const appVersion = typeof ownPackage.version === 'string' ? ownPackage.version : app.getVersion();
const updatesDir = () => join(app.getPath('userData'), 'updates');
/** Aberto pelo próprio atualizador: volta direto para a bandeja, sem janela. */
const startedByUpdate = process.argv.includes('--ped-updated');
/** Aberto pelo Windows ao entrar na conta (opção "Abrir com o Windows"): também só na bandeja. */
const HIDDEN_ARG = '--ped-hidden';
const startedHidden = startedByUpdate || process.argv.includes(HIDDEN_ARG);
let restartPending = false;
/** Pedido pelo menu "Buscar atualizações": reabre mesmo com a janela aberta. */
let restartForced = false;
let reinstallNoticeFor: string | null = null;

/** Endereço gravado no pacote por `scripts/build-desktop.sh` (campo `pedServerUrl` do package.json do app). */
function packagedServerUrl(): string | null {
  return parseServerUrl(ownPackage.pedServerUrl);
}

function persist(): void {
  saveSettings(settingsFile(), settings);
}

function notify(title: string, body: string, onClick?: () => void): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, silent: false });
  if (onClick) notification.on('click', onClick);
  notification.show();
}

function edgeFound(): boolean {
  return findEdge() !== null;
}

function allowedHosts(): string[] {
  return [...ITAU_ALLOWED_HOSTS, ...settings.extraAllowedHosts];
}

const RESULT_TEXT: Record<string, string> = {
  ok: 'Faturas atualizadas.',
  nothing_to_do: 'Nada para buscar hoje.',
  needs_human: 'A busca parou e precisa de você. Veja Mais › Automação.',
  aborted: 'A busca foi interrompida por segurança ou cancelada.',
  failed: 'A busca falhou. Veja Mais › Automação.',
};

function onRobotEvent(event: RobotEvent): void {
  if (event.type === 'login_needed') {
    const minutes = Math.round(event.timeoutMs / 60_000);
    if (event.automatic) {
      notify(
        'Entrando no Itaú',
        'O robô está entrando com o acesso guardado. Se o Itaú pedir confirmação no app ou iToken, ' +
          `faça no celular. Tempo limite: ${minutes} min.`,
      );
      updateTray();
      return;
    }
    notify(
      'Faça login no Itaú',
      `O Edge abriu na página do Itaú. Entre com sua senha e a confirmação no app; depois clique aqui ` +
        `(ou em "Já entrei no Itaú" na bandeja). Tempo limite: ${minutes} min.`,
      () => login.manual.confirm(),
    );
  } else {
    const { status, reason, filesImported } = event.outcome;
    const extra = status === 'ok' && filesImported > 0 ? ` ${filesImported} arquivo(s) enviados.` : '';
    // Sem conteúdo do banco: só o resultado e o código do motivo.
    notify('PED Grana', `${RESULT_TEXT[status] ?? status}${extra}${reason ? ` (${reason})` : ''}`);
  }
  updateTray();
}

async function startRun(trigger: AutomationTrigger): Promise<void> {
  if (running || reconActive) return;
  // Senha recusada: a busca diária não abre o banco sozinha até você salvar o acesso de novo.
  if (trigger === 'schedule' && settings.loginPaused) return;
  const token = tokens.load();
  if (!token) {
    notify('PED Grana', 'Pareie este computador em Mais › Aparelhos antes de buscar as faturas.');
    return;
  }
  running = true;
  const locked = powerMonitor.getSystemIdleState(120) === 'locked';
  settings.lastRunDay = localDay(new Date());
  persist();
  updateTray();
  try {
    const outcome = await runAutomation({
      api: createHttpApi({ baseUrl: serverOrigin, token }),
      trigger,
      launchBrowser: launchEdge,
      loginDetector: login,
      loginFields: ITAU_LOGIN_FIELDS,
      bank: itauPages,
      browserAvailable: edgeFound,
      allowedHosts: allowedHosts(),
      notify: onRobotEvent,
    });
    settings.lastStatus = outcome.reason ? `${outcome.status}:${outcome.reason}` : outcome.status;
    if (outcome.reason === 'login_rejected') {
      settings.loginPaused = true;
      notify(
        'Itaú recusou o acesso',
        'Senha incorreta ou acesso bloqueado: o robô parou e não tenta de novo. Resolva no Itaú e salve o ' +
          'acesso de novo em "Acesso ao Itaú…"; até lá, a busca diária fica parada.',
      );
    }
    // Ninguém na frente para confirmar no banco: deixa uma nova tentativa para quando você voltar.
    if (trigger === 'schedule' && locked && outcome.reason === 'login_timeout') {
      settings.needsPresenceDay = settings.lastRunDay;
      settings.lastRunDay = null;
    }
    persist();
  } finally {
    running = false;
    updateTray();
    restartIfIdle();
  }
}

async function deviceGet(path: string): Promise<Response> {
  const token = tokens.load();
  if (!token) throw new Error('sem pareamento');
  return fetch(`${serverOrigin}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120_000),
  });
}

let checkingUpdates = false;

/**
 * Procura versão nova no servidor; baixada e conferida, reabre quando o app estiver parado. `manual` (menu
 * "Buscar atualizações"): avisa o resultado e reabre já na versão nova, mesmo com a janela aberta (só
 * espera o robô terminar).
 */
/** 503 do servidor: cofre trancado depois de reiniciar; o token do aparelho só é conferido com ele aberto. */
class VaultLocked extends Error {}

async function checkUpdates(manual = false): Promise<void> {
  if (!tokens.load()) {
    if (manual) notify('PED Grana', 'Pareie este computador antes de buscar atualizações.');
    return;
  }
  if (checkingUpdates) return;
  checkingUpdates = true;
  updateTray();
  try {
    const result = await checkForUpdate({
      fetchManifest: async () => {
        const res = await deviceGet('/api/device/desktop/update');
        if (res.status === 404) return null;
        if (res.status === 503) throw new VaultLocked();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      },
      fetchFile: async (path) => {
        const res = await deviceGet(
          `/api/device/desktop/files/${path.split('/').map(encodeURIComponent).join('/')}`,
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      },
      currentDir: here,
      currentVersion: appVersion,
      electronVersion: process.versions.electron ?? '',
      updatesDir: updatesDir(),
    });
    if (result.kind === 'ready') {
      restartPending = true;
      if (manual) restartForced = true;
      if (manual && (running || reconActive))
        notify('PED Grana', `Versão ${result.version} baixada; o app reabre nela quando o robô terminar.`);
      restartIfIdle();
    } else if (result.kind === 'needs_reinstall' && (manual || reinstallNoticeFor !== result.version)) {
      reinstallNoticeFor = result.version;
      notify('PED Grana', `A versão ${result.version} pede reinstalar o app (baixe o zip de novo).`);
    } else if (result.kind === 'none' && manual) {
      notify('PED Grana', `Você já está na versão mais nova (${appVersion}).`);
    }
  } catch (error) {
    // Servidor fora do ar ou download interrompido: tenta de novo na próxima verificação.
    if (manual)
      notify(
        'PED Grana',
        error instanceof VaultLocked
          ? 'O servidor está trancado (reiniciou). Entre no PED Grana com sua senha e busque de novo.'
          : 'Não foi possível buscar atualizações agora. Tente de novo mais tarde.',
      );
  } finally {
    checkingUpdates = false;
    updateTray();
  }
}

/** Reabre na versão nova só com o robô parado e a janela fechada (para não interromper você). */
function restartIfIdle(): void {
  if (!restartPending || running || reconActive || (!restartForced && mainWindow?.isVisible())) return;
  restartPending = false;
  restartForced = false;
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--ped-updated'), '--ped-updated'] });
  app.exit(0);
}

/**
 * Atalho no Menu Iniciar com o AppUserModelID do app: sem ele o Windows mostra os avisos como "Electron".
 * Recriado a cada abertura (o caminho do exe pode ter mudado).
 */
function ensureStartMenuShortcut(): void {
  if (process.platform !== 'win32') return;
  try {
    const link = join(
      app.getPath('appData'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'PED Grana.lnk',
    );
    shell.writeShortcutLink(link, existsSync(link) ? 'replace' : 'create', {
      target: process.execPath,
      appUserModelId: 'PED Grana',
      description: 'PED Grana — faturas e extratos do banco',
    });
  } catch {
    // Sem atalho os avisos só saem com o nome "Electron".
  }
  removeStrayElectronShortcut();
}

/**
 * Tira o "Electron.lnk" que aponta para este exe: criado quando o exe ainda se chamava "Electron" por dentro
 * (até a 0.3.114), tem o mesmo AppUserModelID e faz o Menu Iniciar listar o app como "Electron". Só apaga
 * se o atalho apontar para este executável — atalhos de outros apps Electron ficam.
 */
function removeStrayElectronShortcut(): void {
  try {
    const link = join(
      app.getPath('appData'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'Electron.lnk',
    );
    if (!existsSync(link)) return;
    const { target } = shell.readShortcutLink(link);
    if (target.toLowerCase() === process.execPath.toLowerCase()) unlinkSync(link);
  } catch {
    // Fica só o nome errado no Menu Iniciar.
  }
}

/**
 * Registra (ou tira) a abertura junto com o Windows conforme `settings.openAtLogin`. Refeito a cada abertura,
 * como o atalho, porque o caminho do exe muda quando o zip é baixado de novo.
 */
function applyOpenAtLogin(): void {
  if (process.platform !== 'win32') return;
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.openAtLogin,
      path: process.execPath,
      args: [HIDDEN_ARG],
    });
  } catch {
    // Sem registro o app só não abre sozinho; a opção continua gravada.
  }
}

async function startReconnaissance(): Promise<void> {
  if (running || reconActive) return;
  if (!edgeFound()) {
    notify('PED Grana', 'Microsoft Edge não encontrado neste computador.');
    return;
  }
  reconActive = true;
  updateTray();
  notify(
    'Modo reconhecimento',
    'Navegue no Itaú até as faturas e os investimentos. Feche o Edge quando terminar; o arquivo fica em Documentos › PED Grana.',
  );
  try {
    const file = await runReconnaissance({
      launchBrowser: launchEdge,
      outDir: join(app.getPath('documents'), 'PED Grana'),
      allowedHosts: allowedHosts(),
    });
    notify('Reconhecimento salvo', 'Revise o arquivo antes de compartilhar. Clique para abrir a pasta.', () =>
      shell.showItemInFolder(file),
    );
  } catch {
    notify('PED Grana', 'Não foi possível abrir o Edge para o reconhecimento.');
  } finally {
    reconActive = false;
    updateTray();
  }
}

function showWindow(): void {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function updateTray(): void {
  if (!tray) return;
  const busy = running || reconActive;
  tray.setToolTip(running ? 'PED Grana — buscando faturas' : 'PED Grana');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir', click: showWindow },
      { label: 'Buscar no Itaú agora', enabled: !busy, click: () => void startRun('manual') },
      { label: 'Já entrei no Itaú', enabled: login.manual.waiting, click: () => login.manual.confirm() },
      { type: 'separator' },
      { label: 'Modo reconhecimento (Itaú)', enabled: !busy, click: () => void startReconnaissance() },
      {
        label: settings.loginPaused ? 'Acesso ao Itaú… (pausado: salve de novo)' : 'Acesso ao Itaú…',
        click: () => openCredentialsWindow({ preloadDir: here, icon: nativeImage.createFromDataURL(ICON) }),
      },
      { type: 'separator' },
      { label: `Versão ${appVersion}`, enabled: false },
      {
        label: checkingUpdates ? 'Buscando atualizações…' : 'Buscar atualizações',
        enabled: !checkingUpdates,
        click: () => void checkUpdates(true),
      },
      {
        label: 'Sair',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function isServerUrl(url: string): boolean {
  return isTrustedSender(url, serverOrigin);
}

function openExternal(url: string): void {
  try {
    if (new URL(url).protocol === 'https:') void shell.openExternal(url);
  } catch {
    // URL inválida: ignora
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    title: 'PED Grana',
    icon: nativeImage.createFromDataURL(ICON),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: [`--ped-origin=${serverOrigin}`],
    },
  });
  const contents = mainWindow.webContents;
  // A janela só navega no servidor; links de fora abrem no navegador padrão.
  contents.on('will-navigate', (event, url) => {
    if (isServerUrl(url)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    mainWindow?.hide();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(serverOrigin);
}

/** Registra um canal da ponte que só responde a páginas do servidor na janela principal. */
function handle(channel: string, handler: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const trusted =
      mainWindow !== null &&
      event.sender === mainWindow.webContents &&
      isTrustedSender(event.senderFrame?.url, serverOrigin);
    if (!trusted) throw new Error('origem não autorizada');
    return handler(...args);
  });
}

function registerBridge(): void {
  handle(IPC.isPaired, () => tokens.load() !== null);
  handle(IPC.pair, (token) => {
    try {
      tokens.save(token as string);
    } catch (error) {
      // Mensagem sem o token.
      throw new Error(
        error instanceof InsecureStorageError ? error.message : 'Não foi possível guardar o token.',
        { cause: error },
      );
    }
  });
  handle(IPC.unpair, () => tokens.clear());
  handle(IPC.runNow, () => {
    void startRun('manual');
  });
  handle(IPC.getSchedule, () => settings.schedule);
  handle(IPC.setSchedule, (value) => {
    const schedule = parseSchedule(value);
    if (!schedule) throw new Error('Agenda inválida.');
    settings.schedule = schedule;
    persist();
  });
  handle(IPC.getOpenAtLogin, () => settings.openAtLogin);
  handle(IPC.setOpenAtLogin, (value) => {
    if (typeof value !== 'boolean') throw new Error('Opção inválida.');
    settings.openAtLogin = value;
    persist();
    applyOpenAtLogin();
  });
  handle(IPC.status, () => ({ running, lastStatus: settings.lastStatus, edgeFound: edgeFound() }));
}

// No Windows, os avisos levam o nome do app só com um AppUserModelID próprio (senão aparecem como "Electron").
if (process.platform === 'win32') app.setAppUserModelId('PED Grana');
app.on('second-instance', showWindow);

app.on('window-all-closed', () => {
  // Continua na bandeja.
});

app.on('before-quit', () => {
  quitting = true;
});

void app.whenReady().then(() => {
  settings = loadSettings(settingsFile());
  serverOrigin =
    parseServerUrl(process.env.PED_SERVER_URL) ?? (settings.serverUrl || packagedServerUrl() || '');
  if (!serverOrigin) {
    dialog.showErrorBox(
      'PED Grana',
      `Defina o endereço do servidor (https) em PED_SERVER_URL ou em "serverUrl" de ${settingsFile()}.`,
    );
    app.quit();
    return;
  }
  tokens = new TokenStore(join(app.getPath('userData'), 'device-token.bin'), safeStorage);
  // Acesso ao Itaú (opcional): o robô digita agência e conta e clica a senha no teclado virtual.
  credentials = new CredentialStore(join(app.getPath('userData'), 'itau-access.bin'), safeStorage);
  registerCredentialChannels(credentials, () => {
    if (!settings.loginPaused) return;
    settings.loginPaused = false;
    persist();
    updateTray();
  });

  // A UI não pede câmera, microfone, localização etc.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  registerBridge();
  tray = new Tray(nativeImage.createFromDataURL(ICON));
  tray.on('double-click', showWindow);
  updateTray();
  if (!startedHidden) createWindow();
  applyOpenAtLogin();
  ensureStartMenuShortcut();
  markHealthy(updatesDir(), appVersion);
  setTimeout(() => void checkUpdates(), 30_000);
  setInterval(() => void checkUpdates(), 6 * 60 * 60 * 1000);
  setInterval(restartIfIdle, 5 * 60 * 1000);

  const scheduler = new Scheduler({
    now: () => new Date(),
    schedule: () => settings.schedule,
    lastRunDay: () => settings.lastRunDay,
    idleState: () => powerMonitor.getSystemIdleState(120),
    unattended: () => login.automatic && settings.needsPresenceDay !== localDay(new Date()),
    run: () => void startRun('schedule'),
  });
  scheduler.start();
  powerMonitor.on('unlock-screen', () => scheduler.tick(true));
  powerMonitor.on('resume', () => scheduler.tick());
});
