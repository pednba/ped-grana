import { t } from './i18n';

const SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

/** "2026-11" → "Nov/26" */
export function monthShort(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${t(SHORT[m! - 1]!)}/${String(y).slice(2)}`;
}

export function addMonths(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function currentMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** Quantos meses de `from` a `to`, inclusive (≤ 0 quando `from` vem depois). */
export function monthSpan(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return ty! * 12 + tm! - (fy! * 12 + fm!) + 1;
}
