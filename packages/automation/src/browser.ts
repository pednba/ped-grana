import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { assertLoginField, type LaunchBrowser, type LoginInput, type RobotBrowser } from './page.js';

/** Onde o Edge costuma ficar instalado (os mesmos lugares em que o Playwright procura o canal `msedge`). */
export function edgeCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const pick = (...names: string[]) => names.map((n) => env[n]).find((v): v is string => !!v);
    const roots = [
      pick('ProgramFiles(x86)', 'PROGRAMFILES(X86)'),
      pick('ProgramFiles', 'PROGRAMFILES'),
      pick('LOCALAPPDATA', 'LocalAppData'),
    ].filter((v): v is string => !!v);
    return roots.map((root) => win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  if (platform === 'darwin') {
    return [posix.join('/Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')];
  }
  return ['/opt/microsoft/msedge/msedge'];
}

/** Caminho do Edge instalado, ou null. */
export function findEdge(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  return edgeCandidates(platform, env).find((path) => exists(path)) ?? null;
}

/**
 * Abre o Edge instalado, visível, num contexto novo e sem perfil (nada do seu Edge do dia a dia é
 * usado nem gravado). Downloads vão para a pasta temporária da execução. Ao fechar, os cookies são
 * apagados antes de fechar contexto e navegador.
 */
export const launchEdge: LaunchBrowser = async ({ downloadsPath, loginFields }) => {
  const { chromium } = await import('playwright-core');
  // Maximizada: numa janela estreita o site do Itaú esconde agência e conta atrás de um ícone.
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: false,
    downloadsPath,
    args: ['--start-maximized'],
  });
  let closed = false;
  try {
    const context = await browser.newContext({
      acceptDownloads: true,
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      serviceWorkers: 'block',
      viewport: null,
    });
    const page = await context.newPage();
    const loginInput: LoginInput | undefined = loginFields && {
      async fill(field, value) {
        assertLoginField(loginFields, page.url(), field);
        // Tecla por tecla, como uma pessoa: o campo da conta tem máscara ("00000-0") que ignora o valor
        // colado de uma vez e deixa "Acessar" travado.
        const box = page.getByRole('textbox', { name: field, exact: true }).first();
        await box.click({ timeout: 10_000 });
        await box.fill('', { timeout: 10_000 });
        await box.pressSequentially(value, { delay: 120, timeout: 10_000 });
      },
    };
    const robotBrowser: RobotBrowser = {
      page,
      loginInput,
      onNewPage(listener) {
        context.on('page', (other) => {
          if (other !== page) listener(other);
        });
      },
      async close() {
        if (closed) return;
        closed = true;
        try {
          await context.clearCookies();
          await context.close();
        } catch {
          // navegador já fechado pelo usuário
        } finally {
          await browser.close().catch(() => undefined);
        }
      },
    };
    return robotBrowser;
  } catch (error) {
    closed = true;
    await browser.close().catch(() => undefined);
    throw error;
  }
};
