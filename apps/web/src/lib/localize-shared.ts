import {
  AI_THRESHOLD_LABELS,
  CAPTURE_APP_LABELS,
  CAPTURE_STATUS_LABELS,
  CATEGORY_SCOPE_LABELS,
  DASHBOARD_PERSON_LABELS,
  INCOMING_PIX_LABELS,
  KIND_LABELS,
  LABELS,
  REVIEW_REASON_LABELS,
  RECURRENCE_CADENCE_LABELS,
  RULE_ACTION_LABELS,
  RULE_FIELD_LABELS,
  RULE_OP_LABELS,
  STATEMENT_STATUS_LABELS,
  TREATMENT_LABELS,
} from '@ped/shared';
import { localizeMap } from './i18n';

/** Rótulos de @ped/shared no idioma ativo: traduzidos uma vez na partida, antes da primeira tela. */
export function localizeShared(): void {
  const maps: Record<string, string>[] = [
    AI_THRESHOLD_LABELS,
    CAPTURE_APP_LABELS,
    CAPTURE_STATUS_LABELS,
    CATEGORY_SCOPE_LABELS,
    DASHBOARD_PERSON_LABELS,
    INCOMING_PIX_LABELS,
    KIND_LABELS,
    RECURRENCE_CADENCE_LABELS,
    REVIEW_REASON_LABELS,
    RULE_ACTION_LABELS,
    RULE_FIELD_LABELS,
    RULE_OP_LABELS,
    STATEMENT_STATUS_LABELS,
    TREATMENT_LABELS,
    ...(Object.values(LABELS) as Record<string, string>[]),
  ];
  for (const m of maps) localizeMap(m);
}
