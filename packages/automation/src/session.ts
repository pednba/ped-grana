import { access } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { RobotStop, type SafetyGuard } from './guard.js';
import type { RobotLocator, RobotPage, RobotRole } from './page.js';
import { safeFileName } from './text.js';

/** Elemento procurado por papel e nome acessível (nunca por classe CSS). */
export interface Target {
  role: Exclude<RobotRole, 'heading'> | 'heading';
  name: string | RegExp;
  exact?: boolean;
}

export interface DownloadedFile {
  /** Caminho na pasta temporária da execução (apagada ao fim). */
  path: string;
  fileName: string;
}

export interface SessionOptions {
  actionTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

/**
 * O que os page objects podem fazer: olhar, clicar em link/botão/aba e baixar. Não há como preencher
 * campo, digitar, rodar script na página ou capturar a tela. Toda ação passa pelas travas.
 */
export class RobotSession {
  private readonly actionTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly usedNames = new Set<string>();

  constructor(
    private readonly page: RobotPage,
    private readonly guard: SafetyGuard,
    private readonly downloadDir: string,
    options: SessionOptions = {},
  ) {
    this.actionTimeoutMs = options.actionTimeoutMs ?? 15_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 60_000;
  }

  /** Caminho da URL atual (sem query string), para checar pré-condições. */
  path(): string {
    try {
      return new URL(this.page.url()).pathname;
    } catch {
      return '';
    }
  }

  /** O elemento existe agora? */
  async has(target: Target): Promise<boolean> {
    return this.guard.run(
      this.locate(target)
        .count()
        .then((n) => n > 0),
    );
  }

  /** Espera o elemento aparecer; se não aparecer, a tela mudou (`layout_changed`). */
  async expect(target: Target, timeoutMs = this.actionTimeoutMs): Promise<void> {
    try {
      await this.guard.run(this.locate(target).first().waitFor({ state: 'visible', timeout: timeoutMs }));
    } catch (error) {
      if (error instanceof RobotStop) throw error;
      throw new RobotStop('layout_changed');
    }
  }

  /** Textos dos elementos (por exemplo, para ler saldos). Nunca vão para log. */
  async readTexts(target: Target): Promise<string[]> {
    return this.guard.run(this.locate(target).allInnerTexts());
  }

  async click(target: Target): Promise<void> {
    const element = await this.prepare(target);
    await this.guard.run(element.click({ timeout: this.actionTimeoutMs }));
    await this.guard.run(this.guard.inspect(this.page));
  }

  /** Clica e espera um download; o arquivo vai para a pasta temporária da execução. */
  async download(target: Target): Promise<DownloadedFile> {
    const element = await this.prepare(target);
    let file: DownloadedFile;
    try {
      const [download] = await this.guard.run(
        Promise.all([
          this.page.waitForEvent('download', { timeout: this.downloadTimeoutMs }),
          element.click({ timeout: this.actionTimeoutMs }),
        ]),
      );
      const fileName = this.uniqueName(safeFileName(download.suggestedFilename(), 'fatura'));
      const path = join(this.downloadDir, fileName);
      await this.guard.run(download.saveAs(path));
      await access(path);
      file = { path, fileName };
    } catch (error) {
      if (error instanceof RobotStop) throw error;
      throw new RobotStop('download_failed');
    }
    await this.guard.run(this.guard.inspect(this.page));
    return file;
  }

  private locate(target: Target): RobotLocator {
    return this.page.getByRole(target.role, { name: target.name, exact: target.exact ?? false });
  }

  /** Confere página e rótulo antes de clicar; elemento ausente ⇒ `layout_changed`. */
  private async prepare(target: Target): Promise<RobotLocator> {
    if (typeof target.name === 'string') this.guard.checkLabel(target.name);
    await this.guard.run(this.guard.inspect(this.page));
    const element = this.locate(target).first();
    const count = await this.guard.run(element.count());
    if (count === 0) throw new RobotStop('layout_changed');
    for (const text of await this.guard.run(element.allInnerTexts())) this.guard.checkLabel(text);
    return element;
  }

  private uniqueName(name: string): string {
    let candidate = name;
    const ext = extname(name);
    const stem = name.slice(0, name.length - ext.length);
    for (let i = 2; this.usedNames.has(candidate.toLowerCase()); i++) candidate = `${stem}-${i}${ext}`;
    this.usedNames.add(candidate.toLowerCase());
    return candidate;
  }
}
