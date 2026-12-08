import { writeFile } from 'node:fs/promises';
import type {
  LaunchBrowser,
  RobotBrowser,
  RobotDownload,
  RobotFrame,
  RobotLocator,
  RobotPage,
  RobotRole,
} from '../page.js';

/** Elemento de uma tela falsa. */
export interface FakeElement {
  role: RobotRole;
  name: string;
  level?: number;
  /** O que acontece ao clicar (navegar, abrir download…). */
  onClick?: (page: FakePage) => void;
  download?: { fileName: string; content: string };
}

export interface FakeScreen {
  url: string;
  title?: string;
  elements?: FakeElement[];
  /** Árvore de acessibilidade crua (modo reconhecimento); padrão: gerada dos elementos. */
  aria?: string;
}

type Listener = (...args: never[]) => void;

/** Imita o mínimo do Page do Playwright que o robô usa. */
export class FakePage implements RobotPage {
  screen: FakeScreen = { url: 'about:blank' };
  closed = false;
  readonly visited: string[] = [];
  /** Telas que `goto` carrega, por URL. */
  routes = new Map<string, FakeScreen>();
  private readonly frame: RobotFrame = { url: () => this.screen.url };
  private readonly listeners = new Map<string, Listener[]>();
  private pendingDownload: ((download: RobotDownload) => void) | null = null;

  url(): string {
    return this.screen.url;
  }

  async title(): Promise<string> {
    return this.screen.title ?? '';
  }

  mainFrame(): RobotFrame {
    return this.frame;
  }

  async goto(url: string): Promise<unknown> {
    this.navigate(this.routes.get(url) ?? { url });
    return null;
  }

  /** Troca de tela e emite `framenavigated`, como uma navegação de verdade. */
  navigate(screen: FakeScreen): void {
    this.screen = screen;
    this.visited.push(screen.url);
    this.emit('framenavigated', this.frame);
  }

  getByRole(role: RobotRole, options: { name?: string | RegExp; level?: number } = {}): RobotLocator {
    const match = (element: FakeElement) => {
      if (element.role !== role) return false;
      if (options.level !== undefined && (element.level ?? 1) !== options.level) return false;
      const { name } = options;
      if (name === undefined) return true;
      return typeof name === 'string'
        ? element.name.toLowerCase().includes(name.toLowerCase())
        : name.test(element.name);
    };
    return this.locator(() => (this.screen.elements ?? []).filter(match));
  }

  async ariaSnapshot(): Promise<string> {
    if (this.screen.aria !== undefined) return this.screen.aria;
    return (this.screen.elements ?? []).map((e) => `- ${e.role} ${JSON.stringify(e.name)}`).join('\n');
  }

  waitForEvent(_event: 'download'): Promise<RobotDownload> {
    return new Promise((resolve) => {
      this.pendingDownload = resolve;
    });
  }

  on(event: string, listener: Listener): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  isClosed(): boolean {
    return this.closed;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (...a: unknown[]) => void)(...args);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  private locator(find: () => FakeElement[], pickFirst = false): RobotLocator {
    const elements = () => (pickFirst ? find().slice(0, 1) : find());
    return {
      count: async () => elements().length,
      first: () => this.locator(find, true),
      allInnerTexts: async () => elements().map((e) => e.name),
      waitFor: async () => {
        if (elements().length === 0) throw new Error('timeout');
      },
      click: async () => {
        const [element] = elements();
        if (!element) throw new Error('elemento ausente');
        if (element.download) {
          const { fileName, content } = element.download;
          const download: RobotDownload = {
            suggestedFilename: () => fileName,
            saveAs: (path) => writeFile(path, content),
          };
          this.pendingDownload?.(download);
          this.pendingDownload = null;
          this.emit('download', download);
        }
        element.onClick?.(this);
      },
    };
  }
}

export interface FakeBrowserHandle {
  page: FakePage;
  launch: LaunchBrowser;
  launched: number;
  closed: number;
  downloadsPath: string | null;
}

/** Navegador falso: uma página, contagem de aberturas e fechamentos. */
export function fakeBrowser(page = new FakePage()): FakeBrowserHandle {
  const handle: FakeBrowserHandle = {
    page,
    launched: 0,
    closed: 0,
    downloadsPath: null,
    launch: async ({ downloadsPath }) => {
      handle.launched++;
      handle.downloadsPath = downloadsPath;
      const browser: RobotBrowser = {
        page,
        onNewPage: () => undefined,
        close: async () => {
          handle.closed++;
          page.close();
        },
      };
      return browser;
    },
  };
  return handle;
}
