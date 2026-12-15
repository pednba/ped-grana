/**
 * Espelho dos tipos de `@ped/shared` (src/automation.ts) que o robô usa.
 *
 * O app do computador compila com `tsc` em módulos ES nativos do Node (NodeNext), e `@ped/shared` é
 * consumido como fonte TypeScript com importações sem extensão; por isso o robô não importa aquele
 * pacote. `contract-check.ts` falha na verificação de tipos se este espelho divergir do original.
 */

export interface AutomationPlan {
  statements: {
    cardId: string;
    cardName: string;
    last4: string | null;
    /** Finais dos outros plásticos do cartão (físico, adicional, virtual), para achar o cartão no banco. */
    otherLast4?: string[];
    /** AAAA-MM da fatura. */
    referenceMonth: string;
    reason: 'open_stale' | 'closed_missing';
  }[];
  accounts: { accountId: string; accountName: string }[];
  investments: { accountId: string; accountName: string }[];
  institution: 'itau';
}

export type PlannedStatement = AutomationPlan['statements'][number];
export type PlannedAccount = AutomationPlan['accounts'][number];
export type PlannedInvestment = AutomationPlan['investments'][number];

export type AutomationRunStatus = 'running' | 'ok' | 'nothing_to_do' | 'needs_human' | 'aborted' | 'failed';

export type AutomationReason =
  | 'login_timeout'
  | 'login_rejected'
  | 'forbidden_page'
  | 'host_not_allowed'
  | 'layout_changed'
  | 'download_failed'
  | 'upload_failed'
  | 'browser_missing'
  | 'user_cancelled'
  | 'not_mapped';

export type AutomationTrigger = 'schedule' | 'manual';

export interface AutomationRunUpdate {
  status: AutomationRunStatus;
  /** `^[a-z0-9_]{1,40}$` */
  step?: string | null;
  reason?: AutomationReason | null;
  filesDownloaded?: number;
  filesImported?: number;
}

export interface DeviceImportResult {
  outcome: 'committed' | 'inbox' | 'duplicate';
  batchId: string | null;
}

/** Posição dos investimentos enviada ao servidor (espelho de `investmentPositionUpload`). */
export interface InvestmentPositionUpload {
  institution: 'itau';
  totalCents: number;
  positions: InvestmentPosition[];
}
export interface InvestmentPosition {
  group: string;
  product: string;
  cents: number;
}
export interface InvestmentPositionResult {
  positionId: string;
  accountsUpdated: number;
  unlinked: number;
}
