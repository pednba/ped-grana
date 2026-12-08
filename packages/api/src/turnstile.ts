/**
 * Proteção do login com Cloudflare Turnstile (opcional). As chaves ficam num arquivo próprio na pasta de
 * dados (0600), fora do banco: o desbloqueio acontece antes de o banco cifrado abrir. Sem o arquivo, o login
 * funciona só com a senha; apagá-lo no servidor é a saída se a Cloudflare ficar inacessível.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileKeys {
  siteKey: string;
  secretKey: string;
}

export class TurnstileVerifyError extends Error {}

export class Turnstile {
  constructor(readonly file: string) {}

  keys(): TurnstileKeys | null {
    if (!existsSync(this.file)) return null;
    try {
      const k = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<TurnstileKeys>;
      return k.siteKey && k.secretKey ? { siteKey: k.siteKey, secretKey: k.secretKey } : null;
    } catch {
      return null;
    }
  }

  save(k: TurnstileKeys) {
    writeFileSync(this.file, JSON.stringify(k), { mode: 0o600 });
  }

  clear() {
    rmSync(this.file, { force: true });
  }

  /**
   * Confere o token na Cloudflare. Devolve false se o token é inválido, expirou, já foi usado ou veio de
   * outro domínio; lança TurnstileVerifyError se a Cloudflare não respondeu.
   */
  async verify(
    token: string | undefined,
    ip: string,
    hostname: string,
    secretKey?: string,
  ): Promise<boolean> {
    const secret = secretKey ?? this.keys()?.secretKey;
    if (!secret) return true;
    if (!token) return false;
    let body: { success?: boolean; hostname?: string };
    try {
      const res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(10_000),
      });
      body = (await res.json()) as typeof body;
    } catch (e) {
      throw new TurnstileVerifyError('a Cloudflare não respondeu', { cause: e });
    }
    return body.success === true && (!body.hostname || body.hostname === hostname);
  }
}
