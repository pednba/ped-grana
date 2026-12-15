import { access } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { RobotStop, type SafetyGuard } from './guard.js';
import type { RobotLocator, RobotPage, RobotRole } from './page.js';
import { safeFileName } from './text.js';

const targetCode = (verb: string, target: Target) =>
  `${verb} ${target.role} ${typeof target.name === 'string' ? target.name : ''}`;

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
  /** Multiplica as pausas de `pause` (0 nos testes). */
  pauseScale?: number;
}

/**
 * O que os page objects podem fazer: olhar, clicar em link/botão/aba e baixar. Não há como preencher
 * campo, digitar, rodar script na página ou capturar a tela. Toda ação passa pelas travas.
 */
export class RobotSession {
  private readonly actionTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private readonly pauseScale: number;
  private readonly usedNames = new Set<string>();

  constructor(
    private readonly page: RobotPage,
    private readonly guard: SafetyGuard,
    private readonly downloadDir: string,
    options: SessionOptions = {},
  ) {
    this.actionTimeoutMs = options.actionTimeoutMs ?? 15_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 60_000;
    this.pauseScale = options.pauseScale ?? 1;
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
      throw new RobotStop('layout_changed', targetCode('esperava', target));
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

  /**
   * Escolhe a opção de um combobox (por exemplo, o cartão da fatura). Funciona com `<select>` nativo e
   * com lista feita em script (abre a lista e clica na opção). Opção ausente ⇒ `layout_changed`.
   */
  async choose(combobox: string, option: RegExp): Promise<void> {
    this.guard.checkLabel(combobox);
    await this.guard.run(this.guard.inspect(this.page));
    const box = this.locate({ role: 'combobox', name: combobox }).first();
    if ((await this.guard.run(box.count())) === 0)
      throw new RobotStop('layout_changed', `sem combobox ${combobox}`);
    const options = () => this.locate({ role: 'option', name: option });
    let labels = await this.guard.run(options().allInnerTexts());
    if (labels.length === 0) {
      await this.guard.run(box.click({ timeout: this.actionTimeoutMs }));
      await this.pause(800);
      labels = await this.guard.run(options().allInnerTexts());
    }
    if (labels.length !== 1) {
      // Só contagens: quantas opções casaram e quantas havia (sem o texto delas).
      const total = await this.guard.run(this.page.getByRole('option').count());
      throw new RobotStop('layout_changed', `opcao ${labels.length} de ${total}`);
    }
    const label = labels[0]!.trim();
    this.guard.checkLabel(label);
    try {
      await this.guard.run(box.selectOption({ label }, { timeout: 3_000 }));
    } catch (error) {
      if (error instanceof RobotStop) throw error;
      if ((await this.guard.run(options().count())) === 0) {
        await this.guard.run(box.click({ timeout: this.actionTimeoutMs }));
        await this.pause(800);
      }
      const element = options().first();
      if ((await this.guard.run(element.count())) === 0) throw new RobotStop('layout_changed', 'opcao sumiu');
      await this.guard.run(element.click({ timeout: this.actionTimeoutMs }));
    }
    await this.guard.run(this.guard.inspect(this.page));
  }

  /** Espera a tela assentar depois de uma ação que não navega (a área logada é uma SPA). */
  async pause(ms: number): Promise<void> {
    await this.guard.run(new Promise<void>((resolve) => setTimeout(resolve, ms * this.pauseScale)));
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
    if (count === 0) throw new RobotStop('layout_changed', targetCode('sem', target));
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
