import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** O pedaço do `safeStorage` do Electron que o cofre usa (DPAPI no Windows). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Só no Linux: `basic_text` quer dizer "sem chaveiro do sistema" e é recusado. */
  getSelectedStorageBackend?(): string;
}

export class InsecureStorageError extends Error {
  constructor() {
    super('A criptografia do sistema não está disponível; o token do aparelho não foi guardado.');
    this.name = 'InsecureStorageError';
  }
}

const TOKEN = /^[A-Za-z0-9._~+/=-]{16,512}$/;

export function isValidToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN.test(token);
}

/** Token do aparelho cifrado pelo sistema operacional num arquivo do `userData`. Nunca em texto puro. */
export class TokenStore {
  constructor(
    private readonly file: string,
    private readonly storage: SafeStorageLike,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  secure(): boolean {
    if (!this.storage.isEncryptionAvailable()) return false;
    if (this.platform === 'linux' && this.storage.getSelectedStorageBackend?.() === 'basic_text')
      return false;
    return true;
  }

  save(token: string): void {
    if (!isValidToken(token)) throw new Error('Token inválido.');
    if (!this.secure()) throw new InsecureStorageError();
    mkdirSync(dirname(this.file), { recursive: true });
    const partial = `${this.file}.tmp`;
    writeFileSync(partial, this.storage.encryptString(token), { mode: 0o600 });
    renameSync(partial, this.file);
  }

  /** Token guardado, ou null (ausente, ilegível ou criptografia indisponível). */
  load(): string | null {
    if (!this.secure()) return null;
    try {
      const token = this.storage.decryptString(readFileSync(this.file));
      return isValidToken(token) ? token : null;
    } catch {
      return null;
    }
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
