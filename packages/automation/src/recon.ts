import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { ITAU_ALLOWED_HOSTS, isHostAllowed } from './guard.js';
import { ITAU_LOGIN_URL } from './itau.js';
import type { LaunchBrowser, RobotPage } from './page.js';
import { maskLabel, sanitizePath } from './text.js';

/**
 * Modo reconhecimento (3.3): você navega à vontade no Edge aberto pelo robô e ele anota, por tela, só
 * o caminho da URL (sem query string nem fragmento) e os nomes acessíveis de links e botões, com
 * números e valores mascarados. Não grava conteúdo de página, campos, valores, cookies nem capturas.
 * O arquivo fica na sua pasta para você revisar antes de compartilhar.
 */

export interface ReconScreen {
  host: string;
  path: string;
  links: string[];
  buttons: string[];
  /** Extensões dos arquivos baixados a partir desta tela (ex.: ".pdf"), para saber o formato da fatura. */
  downloads: string[];
}

export interface ReconReport {
  version: 1;
  institution: 'itau';
  createdAt: string;
  notice: string;
  screens: ReconScreen[];
  /** Domínios fora da lista permitida por onde a navegação passou (só o nome do domínio). */
  otherHosts: string[];
}

const NOTICE =
  'Gerado pelo modo reconhecimento do PED Grana. Contém só caminhos de URL e nomes de links e botões, ' +
  'com números e valores trocados por #. Revise antes de compartilhar e apague o que achar pessoal.';

const ARIA_LINE = /^\s*-\s+(link|button)\s+"((?:[^"\\]|\\.)*)"/;

/** Nomes de links e botões de uma árvore de acessibilidade (`ariaSnapshot`), já mascarados. */
export function extractAccessibleNames(snapshot: string): { links: string[]; buttons: string[] } {
  const links = new Set<string>();
  const buttons = new Set<string>();
  for (const line of snapshot.split('\n')) {
    const match = ARIA_LINE.exec(line);
    if (!match) continue;
    let name: string;
    try {
      name = JSON.parse(`"${match[2]}"`) as string;
    } catch {
      continue;
    }
    const masked = maskLabel(name);
    if (!masked) continue;
    (match[1] === 'link' ? links : buttons).add(masked);
  }
  return { links: [...links].sort(), buttons: [...buttons].sort() };
}

export class ReconRecorder {
  private readonly screens = new Map<string, ReconScreen>();
  private readonly otherHosts = new Set<string>();

  constructor(
    private readonly allowedHosts: readonly string[] = ITAU_ALLOWED_HOSTS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Anota a tela atual. Devolve true se algo novo entrou no relatório. */
  async capture(page: RobotPage): Promise<boolean> {
    const screen = this.screenFor(page.url());
    if (!screen) return false;
    let snapshot: string;
    try {
      snapshot = await page.ariaSnapshot({ timeout: 5_000 });
    } catch {
      return false; // página navegando ou fechada; a próxima captura tenta de novo
    }
    const { links, buttons } = extractAccessibleNames(snapshot);
    const newLinks = merge(screen.links, links);
    const newButtons = merge(screen.buttons, buttons);
    return newLinks || newButtons;
  }

  /** Anota o formato (só a extensão) de um arquivo baixado na tela atual. */
  noteDownload(pageUrl: string, suggestedFilename: string): boolean {
    const screen = this.screenFor(pageUrl);
    const ext = extname(suggestedFilename).toLowerCase();
    if (!screen || !/^\.[a-z0-9]{1,5}$/.test(ext)) return false;
    return merge(screen.downloads, [ext]);
  }

  report(): ReconReport {
    return {
      version: 1,
      institution: 'itau',
      createdAt: this.now().toISOString(),
      notice: NOTICE,
      screens: [...this.screens.values()],
      otherHosts: [...this.otherHosts].sort(),
    };
  }

  private screenFor(url: string): ReconScreen | null {
    let host: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      host = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
    if (!isHostAllowed(url, this.allowedHosts)) {
      this.otherHosts.add(host);
      return null;
    }
    const path = sanitizePath(url);
    if (!path) return null;
    const key = `${host}${path}`;
    let screen = this.screens.get(key);
    if (!screen) {
      screen = { host, path, links: [], buttons: [], downloads: [] };
      this.screens.set(key, screen);
    }
    return screen;
  }
}

function merge(into: string[], items: string[]): boolean {
  let changed = false;
  for (const item of items) {
    if (into.includes(item)) continue;
    into.push(item);
    changed = true;
  }
  if (changed) into.sort();
  return changed;
}

export interface ReconOptions {
  launchBrowser: LaunchBrowser;
  /** Pasta do usuário onde o arquivo fica (ex.: Documentos/PED Grana). */
  outDir: string;
  startUrl?: string;
  allowedHosts?: readonly string[];
  /** Cancela o reconhecimento (além de fechar a janela do Edge). */
  signal?: AbortSignal;
  /** Intervalo das capturas periódicas, para menus que abrem sem trocar de URL. */
  captureIntervalMs?: number;
  /** Espera depois de cada navegação antes de capturar. */
  settleMs?: number;
  now?: () => Date;
  tempRoot?: string;
}

function stamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

/** Abre o Edge e grava o relatório até você fechar a janela. Devolve o caminho do arquivo. */
export async function runReconnaissance(options: ReconOptions): Promise<string> {
  const now = options.now ?? (() => new Date());
  const recorder = new ReconRecorder(options.allowedHosts ?? ITAU_ALLOWED_HOSTS, now);
  await mkdir(options.outDir, { recursive: true });
  const outFile = join(options.outDir, `reconhecimento-itau-${stamp(now())}.json`);
  const tempDir = await mkdtemp(join(options.tempRoot ?? tmpdir(), 'ped-grana-recon-'));

  let writing = Promise.resolve();
  const save = () => {
    writing = writing.then(async () => {
      const partial = `${outFile}.tmp`;
      await writeFile(partial, `${JSON.stringify(recorder.report(), null, 2)}\n`, { mode: 0o600 });
      await rename(partial, outFile);
    });
    return writing;
  };

  const browser = await options.launchBrowser({ downloadsPath: tempDir });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  try {
    await save();
    const page = browser.page;
    const capture = () => {
      if (page.isClosed()) return;
      void recorder.capture(page).then((changed) => (changed ? save() : undefined));
    };
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        capture();
      }, options.settleMs ?? 1_500);
      timers.add(timer);
    });
    page.on('download', (download) => {
      if (recorder.noteDownload(page.url(), download.suggestedFilename())) void save();
    });
    const interval = setInterval(capture, options.captureIntervalMs ?? 5_000);
    timers.add(interval);

    await new Promise<void>((resolve) => {
      page.on('close', () => resolve());
      if (options.signal?.aborted) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
      page.goto(options.startUrl ?? ITAU_LOGIN_URL).catch(() => undefined);
    });
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await browser.close().catch(() => undefined);
    await writing.catch(() => undefined);
    await save().catch(() => undefined);
    await rm(tempDir, { recursive: true, force: true });
  }
  return outFile;
}
