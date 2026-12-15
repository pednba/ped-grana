/**
 * Janela local "Acesso ao Itaú": página fixa (data: URL) sem nenhum script e com CSP que bloqueia tudo
 * além do estilo embutido; o formulário é ligado pelo preload `credentials-preload.cjs`. Não navega, não
 * abre janelas e pede ao sistema para não aparecer em captura de tela.
 */
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { CredentialError, type CredentialStore } from './credential-store.js';
import { InsecureStorageError } from './token-store.js';

export const CRED_IPC = {
  status: 'ped:cred:status',
  save: 'ped:cred:save',
  clear: 'ped:cred:clear',
} as const;

export const CREDENTIALS_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'";

export function credentialsHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CREDENTIALS_CSP}">
<title>Acesso ao Itaú</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 0; padding: 20px 24px; background: #0d1512; color: #e6efe9; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { color: #a9b8b0; line-height: 1.45; margin: 0 0 12px; }
  label { display: block; margin: 10px 0 4px; }
  input { box-sizing: border-box; width: 100%; padding: 8px 10px; font-size: 15px; border-radius: 8px;
    border: 1px solid #34453d; background: #16211d; color: inherit; }
  .row { display: flex; gap: 12px; } .row > div { flex: 1; }
  button { margin-top: 16px; padding: 9px 16px; border-radius: 8px; border: 0; font-size: 14px; cursor: pointer; }
  .primary { background: #3dbf95; color: #06120d; font-weight: 600; }
  .secondary { background: transparent; color: #e98b8b; border: 1px solid #5a3434; margin-left: 8px; }
  #current { color: #e6efe9; } #message { min-height: 1.4em; margin-top: 12px; color: #f2c46d; }
</style></head>
<body>
  <h1>Acesso ao Itaú</h1>
  <p>Com o acesso guardado, o robô entra sozinho. Ele fica só neste computador, cifrado pelo Windows para o seu
    usuário, e nunca vai para o servidor. Se o Itaú pedir iToken ou autorizar o aparelho, o robô para e avisa você.</p>
  <p id="current"></p>
  <form id="form" autocomplete="off">
    <div class="row">
      <div><label for="agency">Agência</label>
        <input id="agency" inputmode="numeric" maxlength="4" autocomplete="off" spellcheck="false" required></div>
      <div><label for="account">Conta (com dígito)</label>
        <input id="account" inputmode="numeric" maxlength="8" autocomplete="off" spellcheck="false" required></div>
    </div>
    <label for="password">Senha eletrônica (6 dígitos)</label>
    <input id="password" type="password" inputmode="numeric" maxlength="6" autocomplete="off" required>
    <button class="primary" type="submit">Guardar</button><button class="secondary" id="forget" type="button" hidden>Esquecer acesso</button>
  </form>
  <p id="message" role="status"></p>
</body></html>`;
}

let win: BrowserWindow | null = null;

export function openCredentialsWindow(opts: { preloadDir: string; icon: Electron.NativeImage }): void {
  if (win) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 460,
    height: 470,
    resizable: false,
    title: 'Acesso ao Itaú',
    icon: opts.icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(opts.preloadDir, 'credentials-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  win.setContentProtection(true);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(credentialsHtml())}`);
}

/** Canais que só respondem à janela "Acesso ao Itaú". Erros dizem o campo, nunca o valor. */
export function registerCredentialChannels(store: CredentialStore, onSaved?: () => void): void {
  const handle = (channel: string, handler: (arg: unknown) => unknown) =>
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
      if (!win || event.sender !== win.webContents) throw new Error('origem não autorizada');
      return handler(arg);
    });
  handle(CRED_IPC.status, () => store.status());
  handle(CRED_IPC.save, (input) => {
    try {
      const status = store.save(input);
      onSaved?.();
      return status;
    } catch (error) {
      if (error instanceof CredentialError || error instanceof InsecureStorageError)
        throw new Error(error.message, { cause: error });
      throw new Error('Não foi possível guardar.', { cause: error });
    }
  });
  handle(CRED_IPC.clear, () => {
    store.clear();
    return store.status();
  });
}
