import { describe, expect, it } from 'vitest';
import { incompleteGroups, parsePositions, positionGroups, totalInvested } from './itau-positions.js';

// Dados inventados, no formato do texto da tabela "Posição consolidada" (células separadas por tab ou espaços).
const DETAIL =
  ' \nTabela de detalhamento do seu investimento separado por produto, valor investido, e rentabilidade.\nproduto\nnome\n\nsua rentabilidade acumulada\tvalor investido\n(R$)\topções';
const ROWS = [
  'tipo de investimento\trendimento (2026)\tdistribuição\tvalor investido\topções',
  'Fundos de Investimento\tR$ 12,30\t24,00%\tR$ 1.500,00\t',
  // Tipo aberto: a tabela de detalhe vem dentro da linha seguinte, com a aplicação de novo como linha própria.
  `${DETAIL}\nFundo Exemplo Renda Fixa\nR$ 12,30\n0,8%\t-\nNenhum valor\t1.500,00\tresgatar\taplicar`,
  'produto\nnome\n\nsua rentabilidade acumulada\tvalor investido\n(R$)\topções',
  'Fundo Exemplo Renda Fixa\nR$ 12,30\n0,8%\t-\nNenhum valor\t1.500,00\tresgatar\taplicar',
  'Previdência    R$ -3,10    76,00%    R$ 4.750,25    ',
  'Prev Exemplo Pgbl    R$ -9,90\n-0,51%    R$ 30,00\n1,2%    3.500,00    resgatar    aplicar',
  'Prev Exemplo Vgbl\n-\nNenhum valor\t1.250,25\tresgatar\taplicar',
  'Ações\t-Nenhum valor\t-Nenhum valor\t-Nenhum valor\tcomprar',
  'total investido\tR$ 6.250,25\t',
];

describe('posição consolidada do Itaú', () => {
  it('lê tipos, aplicações e total, conferindo as somas', () => {
    expect(positionGroups(ROWS)).toEqual([
      { name: 'Fundos de Investimento', totalCents: 150000 },
      { name: 'Previdência', totalCents: 475025 },
    ]);
    expect(totalInvested(ROWS)).toBe(625025);
    expect(parsePositions(ROWS)).toEqual([
      { group: 'Fundos de Investimento', product: 'Fundo Exemplo Renda Fixa', cents: 150000 },
      { group: 'Previdência', product: 'Prev Exemplo Pgbl', cents: 350000 },
      { group: 'Previdência', product: 'Prev Exemplo Vgbl', cents: 125025 },
    ]);
    expect(incompleteGroups(ROWS)).toEqual([]);
  });

  it('tipo fechado: aponta o tipo a abrir e não devolve posição', () => {
    const closed = ROWS.filter((r) => !r.includes('Prev Exemplo'));
    expect(incompleteGroups(closed).map((g) => g.name)).toEqual(['Previdência']);
    expect(parsePositions(closed)).toBeNull();
  });

  it('soma que não confere (com o tipo ou com o total) não devolve posição', () => {
    const wrongItem = ROWS.map((r) => r.replace('1.250,25', '1.250,24'));
    expect(parsePositions(wrongItem)).toBeNull();
    const wrongTotal = ROWS.map((r) => r.replace('R$ 6.250,25', 'R$ 6.250,26'));
    expect(parsePositions(wrongTotal)).toBeNull();
    expect(parsePositions(ROWS.slice(0, -1))).toBeNull();
  });

  it('tabela sem tipos não é posição', () => {
    expect(parsePositions(['total investido\tR$ 0,00'])).toBeNull();
    expect(positionGroups([])).toEqual([]);
  });
});
