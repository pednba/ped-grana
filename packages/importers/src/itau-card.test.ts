import { describe, expect, it } from 'vitest';
import { makeXlsx, serial } from './__fixtures__/xlsx';
import { brlTextToCents, classifyCardLine, parseForeign, parseItauCardXlsx } from './itau-card';
import { FormatError } from './xlsx';

const HEAD = [
  '',
  'Data',
  'Lançamento',
  'Parcelamento',
  'Valor',
  '',
  'Titularidade',
  'Nome',
  'Tipo do cartão',
  'Número do cartão',
];

function fatura(opts: { status?: string; total?: number; lines?: (string | number | null)[][] } = {}) {
  const rows: Record<number, (string | number | null)[]> = {
    3: [null, 'Nome', 'FULANO DE TAL'],
    8: [null, opts.status ?? 'Fatura Paga - Março/2026'],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [
      null,
      'Itau Uniclass Black Mastercard - final 1234',
      null,
      'Você pagou R$\u00a01.000,00 de  ',
      null,
      null,
      opts.total ?? 1234.56,
      null,
      serial('2026-03-05'),
    ],
    13: [null, 'Lançamentos'],
    14: HEAD,
  };
  (opts.lines ?? []).forEach((l, i) => (rows[15 + i] = l));
  const n = 15 + (opts.lines?.length ?? 0);
  rows[n + 1] = [null, null, null, 'Subtotal  '];
  rows[n + 4] = [null, 'Importante saber'];
  return makeXlsx(rows);
}

const line = (
  date: string,
  desc: string,
  value: number,
  extra: { parcela?: string; fx?: string; adic?: boolean; tipo?: string; final?: string } = {},
) => [
  null,
  serial(date),
  desc,
  extra.parcela ?? null,
  value,
  extra.fx ?? null,
  extra.adic ? 'Adicional' : 'Titular',
  extra.adic ? 'DEPENDENTE' : 'FULANO',
  extra.tipo ?? 'Físico',
  `****${extra.final ?? '1234'}`,
];

describe('fatura Itaú em Excel', () => {
  it('lê cabeçalho, linhas e confere o total', () => {
    const f = parseItauCardXlsx(
      fatura({
        total: 1234.56,
        lines: [
          line('2026-02-03', 'Pagamento Efetuado', -900),
          line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', 100, { parcela: 'Parcela 2 de 5' }),
          line('2026-02-01', 'Netflix.comsao Paulobra', 1000.6, {
            tipo: 'Virtual recorrente',
            final: '5555',
          }),
          line('2026-02-02', 'Claude.ai Subscription Anthropic.com Us', 117.49, {
            fx: 'USD\u00a020,00 \n(cotação R$\u00a05,87)',
          }),
          line('2026-02-02', 'Iof Compra Internacional', 4.11),
          line('2026-02-05', 'Drogaria', 12.38, { adic: true, final: '7777' }),
          line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', -0.02),
        ],
      }),
    );
    expect(f).toMatchObject({
      status: 'paid',
      referenceMonth: '2026-03',
      cardName: 'Itau Uniclass Black Mastercard',
      cardLast4: '1234',
      totalCents: 123456,
      paidCents: 100000,
      dueDate: '2026-03-05',
      computedTotalCents: 123456,
      integrity: 'ok',
    });
    expect(f.lines.map((l) => l.kind)).toEqual([
      'card_payment',
      'installment',
      'purchase',
      'purchase',
      'iof',
      'purchase',
      'refund',
    ]);
    expect(f.lines[1]).toMatchObject({
      installment: { number: 2, total: 5 },
      purchaseDate: '2026-01-10',
      row: 16,
    });
    expect(f.lines[2]).toMatchObject({
      plasticKind: 'virtual_recurring',
      plasticLast4: '5555',
      holder: 'titular',
    });
    expect(f.lines[3]!.foreign).toEqual({ currency: 'USD', amountCents: 2000, rate: 5.87 });
    expect(f.lines[5]).toMatchObject({
      holder: 'adicional',
      plasticKind: 'additional',
      holderName: 'DEPENDENTE',
    });
    expect(f.lines).toHaveLength(7); // subtotal e rodapé ignorados
  });

  it('fatura aberta e divergência de total', () => {
    const f = parseItauCardXlsx(
      fatura({
        status: 'Fatura Aberta - Dezembro/2026',
        total: 50,
        lines: [line('2026-11-28', 'Mercado', 49.99)],
      }),
    );
    expect(f).toMatchObject({
      status: 'open',
      referenceMonth: '2026-12',
      integrity: 'mismatch',
      computedTotalCents: 4999,
    });
  });

  it('recusa planilha sem os elementos da fatura', () => {
    expect(() => parseItauCardXlsx(makeXlsx({ 1: ['qualquer'] }))).toThrow(FormatError);
    expect(() => parseItauCardXlsx(fatura({ status: 'Fatura Paga - Brumário/2026' }))).toThrow('mês');
  });

  it('classifica os rótulos especiais', () => {
    expect(classifyCardLine('Pagamento Com Saldo', -10, false)).toBe('card_payment');
    expect(classifyCardLine('Pagamento Debito Automatico', -10, false)).toBe('card_payment');
    expect(classifyCardLine('Estorno Custo De Iof', -10, false)).toBe('iof_refund');
    expect(classifyCardLine('Iof De Financiamento', 10, false)).toBe('iof');
    expect(classifyCardLine('Juros De Mora', 10, false)).toBe('interest');
    expect(classifyCardLine('Multa Por Atraso', 10, false)).toBe('fee');
    expect(classifyCardLine('Encargos De Atraso', 10, false)).toBe('fee');
    expect(classifyCardLine('Controle De Saldo', 0, false)).toBe('credit_adjustment');
    expect(classifyCardLine('Cancelamento Parcial De Compra - Rappi', -10, false)).toBe('partial_refund');
    expect(classifyCardLine('Anuidade Diferenciada', 10, false)).toBe('annual_fee');
  });

  it('converte textos de valor', () => {
    expect(brlTextToCents('Você pagou R$\u00a012.345,67 de')).toBe(1234567);
    expect(() => brlTextToCents('nada')).toThrow(FormatError);
    expect(parseForeign('EUR 1.000,00 (cotação R$ 6,1234)')).toEqual({
      currency: 'EUR',
      amountCents: 100000,
      rate: 6.1234,
    });
    expect(parseForeign('sem moeda')).toBeNull();
  });
});
