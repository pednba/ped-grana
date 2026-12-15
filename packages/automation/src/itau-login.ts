import { ManualConfirmLogin, type LoginContext, type LoginDetector } from './login.js';
import { RobotStop } from './guard.js';
import type { LoginFieldPolicy, LoginInput, RobotPage } from './page.js';

/**
 * Acesso ao Itaú guardado no computador (cifrado pelo sistema, fora deste pacote). Só agência, conta e
 * a senha eletrônica de acesso: com ela não se faz transação.
 */
export interface ItauAccess {
  agency: string;
  account: string;
  password: string;
}

/** Tela de login do Itaú (sessão de reconhecimento de 13/12/2026): campos "Agência" e "Conta" na home. */
export const ITAU_LOGIN_FIELDS: LoginFieldPolicy = {
  isLoginPage(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && parsed.hostname === 'www.itau.com.br' && parsed.pathname === '/';
    } catch {
      return false;
    }
  },
  fields: ['Agência', 'Conta'],
};

/** Área logada: internetpf4, internetpf6… (o número muda de uma sessão para outra). */
export function isItauLoggedHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && /^internetpf\d*\.itau\.com\.br$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Senha recusada ou bloqueada ("Sua senha de acesso foi bloqueada", "senha incorreta"). Procurada só na
 * área logada: a home pública tem links de ajuda com essas palavras.
 */
export const LOGIN_REJECTED = /senha[^\n]{0,40}?(bloquead|incorret|inv[aá]lid)/i;

/** Tecla do teclado virtual: "1 ou 5". */
const KEY_NAME = /^\s*\d\s*ou\s*\d\s*$/;
/** Tecla do teclado virtual que tem `digit` ("3 ou 7" serve para 3 e para 7). */
const keyWith = (digit: string) => new RegExp(`^\\s*(${digit}\\s*ou\\s*\\d|\\d\\s*ou\\s*${digit})\\s*$`);

export interface ItauLoginOptions {
  /** Lê o acesso guardado na hora (null = não há; o login fica todo com você). */
  access: () => ItauAccess | null;
  /** Avisado quando o robô não conseguiu seguir sozinho e o login precisa ser terminado por você. */
  onManualNeeded?: () => void;
  /** Intervalo da checagem "já estou na área logada?". */
  pollMs?: number;
  /** Quanto esperar por cada tela do login automático. */
  stepTimeoutMs?: number;
  /** Pausa entre cliques no teclado virtual. */
  keyPauseMs?: number;
}

class Cancelled extends Error {}

/**
 * Login do Itaú: com acesso guardado, preenche agência e conta na home e clica a senha no teclado
 * virtual, uma única tentativa por execução (nunca repete, para não bloquear o acesso). Confirmação no
 * app, iToken, captcha, autorização do aparelho ou qualquer tela inesperada ficam com você: o robô para
 * de agir e espera. O login termina quando a área logada aparece ou quando você confirma "já entrei".
 */
export class ItauLogin implements LoginDetector {
  readonly manual = new ManualConfirmLogin();

  constructor(private readonly options: ItauLoginOptions) {}

  get automatic(): boolean {
    return this.options.access() !== null;
  }

  async waitForLogin({ page, signal, input, progress }: LoginContext): Promise<void> {
    const inner = new AbortController();
    const stopInner = () => inner.abort();
    signal.addEventListener('abort', stopInner, { once: true });
    try {
      const access = input ? this.options.access() : null;
      if (access && input) {
        const stage = { name: 'login_inicio' };
        const mark = (name: string) => {
          stage.name = name;
          progress?.(name);
        };
        this.typeAccess(page, input, access, inner.signal, mark).then(
          () => progress?.('login_aguarda_banco'),
          (error: unknown) => {
            if (error instanceof Cancelled || inner.signal.aborted) return;
            // Só a etapa e o tipo da falha (códigos fixos), nunca texto da página ou o digitado.
            const kind = error instanceof LoginStepError ? error.code : isTimeout(error) ? 'tempo' : 'erro';
            progress?.(`${stage.name}_falhou_${kind}`.slice(0, 40));
            this.options.onManualNeeded?.();
          },
        );
      }
      await Promise.race([
        this.manual.waitForLogin({ page, signal: inner.signal }),
        this.untilLoggedIn(page, inner.signal),
      ]);
    } finally {
      signal.removeEventListener('abort', stopInner);
      inner.abort();
    }
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('cancelado');
  }

  /**
   * A área logada mostra "Saldo e Extrato da Conta" (ou o título da página inicial). Senha recusada ou
   * bloqueada para tudo na hora (`login_rejected`): o app pausa o login automático para não tentar de novo.
   */
  private async untilLoggedIn(page: RobotPage, signal: AbortSignal): Promise<void> {
    const pollMs = this.options.pollMs ?? 1_000;
    while (!signal.aborted) {
      if (isItauLoggedHost(page.url())) {
        let rejected = false;
        try {
          const home =
            (await page.getByRole('button', { name: 'Saldo e Extrato da Conta', exact: true }).count()) > 0 ||
            (await page.getByRole('heading', { name: 'Esta é sua página inicial', exact: true }).count()) > 0;
          if (home) return;
          rejected = LOGIN_REJECTED.test(await page.ariaSnapshot({ timeout: 2_000 }));
        } catch {
          // página navegando: tenta de novo
        }
        if (rejected) throw new RobotStop('login_rejected', 'senha_recusada');
      }
      await sleep(pollMs, signal);
    }
    throw new Cancelled();
  }

  private async typeAccess(
    page: RobotPage,
    input: LoginInput,
    access: ItauAccess,
    signal: AbortSignal,
    mark: (step: string) => void,
  ) {
    const timeout = this.options.stepTimeoutMs ?? 30_000;
    const keyPause = this.options.keyPauseMs ?? 400;
    const check = () => {
      if (signal.aborted) throw new Cancelled();
    };

    // 1. Home: agência e conta (os únicos campos em que o robô digita). Na 1ª sessão os campos só
    // apareceram depois do aviso de cookies; o robô o fecha com a opção mais restritiva.
    mark('login_home');
    const agency = page.getByRole('textbox', { name: 'Agência', exact: true });
    const reject = page.getByRole('button', { name: 'Rejeitar não essenciais', exact: true });
    const pollMs = this.options.pollMs ?? 1_000;
    const deadline = Date.now() + timeout;
    let cookiesDone = false;
    for (;;) {
      check();
      if (!cookiesDone && (await reject.count()) > 0) {
        mark('login_cookies');
        await reject.first().click({ timeout });
        cookiesDone = true;
        mark('login_home');
      }
      if ((await agency.count()) > 0) break;
      if (Date.now() > deadline) throw new LoginStepError('semcampos');
      await sleep(pollMs, signal);
    }
    await agency.first().waitFor({ state: 'visible', timeout });
    check();
    mark('login_campos');
    await input.fill('Agência', access.agency);
    await input.fill('Conta', access.account);
    check();
    mark('login_acessar');
    await page.getByRole('button', { name: 'Acessar', exact: true }).first().click({ timeout });

    // 2. Senha no teclado virtual, só na área do internet banking.
    mark('login_teclado');
    const clear = page.getByRole('button', { name: 'apagar todo o campo de senha de acesso', exact: true });
    await clear.first().waitFor({ state: 'visible', timeout: timeout * 2 });
    check();
    if (!isItauLoggedHost(page.url())) throw new LoginStepError('host');
    await clear.first().click({ timeout });
    mark('login_senha');
    for (const digit of access.password) {
      check();
      // Pelo nome acessível ("3 ou 7"), o mesmo que o clique usa: exatamente uma tecla com o dígito.
      const key = page.getByRole('button', { name: keyWith(digit) });
      const count = await key.count();
      if (count !== 1) {
        // Só contagens: quantas teclas "# ou #" havia e quantas tinham o dígito (nunca qual).
        const all = await page.getByRole('button', { name: KEY_NAME }).count();
        throw new LoginStepError(`teclas${Math.min(all, 99)}com${Math.min(count, 9)}`);
      }
      await key.first().click({ timeout });
      await sleep(keyPause, signal);
    }
    check();
    mark('login_enviar');
    await page.getByRole('button', { name: 'acessar', exact: true }).first().click({ timeout });
  }
}

/** Falha conhecida do login automático; `code` é fixo (`[a-z0-9]`) e vai para o servidor. */
class LoginStepError extends Error {
  constructor(readonly code: string) {
    super(`login automático: ${code}`);
    this.name = 'LoginStepError';
  }
}

const isTimeout = (error: unknown) => error instanceof Error && error.name === 'TimeoutError';

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Cancelled());
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Cancelled());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
