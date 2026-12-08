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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createHttpApi,
  findEdge,
  ITAU_ALLOWED_HOSTS,
  launchEdge,
  ManualConfirmLogin,
  runAutomation,
  runReconnaissance,
  type AutomationTrigger,
  type RobotEvent,
} from '@ped/automation';
import { IPC, isTrustedSender } from './ipc.js';
import { localDay, Scheduler } from './scheduler.js';
import { loadSettings, parseSchedule, parseServerUrl, saveSettings, type Settings } from './settings.js';
import { InsecureStorageError, TokenStore } from './token-store.js';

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
const login = new ManualConfirmLogin();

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
    notify(
      'Faça login no Itaú',
      `O Edge abriu na página do Itaú. Entre com sua senha e a confirmação no app; depois clique aqui ` +
        `(ou em "Já entrei no Itaú" na bandeja). Tempo limite: ${minutes} min.`,
      () => login.confirm(),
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
  const token = tokens.load();
  if (!token) {
    notify('PED Grana', 'Pareie este computador em Mais › Aparelhos antes de buscar as faturas.');
    return;
  }
  running = true;
  settings.lastRunDay = localDay(new Date());
  persist();
  updateTray();
  try {
    const outcome = await runAutomation({
      api: createHttpApi({ baseUrl: serverOrigin, token }),
      trigger,
      launchBrowser: launchEdge,
      loginDetector: login,
      browserAvailable: edgeFound,
      allowedHosts: allowedHosts(),
      notify: onRobotEvent,
    });
    settings.lastStatus = outcome.reason ? `${outcome.status}:${outcome.reason}` : outcome.status;
    persist();
  } finally {
    running = false;
    updateTray();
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
      { label: 'Buscar faturas agora', enabled: !busy, click: () => void startRun('manual') },
      { label: 'Já entrei no Itaú', enabled: login.waiting, click: () => login.confirm() },
      { type: 'separator' },
      { label: 'Modo reconhecimento (Itaú)', enabled: !busy, click: () => void startReconnaissance() },
      { type: 'separator' },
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
  handle(IPC.status, () => ({ running, lastStatus: settings.lastStatus, edgeFound: edgeFound() }));
}

app.on('second-instance', showWindow);

app.on('window-all-closed', () => {
  // Continua na bandeja.
});

app.on('before-quit', () => {
  quitting = true;
});

void app.whenReady().then(() => {
  settings = loadSettings(settingsFile());
  serverOrigin = parseServerUrl(process.env.PED_SERVER_URL) ?? settings.serverUrl;
  if (!serverOrigin) {
    dialog.showErrorBox(
      'PED Grana',
      `Defina o endereço do servidor (https) em PED_SERVER_URL ou em "serverUrl" de ${settingsFile()}.`,
    );
    app.quit();
    return;
  }
  tokens = new TokenStore(join(app.getPath('userData'), 'device-token.bin'), safeStorage);

  // A UI não pede câmera, microfone, localização etc.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  registerBridge();
  tray = new Tray(nativeImage.createFromDataURL(ICON));
  tray.on('double-click', showWindow);
  updateTray();
  createWindow();

  const scheduler = new Scheduler({
    now: () => new Date(),
    schedule: () => settings.schedule,
    lastRunDay: () => settings.lastRunDay,
    idleState: () => powerMonitor.getSystemIdleState(120),
    run: () => void startRun('schedule'),
  });
  scheduler.start();
  powerMonitor.on('unlock-screen', () => scheduler.tick(true));
  powerMonitor.on('resume', () => scheduler.tick());
});
