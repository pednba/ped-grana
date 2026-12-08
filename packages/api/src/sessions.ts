import { createHash, randomBytes } from 'node:crypto';

/**
 * Sessões só em memória (nada persistido): o token vai num cookie HttpOnly e aqui fica apenas o hash dele.
 * Expiram por inatividade. Reiniciar o servidor encerra todas.
 */
export class Sessions {
  private readonly byHash = new Map<string, number>();

  constructor(
    private readonly idleMs: number,
    private readonly clock: () => number = Date.now,
  ) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  create(): string {
    const token = randomBytes(32).toString('base64url');
    this.byHash.set(this.hash(token), this.clock());
    return token;
  }

  /** Valida e renova a sessão. */
  touch(token: string | undefined): boolean {
    if (!token) return false;
    const h = this.hash(token);
    const last = this.byHash.get(h);
    if (last === undefined) return false;
    if (this.clock() - last > this.idleMs) {
      this.byHash.delete(h);
      return false;
    }
    this.byHash.set(h, this.clock());
    return true;
  }

  destroy(token: string | undefined): void {
    if (token) this.byHash.delete(this.hash(token));
  }

  /** Encerra todas as sessões (restauração de backup, apagar tudo). */
  clear(): void {
    this.byHash.clear();
  }
}

/** Espera crescente após senhas erradas, por endereço: 5 tentativas livres, depois 2^n segundos (máx. 15 min). */
export class Throttle {
  private readonly fails = new Map<string, { n: number; until: number }>();

  constructor(private readonly clock: () => number = Date.now) {}

  retryAfterSeconds(key: string): number {
    const f = this.fails.get(key);
    if (!f) return 0;
    return Math.max(0, Math.ceil((f.until - this.clock()) / 1000));
  }

  fail(key: string): void {
    const f = this.fails.get(key) ?? { n: 0, until: 0 };
    f.n++;
    f.until = f.n > 5 ? this.clock() + Math.min(2 ** (f.n - 5), 900) * 1000 : 0;
    this.fails.set(key, f);
  }

  success(key: string): void {
    this.fails.delete(key);
  }
}
