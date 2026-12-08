/**
 * Fase 3 (documento interno, seção 9): contrato entre o app do computador (robô de faturas) e o servidor.
 * Nada aqui carrega valor, descrição ou conteúdo de página do banco.
 */
import { z } from 'zod';

export const DEVICE_KINDS = ['android', 'desktop'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** O que o robô deve buscar agora; vazio ⇒ ele nem abre o navegador. */
export interface AutomationPlan {
  /** Faturas de cartão a baixar. `reason` explica o porquê (para a tela e o log). */
  statements: {
    cardId: string;
    cardName: string;
    last4: string | null;
    /** AAAA-MM da fatura. */
    referenceMonth: string;
    reason: 'open_stale' | 'closed_missing';
  }[];
  /** Contas de investimento sem saldo do mês corrente. */
  investments: { accountId: string; accountName: string }[];
  /** Instituição que exige o login humano (hoje só o Itaú). */
  institution: 'itau';
}

export const AUTOMATION_RUN_STATUSES = [
  'running',
  'ok',
  'nothing_to_do',
  'needs_human',
  'aborted',
  'failed',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

/** Códigos de motivo (sem conteúdo do banco). */
export const AUTOMATION_REASONS = [
  'login_timeout',
  'forbidden_page',
  'host_not_allowed',
  'layout_changed',
  'download_failed',
  'upload_failed',
  'browser_missing',
  'user_cancelled',
  'not_mapped',
] as const;
export type AutomationReason = (typeof AUTOMATION_REASONS)[number];

export const automationRunStart = z.object({ trigger: z.enum(['schedule', 'manual']) });
export const automationRunUpdate = z.object({
  status: z.enum(AUTOMATION_RUN_STATUSES),
  step: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .nullable()
    .optional(),
  reason: z.enum(AUTOMATION_REASONS).nullable().optional(),
  filesDownloaded: z.number().int().min(0).max(1000).optional(),
  filesImported: z.number().int().min(0).max(1000).optional(),
});
export type AutomationRunUpdate = z.infer<typeof automationRunUpdate>;

export interface AutomationRun {
  id: string;
  deviceId: string;
  deviceName: string;
  trigger: 'schedule' | 'manual';
  status: AutomationRunStatus;
  step: string | null;
  reason: AutomationReason | null;
  filesDownloaded: number;
  filesImported: number;
  startedAt: string;
  finishedAt: string | null;
}

/** Resultado do envio de um arquivo pelo robô. */
export interface DeviceImportResult {
  /** `committed`: importado direto; `inbox`: ficou na caixa de entrada para conferir; `duplicate`: já existia. */
  outcome: 'committed' | 'inbox' | 'duplicate';
  batchId: string | null;
  /** Por que ficou na caixa de entrada (código, sem conteúdo do banco). */
  inboxReason?: DeviceImportInboxReason;
}

export type DeviceImportInboxReason = 'total_mismatch' | 'needs_review' | 'needs_account';
