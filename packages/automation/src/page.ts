/**
 * Subconjunto mínimo do `Page` do Playwright usado pelo robô. Existe para que os testes usem uma página
 * falsa e para deixar explícito o que o robô pode fazer: não há `fill`, `type`, `press`, `evaluate`
 * nem `screenshot` aqui, então nenhum page object consegue preencher campo ou capturar a tela.
 */

export type RobotRole = 'link' | 'button' | 'heading' | 'tab' | 'menuitem';

export interface RobotLocator {
  count(): Promise<number>;
  first(): RobotLocator;
  allInnerTexts(): Promise<string[]>;
  click(options?: { timeout?: number }): Promise<void>;
  waitFor(options?: { state?: 'attached' | 'visible'; timeout?: number }): Promise<void>;
}

export interface RobotFrame {
  url(): string;
}

export interface RobotDownload {
  suggestedFilename(): string;
  saveAs(path: string): Promise<void>;
}

export interface RobotPage {
  url(): string;
  title(): Promise<string>;
  goto(
    url: string,
    options?: { timeout?: number; waitUntil?: 'load' | 'domcontentloaded' },
  ): Promise<unknown>;
  mainFrame(): RobotFrame;
  getByRole(
    role: RobotRole,
    options?: { name?: string | RegExp; exact?: boolean; level?: number },
  ): RobotLocator;
  /** Árvore de acessibilidade em YAML; usada só pelo modo reconhecimento, que filtra links e botões. */
  ariaSnapshot(options?: { timeout?: number }): Promise<string>;
  waitForEvent(event: 'download', options?: { timeout?: number }): Promise<RobotDownload>;
  on(event: 'framenavigated', listener: (frame: RobotFrame) => void): unknown;
  on(event: 'download', listener: (download: RobotDownload) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  isClosed(): boolean;
}

/** Navegador aberto pelo robô: um contexto temporário com uma página principal. */
export interface RobotBrowser {
  readonly page: RobotPage;
  /** Avisa sobre abas ou janelas novas (pop-ups), para que as travas valham nelas também. */
  onNewPage(listener: (page: RobotPage) => void): void;
  /** Apaga cookies e fecha contexto e navegador. Pode ser chamado mais de uma vez. */
  close(): Promise<void>;
}

export type LaunchBrowser = (options: { downloadsPath: string }) => Promise<RobotBrowser>;
