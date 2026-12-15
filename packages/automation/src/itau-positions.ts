import type { InvestmentPosition } from './contract.js';

/**
 * Leitura da "Posição consolidada" do Itaú (sessão de reconhecimento de 13/12/2026): uma tabela com uma linha
 * por tipo de investimento ("Fundos de Investimento  R$ rendimento  distribuição %  R$ valor investido"), cada
 * uma com uma tabela de detalhe que, aberta, tem uma linha por aplicação terminando em
 * "valor investido  resgatar  aplicar", e no fim a linha "total investido  R$ total".
 *
 * Trava: só devolve a posição se a soma das aplicações de cada tipo bater com o total do tipo e a soma dos tipos
 * com o total investido (como a integridade da fatura). Qualquer diferença ⇒ null, e nada é enviado.
 */

/** "170.136,00" → 17013600 (sem sinal: valor investido nunca é negativo). */
function cents(text: string): number | null {
  const m = /^(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/.exec(text.trim());
  return m ? Number(m[1]!.replace(/\./g, '')) * 100 + Number(m[2]) : null;
}

const cells = (row: string) =>
  row
    .split(/\t|\n| {2,}/)
    .map((c) => c.trim())
    .filter(Boolean);

/** Linha de produto: termina em "<valor> resgatar aplicar" e tem um "resgatar" só (não é a tabela inteira). */
const PRODUCT_END = /(\d{1,3}(?:\.\d{3})*,\d{2})\s+resgatar\s+aplicar\s*$/;
const MONEY = /^R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})$/;

/** Linha de uma aplicação (não a de um tipo aberto, que traz a tabela de detalhe dentro). */
function isProductRow(row: string): boolean {
  return (row.match(/resgatar/g) ?? []).length === 1 && !/tabela de detalhamento/i.test(row);
}

export interface PositionGroup {
  name: string;
  totalCents: number;
}

/** Tipos de investimento com valor (os que podem ser abertos), na ordem da tabela. */
export function positionGroups(rows: readonly string[]): PositionGroup[] {
  const out: PositionGroup[] = [];
  for (const row of rows) {
    // Só a 1ª linha: aberto, o tipo pode trazer a tabela de detalhe dentro da própria linha.
    if (isProductRow(row)) continue;
    const c = cells(row.trim().split('\n')[0]!);
    if (c.length < 3 || /^total investido$/i.test(c[0]!)) continue;
    if (!c.some((x) => /^-?[\d.,]+%$/.test(x))) continue;
    const last = c.filter((x) => MONEY.test(x)).at(-1);
    const total = last ? cents(MONEY.exec(last)![1]!) : null;
    if (total === null || MONEY.test(c[0]!)) continue;
    if (!out.some((g) => g.name === c[0])) out.push({ name: c[0]!, totalCents: total });
  }
  return out;
}

export function totalInvested(rows: readonly string[]): number | null {
  for (const row of rows) {
    const m = /^\s*total investido\s+R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/i.exec(row);
    if (m) return cents(m[1]!);
  }
  return null;
}

/**
 * Posição por aplicação, conferida pelos totais; null se faltar alguma linha ou se a soma não bater.
 * `rows` são os textos das linhas da tabela (`getByRole('row')`), na ordem do documento.
 */
export function parsePositions(rows: readonly string[]): InvestmentPosition[] | null {
  const groups = positionGroups(rows);
  if (groups.length === 0) return null;
  const byGroup = productsByGroup(rows, groups);
  if (byGroup === null) return null;
  const positions = [...byGroup.values()].flat();
  for (const g of groups) {
    const sum = byGroup.get(g.name)!.reduce((s, p) => s + p.cents, 0);
    if (sum !== g.totalCents) return null;
  }
  const total = totalInvested(rows);
  const sum = groups.reduce((s, g) => s + g.totalCents, 0);
  if (total === null || total !== sum) return null;
  return positions;
}

/** Grupos cujas aplicações ainda não somam o total (fechados, ou abertos pela metade). */
export function incompleteGroups(rows: readonly string[]): PositionGroup[] {
  const groups = positionGroups(rows);
  const byGroup = productsByGroup(rows, groups);
  return groups.filter(
    (g) => !byGroup || byGroup.get(g.name)!.reduce((s, p) => s + p.cents, 0) !== g.totalCents,
  );
}

function productsByGroup(
  rows: readonly string[],
  groups: PositionGroup[],
): Map<string, InvestmentPosition[]> | null {
  const byGroup = new Map<string, InvestmentPosition[]>(groups.map((g) => [g.name, []]));
  let current: string | null = null;
  for (const row of rows) {
    const text = row.trim();
    const first = cells(text)[0];
    const single = isProductRow(text);
    if (first && byGroup.has(first) && !single) {
      current = first;
      continue;
    }
    if (!single) continue;
    const m = PRODUCT_END.exec(text);
    if (!m || !current || !first) continue;
    const value = cents(m[1]!);
    if (value === null) return null;
    const list = byGroup.get(current)!;
    // A mesma linha pode aparecer duas vezes (tabela aninhada); dois produtos de mesmo nome não fecham a soma.
    if (!list.some((p) => p.product === first)) list.push({ group: current, product: first, cents: value });
  }
  return byGroup;
}
