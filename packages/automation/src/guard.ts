import type { AutomationReason } from './contract.js';
import type { RobotPage } from './page.js';
import { findTerm, stepCode } from './text.js';

/**
 * Domínios públicos do Itaú. Cada item vale para o domínio e todos os subdomínios
 * (www.itau.com.br, internetpf5.itau.com.br, …). Se a sessão de reconhecimento mostrar que as faturas
 * do cartão passam por outro domínio do banco, ele entra aqui (ou na configuração do app), nunca por coringa.
 */
export const ITAU_ALLOWED_HOSTS: readonly string[] = ['itau.com.br'];

/**
 * Termos que indicam tela de movimentação de dinheiro ou de contratação. São comparados sem acento, sem
 * caixa e como palavra inteira ("pix" não casa com "pixel").
 */
export const FORBIDDEN_TERMS: readonly string[] = [
  'confirmar pagamento',
  'efetuar pagamento',
  'pagar',
  'pagamento',
  'pagamentos',
  'transferir',
  'transferencia',
  'transferencias',
  'pix',
  'ted',
  'resgatar',
  'resgate',
  'contratar',
  'contratacao',
];

/** Fim antecipado da automação, sempre com um código de motivo (nunca com conteúdo do banco). */
export class RobotStop extends Error {
  /** Em que etapa parou (código `[a-z0-9_]`, vai para o servidor como `step`). */
  readonly detail: string | null;

  constructor(
    readonly reason: AutomationReason,
    detail?: string,
  ) {
    super(`automação interrompida: ${reason}`);
    this.name = 'RobotStop';
    this.detail = detail ? stepCode(detail) : null;
  }
}

export function isHostAllowed(url: string, allowedHosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  return allowedHosts.some((allowed) => {
    const domain = allowed.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  });
}

export interface GuardOptions {
  allowedHosts: readonly string[];
  forbiddenTerms: readonly string[];
}

/**
 * Travas da automação. Qualquer violação chama `stop()`, que rejeita `stopped`; o robô corre cada
 * passo contra essa promessa (`run`) e fecha o navegador logo em seguida.
 *
 * - Hosts: vale desde a abertura do navegador, inclusive enquanto você faz o login, e para pop-ups.
 * - Conteúdo: depois do login, a cada navegação e antes/depois de cada clique, o caminho da URL, o
 *   título e o título principal (h1) não podem ter termo proibido; o nome do que vai ser clicado (e de
 *   cada opção escolhida) também não. Só h1 porque a página inicial do Itaú tem atalhos com títulos de
 *   seção "pagamentos" e "transferências" que o robô não abre; uma tela de pagamento tem esse h1.
 */
export class SafetyGuard {
  readonly stopped: Promise<never>;
  private rejectStopped!: (error: RobotStop) => void;
  private stopReason: AutomationReason | null = null;
  private contentChecks = false;

  constructor(private readonly options: GuardOptions) {
    this.stopped = new Promise<never>((_resolve, reject) => {
      this.rejectStopped = reject;
    });
    // Evita aviso de rejeição não tratada quando ninguém está esperando no momento da parada.
    this.stopped.catch(() => undefined);
  }

  get reason(): AutomationReason | null {
    return this.stopReason;
  }

  stop(reason: AutomationReason): void {
    if (this.stopReason) return;
    this.stopReason = reason;
    this.rejectStopped(new RobotStop(reason));
  }

  /** Corre `work` contra a parada das travas: o que acontecer primeiro vale. */
  run<T>(work: Promise<T>): Promise<T> {
    if (this.stopReason) return Promise.reject(new RobotStop(this.stopReason));
    return Promise.race([work, this.stopped]);
  }

  /** Lança `RobotStop` se a URL estiver fora da lista ou tiver termo proibido no caminho. */
  checkUrl(url: string): void {
    if (url === 'about:blank') return;
    if (!isHostAllowed(url, this.options.allowedHosts)) throw new RobotStop('host_not_allowed');
    if (this.contentChecks && findTerm(new URL(url).pathname, this.options.forbiddenTerms)) {
      throw new RobotStop('forbidden_page');
    }
  }

  /** Lança `RobotStop('forbidden_page')` se o rótulo tiver termo proibido. */
  checkLabel(label: string): void {
    if (findTerm(label, this.options.forbiddenTerms)) {
      this.stop('forbidden_page');
      throw new RobotStop('forbidden_page');
    }
  }

  /** Liga a verificação de conteúdo (depois do login humano). */
  enableContentChecks(): void {
    this.contentChecks = true;
  }

  /** Confere a página atual; em violação, para tudo e lança. */
  async inspect(page: RobotPage): Promise<void> {
    try {
      this.checkUrl(page.url());
      if (!this.contentChecks || page.url() === 'about:blank') return;
      const texts = [await page.title(), ...(await page.getByRole('heading', { level: 1 }).allInnerTexts())];
      for (const text of texts) this.checkLabel(text);
    } catch (error) {
      if (error instanceof RobotStop) {
        this.stop(error.reason);
        throw error;
      }
      // Página fechando ou navegando no meio da leitura: a próxima navegação confere de novo.
      if (page.isClosed()) return;
      throw error;
    }
  }

  /** Confere a página a cada navegação do quadro principal. */
  watch(page: RobotPage): void {
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      try {
        this.checkUrl(frame.url());
      } catch (error) {
        if (error instanceof RobotStop) this.stop(error.reason);
        return;
      }
      if (this.contentChecks) this.inspect(page).catch(() => undefined);
    });
  }
}
