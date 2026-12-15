import type { LoginInput, RobotPage } from './page.js';

export interface LoginContext {
  page: RobotPage;
  signal: AbortSignal;
  /** Digitação presa à tela de login (só quando o robô foi aberto com política de campos). */
  input?: LoginInput;
  /** Registra a etapa do login no servidor (código `[a-z0-9_]`, nunca o que foi digitado). */
  progress?: (step: string) => void;
}

/**
 * Como o robô sabe que você terminou o login (senha e 2FA são sempre seus). A estratégia definitiva
 * depende da sessão de reconhecimento (3.3), que mostra o caminho ou o elemento da área logada.
 */
export interface LoginDetector {
  /** Resolve quando o login terminou; o robô aplica o tempo limite e cancela pelo `signal`. */
  waitForLogin(context: LoginContext): Promise<void>;
  /** Verdadeiro quando o próprio detector tenta entrar (acesso guardado); muda só o aviso ao usuário. */
  readonly automatic?: boolean;
}

/**
 * Provisória e conservadora: só segue quando você confirma "já entrei" (clicando na notificação ou no
 * menu da bandeja). Nada é inferido da página.
 */
export class ManualConfirmLogin implements LoginDetector {
  private resolveWaiting: (() => void) | null = null;

  /** Chamado pelo app quando você confirma. Sem espera em andamento, não faz nada. */
  confirm(): void {
    this.resolveWaiting?.();
  }

  get waiting(): boolean {
    return this.resolveWaiting !== null;
  }

  waitForLogin({ signal }: LoginContext): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        this.resolveWaiting = null;
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        done();
        reject(signal.reason instanceof Error ? signal.reason : new Error('cancelado'));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.resolveWaiting = () => {
        done();
        resolve();
      };
    });
  }
}
