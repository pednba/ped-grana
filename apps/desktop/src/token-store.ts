import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
    super('A criptografia do sistema não está disponível; nada foi guardado.');
    this.name = 'InsecureStorageError';
  }
}

const TOKEN = /^[A-Za-z0-9._~+/=-]{16,512}$/;

export function isValidToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN.test(token);
}

/** Um segredo cifrado pelo sistema operacional (DPAPI no Windows) num arquivo do `userData`. */
export class EncryptedFile {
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

  write(plainText: string): void {
    if (!this.secure()) throw new InsecureStorageError();
    mkdirSync(dirname(this.file), { recursive: true });
    const partial = `${this.file}.tmp`;
    writeFileSync(partial, this.storage.encryptString(plainText), { mode: 0o600 });
    renameSync(partial, this.file);
  }

  /** O texto guardado, ou null (ausente, ilegível ou criptografia indisponível). */
  read(): string | null {
    if (!this.secure()) return null;
    try {
      return this.storage.decryptString(readFileSync(this.file));
    } catch {
      return null;
    }
  }

  exists(): boolean {
    return existsSync(this.file);
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}

/** Token do aparelho cifrado pelo sistema operacional num arquivo do `userData`. Nunca em texto puro. */
export class TokenStore {
  private readonly secret: EncryptedFile;

  constructor(file: string, storage: SafeStorageLike, platform: NodeJS.Platform = process.platform) {
    this.secret = new EncryptedFile(file, storage, platform);
  }

  secure(): boolean {
    return this.secret.secure();
  }

  save(token: string): void {
    if (!isValidToken(token)) throw new Error('Token inválido.');
    this.secret.write(token);
  }

  /** Token guardado, ou null (ausente, ilegível ou criptografia indisponível). */
  load(): string | null {
    const token = this.secret.read();
    return isValidToken(token) ? token : null;
  }

  clear(): void {
    this.secret.clear();
  }
}
