/**
 * Só para a verificação de tipos (fora do build): garante que o espelho de `contract.ts` e as interfaces
 * mínimas de `page.ts` continuam compatíveis com `@ped/shared` e com o Playwright.
 */
import type * as shared from '@ped/shared';
import type { Page } from 'playwright-core';
import type * as local from './contract.js';
import type { RobotPage } from './page.js';

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;

export type ContractChecks = [
  Assert<Same<local.AutomationPlan, shared.AutomationPlan>>,
  Assert<Same<local.AutomationRunStatus, shared.AutomationRunStatus>>,
  Assert<Same<local.AutomationReason, shared.AutomationReason>>,
  Assert<Same<local.AutomationRunUpdate, shared.AutomationRunUpdate>>,
  Assert<Same<local.DeviceImportResult, shared.DeviceImportResult>>,
  Assert<Same<local.InvestmentPositionUpload, shared.InvestmentPositionUpload>>,
  Assert<Same<local.InvestmentPositionResult, shared.InvestmentPositionResult>>,
  Assert<Same<local.AutomationTrigger, shared.AutomationRun['trigger']>>,
  // A página real do Playwright precisa servir onde o robô espera uma RobotPage.
  Assert<Page extends RobotPage ? true : false>,
];
