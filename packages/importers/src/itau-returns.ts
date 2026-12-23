/**
 * Histórico de rentabilidade da carteira do Itaú (#25), colado como texto: as três tabelas mensais da página
 * "Rentabilidade da carteira" (comparativo com o CDI, "Rendimento da carteira em R$" e comparativo com todos os
 * índices). Cada linha de dado começa com o mês ("dezembro 2026"); o cabeçalho "Mês | ..." antes dela diz quais
 * colunas vêm. As células vêm separadas por tabulação (cópia da página ou da planilha), `;` ou 2+ espaços.
 *
 * Números: a página mostra "0,64%" e "R$ 2.324,78"; a planilha, "0.64" e "01.07" (ponto decimal). Com vírgula
 * vale o pt-BR; sem vírgula o ponto é decimal.
 */
import { toCents } from './xlsx';

export interface ReturnMonth {
  /** AAAA-MM. */
  month: string;
  effectivePct: number | null;
  adjustedPct: number | null;
  cdiPct: number | null;
  dollarPct: number | null;
  ibovespaPct: number | null;
  inflationPct: number | null;
  savingsPct: number | null;
  yieldCents: number | null;
  grossCents: number | null;
  netCents: number | null;
}

export interface ParsedReturns {
  months: ReturnMonth[];
  /** Data (AAAA-MM-DD) até onde o banco calculou o mês corrente, se o texto diz. */
  partialUntil: string | null;
}

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/informacao_outline/g, '')
    .trim();

const monthKey = (cell: string): string | null => {
  const m = /^([a-zç]+)\s+(\d{4})$/.exec(cell.normalize('NFC').toLowerCase().trim());
  const i = m ? MONTHS.indexOf(m[1]!) : -1;
  return m && i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, '0')}` : null;
};

/** "0,64%" | "0.64" | "01.07" | "-5.92" → número; vazio ou inválido → null. */
export function parsePct(raw: string | undefined): number | null {
  if (!raw) return null;
  let s = raw.replace(/[%\s]/g, '').replace(/−/g, '-');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseMoney(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.replace(/R\$/g, '').replace(/\s/g, '').replace(/−/g, '-');
  if (!/\d/.test(s)) return null;
  // "2.324,78" pt-BR; sem vírgula e com ponto de centavos ("2324.78"), ponto decimal.
  const n = s.includes(',') ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s);
  return Number.isFinite(n) ? toCents(n) : null;
}

type Kind = 'cdi' | 'money' | 'all';

function headerKind(cells: string[]): Kind | null {
  const h = cells.map(plain);
  if (h[0] !== 'mes') return null;
  if (h.some((c) => c.startsWith('rendeu'))) return 'money';
  if (h.some((c) => c.startsWith('dolar'))) return 'all';
  if (h.some((c) => c.startsWith('cdi'))) return 'cdi';
  return null;
}

export function parseItauReturns(text: string): ParsedReturns {
  const byMonth = new Map<string, ReturnMonth>();
  const get = (month: string) => {
    let r = byMonth.get(month);
    if (!r) {
      r = {
        month,
        effectivePct: null,
        adjustedPct: null,
        cdiPct: null,
        dollarPct: null,
        ibovespaPct: null,
        inflationPct: null,
        savingsPct: null,
        yieldCents: null,
        grossCents: null,
        netCents: null,
      };
      byMonth.set(month, r);
    }
    return r;
  };
  let kind: Kind | null = null;
  for (const line of text.split(/\r?\n/)) {
    const cells = line
      .split(/\t|;|\s{2,}/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (!cells.length) continue;
    const hk = headerKind(cells);
    if (hk) {
      kind = hk;
      continue;
    }
    const month = monthKey(cells[0]!);
    if (!month || !kind) continue;
    const r = get(month);
    const c = cells.slice(1);
    if (kind === 'cdi') {
      r.adjustedPct = parsePct(c[0]);
      r.effectivePct = parsePct(c[1]);
      r.cdiPct = parsePct(c[2]);
    } else if (kind === 'money') {
      r.yieldCents = parseMoney(c[0]);
      r.grossCents = parseMoney(c[1]);
      r.netCents = parseMoney(c[2]);
    } else {
      r.adjustedPct = parsePct(c[0]);
      r.effectivePct = parsePct(c[1]);
      r.cdiPct = parsePct(c[2]);
      r.dollarPct = parsePct(c[3]);
      r.ibovespaPct = parsePct(c[4]);
      r.inflationPct = parsePct(c[5]);
      r.savingsPct = parsePct(c[6]);
    }
  }
  const until = /atualizados?\s+at[ée]\s+(\d{2})\/(\d{2})\/(\d{4})/i.exec(text);
  return {
    months: [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)),
    partialUntil: until ? `${until[3]}-${until[2]}-${until[1]}` : null,
  };
}
