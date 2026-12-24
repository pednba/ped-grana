/** Contratos da API compartilhados entre servidor e UI. */
import { z } from 'zod';

// Mensagens de validação padrão em português (servidor e UI importam este módulo).
z.config(z.locales.ptBR());

export const PASSWORD_MIN = 10;

export const passwordBody = z.object({
  password: z.string().min(PASSWORD_MIN, `a senha precisa de pelo menos ${PASSWORD_MIN} caracteres`).max(256),
  /** Token do Cloudflare Turnstile, exigido no desbloqueio quando a proteção está ativa. */
  turnstileToken: z.string().max(4096).optional(),
});
export type PasswordBody = z.infer<typeof passwordBody>;

export const authState = z.object({
  /** Já existe senha criada (banco inicializado). */
  initialized: z.boolean(),
  /** Esta sessão está autenticada. */
  authenticated: z.boolean(),
  idleMinutes: z.number(),
  /** Site key do Cloudflare Turnstile, quando a proteção do login está ativa. */
  turnstileSiteKey: z.string().optional(),
});
export type AuthState = z.infer<typeof authState>;

export const apiError = z.object({ error: z.string(), retryAfterSeconds: z.number().optional() });
export type ApiError = z.infer<typeof apiError>;

/** Header exigido em toda requisição que altera estado (defesa extra contra CSRF além do SameSite=Strict). */
export const CSRF_HEADER = 'x-ped-request';

export * from './backup';
export * from './drive';
export * from './lead3t';
export * from './turnstile';
export * from './registry';
export * from './imports';
export * from './transactions';
export * from './rules';
export * from './review';
export * from './transfers';
export * from './dashboard';
export * from './notifications';
export * from './third-parties';
export * from './ai';
export * from './capture';
export * from './automation';
export * from './learning';
export * from './recurrences';
export * from './reports';
export * from './goals';
export * from './timeline';
export * from './investment-yield';
export * from './investment-returns';
