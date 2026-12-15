import { z } from 'zod';

/** Cloudflare Turnstile: script do widget (CSP libera só este domínio). */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
export const TURNSTILE_SCRIPT = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;

const key = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^[0-9]x[\w-]{16,100}$/, `${what} inválida (começa com 0x)`);

/** Ativar: chaves do widget e um token gerado com elas, que prova que funcionam neste domínio. */
export const turnstileConfigBody = z.object({
  siteKey: key('Site key'),
  secretKey: key('Secret key'),
  token: z.string().min(1).max(4096),
});

export interface TurnstileStatus {
  enabled: boolean;
  siteKey: string | null;
}
