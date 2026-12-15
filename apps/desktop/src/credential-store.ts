import { EncryptedFile, type SafeStorageLike } from './token-store.js';

/**
 * Acesso ao Itaú (agência, conta e senha eletrônica) para o robô entrar sozinho. Fica só neste computador,
 * cifrado pelo sistema (DPAPI no Windows, preso ao seu usuário do Windows); nunca vai para o servidor, para
 * o log nem para o arquivo de reconhecimento. O 2FA (iToken, autorização do aparelho) continua sempre seu:
 * se o Itaú pedir, o robô para e avisa.
 */
export interface ItauCredential {
  /** 4 dígitos. */
  agency: string;
  /** 5 dígitos + dígito verificador, sem traço. */
  account: string;
  /** Senha eletrônica de 6 dígitos. */
  password: string;
}

/** O que a tela pode mostrar: nunca a senha. */
export interface CredentialStatus {
  saved: boolean;
  /** Agência e os 2 últimos dígitos da conta, para você reconhecer qual está guardada. */
  hint: string | null;
  savedAt: string | null;
}

export class CredentialError extends Error {
  constructor(readonly field: 'agency' | 'account' | 'password') {
    super(
      field === 'agency'
        ? 'A agência tem 4 dígitos.'
        : field === 'account'
          ? 'A conta tem 5 dígitos e o dígito (ex.: 12345-6).'
          : 'A senha eletrônica tem 6 dígitos.',
    );
    this.name = 'CredentialError';
  }
}

/** Confere e normaliza o que veio da tela. Erro diz só o campo, nunca o valor. */
export function parseCredential(input: unknown): ItauCredential {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const agency = text(raw.agency);
  const account = text(raw.account).replace(/[\s.-]/g, '');
  const password = text(raw.password);
  if (!/^\d{4}$/.test(agency)) throw new CredentialError('agency');
  if (!/^\d{6}$/.test(account)) throw new CredentialError('account');
  if (!/^\d{6}$/.test(password)) throw new CredentialError('password');
  return { agency, account, password };
}

interface Stored extends ItauCredential {
  savedAt: string;
}

export class CredentialStore {
  private readonly secret: EncryptedFile;

  constructor(
    file: string,
    storage: SafeStorageLike,
    private readonly now: () => Date = () => new Date(),
    platform: NodeJS.Platform = process.platform,
  ) {
    this.secret = new EncryptedFile(file, storage, platform);
  }

  secure(): boolean {
    return this.secret.secure();
  }

  save(input: unknown): CredentialStatus {
    const credential = parseCredential(input);
    const stored: Stored = { ...credential, savedAt: this.now().toISOString() };
    this.secret.write(JSON.stringify(stored));
    return this.status();
  }

  /** Para o robô, na hora do login. Null se não houver, estiver ilegível ou sem cifra disponível. */
  load(): ItauCredential | null {
    const stored = this.read();
    if (!stored) return null;
    return { agency: stored.agency, account: stored.account, password: stored.password };
  }

  status(): CredentialStatus {
    const stored = this.read();
    if (!stored) return { saved: false, hint: null, savedAt: null };
    return {
      saved: true,
      hint: `ag. ${stored.agency} · conta final ${stored.account.slice(-3, -1)}-${stored.account.slice(-1)}`,
      savedAt: stored.savedAt,
    };
  }

  clear(): void {
    this.secret.clear();
  }

  private read(): Stored | null {
    const text = this.secret.read();
    if (!text) return null;
    try {
      const value = JSON.parse(text) as Record<string, unknown>;
      const credential = parseCredential(value);
      const savedAt = typeof value.savedAt === 'string' ? value.savedAt : '';
      return { ...credential, savedAt };
    } catch {
      return null;
    }
  }
}
