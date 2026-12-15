/**
 * Subconjunto mínimo do `Page` do Playwright usado pelo robô. Existe para que os testes usem uma página
 * falsa e para deixar explícito o que o robô pode fazer: não há `fill`, `type`, `press`, `evaluate`
 * nem `screenshot` aqui, então nenhum page object consegue preencher campo ou capturar a tela. A única
 * exceção é `LoginInput`, entregue só ao login e presa à tela de login.
 */

export type RobotRole =
  'link' | 'button' | 'heading' | 'tab' | 'menuitem' | 'textbox' | 'combobox' | 'option' | 'row';

export interface RobotLocator {
  count(): Promise<number>;
  first(): RobotLocator;
  allInnerTexts(): Promise<string[]>;
  click(options?: { timeout?: number }): Promise<void>;
  waitFor(options?: { state?: 'attached' | 'visible'; timeout?: number }): Promise<void>;
  /** Só para `<select>` nativo; numa lista feita em script falha, e quem chama clica na opção. */
  selectOption(option: { label: string }, options?: { timeout?: number }): Promise<unknown>;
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

/**
 * A única digitação que o robô faz: os campos de acesso listados na política, e só quando a página é a
 * tela de login. A senha eletrônica não passa por aqui (é clicada no teclado virtual do banco).
 */
export interface LoginInput {
  fill(field: string, value: string): Promise<void>;
}

export interface LoginFieldPolicy {
  isLoginPage(url: string): boolean;
  /** Nomes acessíveis exatos dos campos que podem receber texto. */
  fields: readonly string[];
}

/** Lança se o campo ou a página não estiverem na política (nada é digitado). */
export function assertLoginField(policy: LoginFieldPolicy, url: string, field: string): void {
  if (!policy.fields.includes(field)) throw new Error('campo fora da política de login');
  if (!policy.isLoginPage(url)) throw new Error('digitação fora da tela de login');
}

/** Navegador aberto pelo robô: um contexto temporário com uma página principal. */
export interface RobotBrowser {
  readonly page: RobotPage;
  /** Presente quando o robô foi aberto com uma política de campos de login. */
  readonly loginInput?: LoginInput;
  /** Avisa sobre abas ou janelas novas (pop-ups), para que as travas valham nelas também. */
  onNewPage(listener: (page: RobotPage) => void): void;
  /** Apaga cookies e fecha contexto e navegador. Pode ser chamado mais de uma vez. */
  close(): Promise<void>;
}

export type LaunchBrowser = (options: {
  downloadsPath: string;
  loginFields?: LoginFieldPolicy;
}) => Promise<RobotBrowser>;
