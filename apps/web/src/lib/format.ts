import { cents, formatBRL, parseBRL } from '@ped/core';

export const brl = (v: number) => formatBRL(cents(v));

/** "12.500,00" → 1250000; vazio → null; inválido → undefined. */
export function parseMoney(text: string): number | null | undefined {
  if (!text.trim()) return null;
  try {
    return parseBRL(text);
  } catch {
    return undefined;
  }
}

export const moneyText = (v: number | null) => (v == null ? '' : brl(v).replace('R$ ', ''));

/** 2026-12-12 → 12/12 */
export const dayMonth = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** "2026-12-04T23:15:00.000Z" → "04/12/2026 20:15" no fuso do aparelho. */
export function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
