import type { RobotPage } from './page.js';

/**
 * Como o robô sabe que você terminou o login (senha e 2FA são sempre seus). A estratégia definitiva
 * depende da sessão de reconhecimento (3.3), que mostra o caminho ou o elemento da área logada.
 */
export interface LoginDetector {
  /** Resolve quando o login terminou; o robô aplica o tempo limite e cancela pelo `signal`. */
  waitForLogin(context: { page: RobotPage; signal: AbortSignal }): Promise<void>;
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

  waitForLogin({ signal }: { page: RobotPage; signal: AbortSignal }): Promise<void> {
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
