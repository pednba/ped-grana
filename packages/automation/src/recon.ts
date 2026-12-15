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
 * números e valores mascarados. Não grava conteúdo de página, valores de campos, cookies nem capturas.
 * O arquivo fica na sua pasta para você revisar antes de compartilhar.
 *
 * Textos soltos só entram quando mostram um valor em R$ (`valor: Saldo total → R$ #`), para mapear onde
 * cada saldo aparece sem gravar o valor.
 *
 * Versão 2: além do resumo por caminho, uma linha do tempo. O site logado do Itaú fica todo no mesmo
 * endereço, então cada mudança da tela vira um passo com o que apareceu (botões, links, abas, campos
 * pelo rótulo e títulos), na ordem em que você navegou.
 */

export interface ReconScreen {
  host: string;
  path: string;
  links: string[];
  buttons: string[];
  /** Extensões dos arquivos baixados a partir desta tela (ex.: ".pdf"), para saber o formato da fatura. */
  downloads: string[];
}

/** Um passo da linha do tempo: o que apareceu na tela desde o passo anterior. */
export interface ReconStep {
  /** Segundos desde o início. */
  t: number;
  host: string;
  path: string;
  /** Títulos da tela (h1–h3), mascarados; cumprimentos perdem o nome. */
  headings: string[];
  /** Campos pelo papel e rótulo (`textbox: Agência`), nunca o valor. */
  fields: string[];
  /** Elementos que apareceram (`button: Cartões`, `tab: …`, `option: …`). */
  added: string[];
  /** Quantos elementos sumiram. */
  removed: number;
  /** Extensão do arquivo baixado neste passo. */
  download?: string;
}

export interface ReconReport {
  version: 2;
  institution: 'itau';
  createdAt: string;
  notice: string;
  screens: ReconScreen[];
  timeline: ReconStep[];
  /** Domínios fora da lista permitida por onde a navegação passou (só o nome do domínio). */
  otherHosts: string[];
}

const NOTICE =
  'Gerado pelo modo reconhecimento do PED Grana. Contém só caminhos de URL, nomes de links, botões, abas, ' +
  'títulos, rótulos de campos (nunca o que foi digitado) e textos que mostram valores em R$, com números e valores trocados por #. Revise antes de compartilhar e apague o que achar pessoal.';

const ARIA_LINE = /^\s*-\s+(link|button)\s+"((?:[^"\\]|\\.)*)"/;
const ARIA_ANY =
  /^\s*-\s+(link|button|heading|textbox|searchbox|combobox|spinbutton|tab|option|radio|checkbox|menuitem|switch)\s+"((?:[^"\\]|\\.)*)"/;
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
/** Texto solto (`- text: …`, `- paragraph: …`, `- cell "…"`): só entra se mostrar um valor em R$ (mascarado). */
const TEXT_LINE =
  /^\s*-\s+(?:text|paragraph|cell|gridcell|generic|strong|emphasis|listitem|term|definition|rowheader|columnheader)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s*\[[^\]]*\])*(?::\s*(.+))?$/;
const MONEY = /R\$ #/;
const GREETING = /^(ol[aá]|oi|bem[- ]vind[oa]s?|bom dia|boa tarde|boa noite)(?!\p{L}).*$/iu;
/** "Nome X." (aba de portador adicional na fatura, por exemplo): vira "(nome)". */
const PERSON = /^\p{Lu}\p{Ll}+(\s\p{Lu}\p{Ll}+)*\s\p{Lu}\.?$/u;
const MAX_STEPS = 400;

/** Todos os elementos com nome da árvore de acessibilidade, como `papel: nome` mascarado. */
export function extractElements(snapshot: string): string[] {
  const out = new Set<string>();
  /** Último texto sem valor: o rótulo provável do valor que vem logo depois ("Saldo total" → "R$ #"). */
  let label: string | null = null;
  for (const line of snapshot.split('\n')) {
    const text = TEXT_LINE.exec(line);
    if (text) {
      const raw = text[1] !== undefined ? unquote(text[1]) : (text[2] ?? '').replace(/^"(.*)"$/, '$1');
      const masked = raw ? maskLabel(raw) : null;
      if (masked && MONEY.test(masked)) {
        const bare = /^-?\s*R\$ #$/.test(masked);
        out.add(`valor: ${bare && label ? `${label} → ` : ''}${masked}`);
        label = null;
      } else if (masked && !PERSON.test(masked)) label = masked;
      continue;
    }
    const match = ARIA_ANY.exec(line);
    if (!match) continue;
    let name: string;
    try {
      name = JSON.parse(`"${match[2]}"`) as string;
    } catch {
      continue;
    }
    const role = match[1]!;
    let masked = maskLabel(name);
    if (!masked) continue;
    if (PERSON.test(masked)) masked = '(nome)';
    if (role === 'heading') masked = masked.replace(GREETING, (_all, word: string) => `${word} …`);
    out.add(`${role}: ${masked}`);
  }
  return [...out];
}

function unquote(value: string): string | null {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return null;
  }
}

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
  private readonly timeline: ReconStep[] = [];
  private last: { key: string; elements: Set<string> } | null = null;
  private readonly startedAt: number;

  constructor(
    private readonly allowedHosts: readonly string[] = ITAU_ALLOWED_HOSTS,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.startedAt = now().getTime();
  }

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
    const stepped = this.step(screen, extractElements(snapshot));
    return newLinks || newButtons || stepped;
  }

  /** Novo passo quando a tela mudou (outro caminho ou elementos que apareceram). */
  private step(screen: ReconScreen, elements: string[]): boolean {
    const key = `${screen.host}${screen.path}`;
    const current = new Set(elements);
    const previous = this.last?.key === key ? this.last.elements : new Set<string>();
    const added = elements.filter((e) => !previous.has(e)).sort();
    const removed = [...previous].filter((e) => !current.has(e)).length;
    const samePlace = this.last?.key === key;
    this.last = { key, elements: current };
    if (samePlace && added.length === 0) return false;
    if (this.timeline.length >= MAX_STEPS) return false;
    const by = (role: string) =>
      elements.filter((e) => e.startsWith(`${role}: `)).map((e) => e.slice(role.length + 2));
    this.timeline.push({
      t: this.elapsed(),
      host: screen.host,
      path: screen.path,
      headings: by('heading'),
      fields: elements.filter((e) => FIELD_ROLES.has(e.slice(0, e.indexOf(':')))),
      added: added.filter((e) => !e.startsWith('heading: ')),
      removed,
    });
    return true;
  }

  private elapsed(): number {
    return Math.round((this.now().getTime() - this.startedAt) / 1000);
  }

  /** Anota o formato (só a extensão) de um arquivo baixado na tela atual. */
  noteDownload(pageUrl: string, suggestedFilename: string): boolean {
    const screen = this.screenFor(pageUrl);
    const ext = extname(suggestedFilename).toLowerCase();
    if (!screen || !/^\.[a-z0-9]{1,5}$/.test(ext)) return false;
    if (this.timeline.length < MAX_STEPS)
      this.timeline.push({
        t: this.elapsed(),
        host: screen.host,
        path: screen.path,
        headings: [],
        fields: [],
        added: [],
        removed: 0,
        download: ext,
      });
    merge(screen.downloads, [ext]);
    return true;
  }

  report(): ReconReport {
    return {
      version: 2,
      institution: 'itau',
      createdAt: this.now().toISOString(),
      notice: NOTICE,
      screens: [...this.screens.values()],
      timeline: [...this.timeline],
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
    const interval = setInterval(capture, options.captureIntervalMs ?? 2_000);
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
