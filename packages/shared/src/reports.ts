/** Relatórios (Fase 4.4): `GET /api/reports`, com os mesmos critérios de despesa do Início. */
import { z } from 'zod';
import { DASHBOARD_VIEWS } from './dashboard';

const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'mês inválido (AAAA-MM)');

/** Até 12 meses na tabela categoria × mês; um período maior fica com os 12 últimos. */
export const REPORT_MAX_MONTHS = 12;
export const REPORT_TOP_MERCHANTS = 20;

export const reportQuery = z
  .object({
    from: ym,
    to: ym,
    /** Só os lançamentos desta pessoa. */
    personId: z.string().min(1).max(40).optional(),
    view: z.enum(DASHBOARD_VIEWS).default('competence'),
  })
  .refine((q) => q.from <= q.to, { message: 'o início do período vem depois do fim', path: ['from'] });
export type ReportQuery = z.input<typeof reportQuery>;

export interface ReportCategoryRow {
  /** Categoria de primeiro nível; null = sem categoria. */
  categoryId: string | null;
  name: string | null;
  /** Despesa em cada mês de `Report.months`. */
  months: number[];
  totalCents: number;
  /** Média mensal nos meses de comparação (`Report.baseMonths`). */
  averageCents: number;
  /** Despesa do último mês do período. */
  currentCents: number;
  /** `currentCents − averageCents`. */
  deviationCents: number;
  /** Desvio em relação à média (0,25 = 25% acima); null sem média. */
  deviationPct: number | null;
}

export interface ReportMerchant {
  key: string;
  name: string;
  count: number;
  totalCents: number;
}

/** Pessoal e dependente entram na despesa; terceiros (terceiro e reembolsável) ficam à parte. */
export type ReportTreatment = 'personal' | 'dependent' | 'others';

export interface ReportPerson {
  personId: string | null;
  name: string | null;
  personalCents: number;
  dependentCents: number;
  othersCents: number;
}

export interface Report {
  from: string;
  to: string;
  months: string[];
  categories: ReportCategoryRow[];
  monthTotals: number[];
  totalCents: number;
  /** Meses usados na média (os anteriores ao último do período, sem os de antes do primeiro gasto). */
  baseMonths: string[];
  averageCents: number;
  currentCents: number;
  merchants: ReportMerchant[];
  byTreatment: { treatment: ReportTreatment; totalCents: number; count: number }[];
  byPerson: ReportPerson[];
}
