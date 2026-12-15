import { describe, expect, it } from 'vitest';
import { parseFile } from './detect';
import { classifyMemo, matchCardByHint } from './memo';
import { decodeOfx, ofxAmount, parseOfx } from './ofx';
import { FormatError } from './xlsx';

const sgml = (body: string) =>
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<ACCTID>1234567890\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20261101000000[-03:EST]\r\n<DTEND>20261130000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>1500.25\r\n<DTASOF>20261130000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const trn = (type: string, date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>${type}\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<CHECKNUM>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;

/** Codifica em windows-1252 (só latin-1 nos testes). */
const cp1252 = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));

describe('OFX', () => {
  it('lê o SGML do Itaú em windows-1252', () => {
    const f = parseOfx(
      cp1252(
        sgml(
          trn('DEBIT', '20261103', '-12.50', '2026110300001', 'PIX QRS PADARIA SÃO 03/11') +
            trn('CREDIT', '20261105', '3000.00', '2026110500001', 'REMUNERACAO SALARIO'),
        ),
      ),
    );
    expect(f).toMatchObject({
      bankId: '0341',
      accountId: '1234567890',
      accountType: 'CHECKING',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      ledgerBalanceCents: 150025,
      ledgerBalanceDate: '2026-11-30',
    });
    expect(f.transactions).toEqual([
      {
        type: 'DEBIT',
        postedDate: '2026-11-03',
        amountCents: -1250,
        fitId: '2026110300001',
        checkNum: '2026110300001',
        memo: 'PIX QRS PADARIA SÃO 03/11',
        name: null,
      },
      expect.objectContaining({ amountCents: 300000, memo: 'REMUNERACAO SALARIO' }),
    ]);
    expect(parseFile(cp1252(sgml(''))).format).toBe('ofx');
  });

  it('lê OFX 2 em XML', () => {
    const xml = new TextEncoder().encode(
      '<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF><BANKACCTFROM><BANKID>260</BANKID><ACCTID>99</ACCTID></BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261201</DTPOSTED><TRNAMT>-1,5</TRNAMT><FITID>a1</FITID><MEMO>Café &amp; pão</MEMO></STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    );
    const f = parseOfx(xml);
    expect(f.transactions[0]).toMatchObject({
      amountCents: -150,
      memo: 'Café & pão',
      postedDate: '2026-12-01',
    });
    expect(f.ledgerBalanceCents).toBeNull();
  });

  it('recusa arquivos inválidos', () => {
    expect(() => parseOfx(cp1252('<OFX><CREDITCARDMSGSRSV1><CCSTMTRS></CCSTMTRS>'))).toThrow('cartão');
    expect(() => parseOfx(cp1252('<OFX><STMTRS><BANKTRANLIST></BANKTRANLIST></STMTRS>'))).toThrow('conta');
    expect(() => parseOfx(cp1252(sgml(trn('DEBIT', '20261103', 'abc', '1', 'X'))))).toThrow(FormatError);
    expect(() => parseFile(cp1252('%PDF-1.4'))).toThrow('PDF');
    expect(() => parseFile(cp1252('nome;valor'))).toThrow('formato não reconhecido');
    expect(ofxAmount('-1.234,56')).toBe(-123456);
    expect(ofxAmount('1234')).toBe(123400);
  });
});

describe('classificador do MEMO', () => {
  it.each([
    ['PIX QRS GIOVANNI CA12 34', 'debit', 'pix_out', 'personal', 'GIOVANNI CA12 34'],
    ['PIX TRANSF MONICA 03/12', 'credit', 'pix_in', 'income', 'MONICA'],
    ['DEV PIX Fulano12 34', 'credit', 'pix_refund', 'personal', 'Fulano12 34'],
    ['PAY RAIA1', 'debit', 'debit', 'personal', 'RAIA1'],
    ['PAG BOLETO CONDOMINIO', 'debit', 'bill_payment', 'personal', 'CONDOMINIO'],
    ['DA LIGHT 12345', 'debit', 'bill_payment', 'personal', 'LIGHT 12345'],
    ['INT VIVO', 'debit', 'bill_payment', 'personal', 'VIVO'],
    ['FATURA PAGA Itau Uniclas', 'debit', 'card_payment', 'transfer', undefined],
    ['REMUNERACAO SALARIO', 'credit', 'salary', 'income', undefined],
    ['JUROS POUP', 'credit', 'investment_yield', 'income', undefined],
    ['BO CASHBACK COMBINAQUI', 'credit', 'cashback', 'income', undefined],
    ['PREMIO VGBL', 'debit', 'investment_contribution', 'investment', undefined],
    ['APLICACAO CDB DI', 'debit', 'investment_contribution', 'investment', undefined],
    ['INT RESGATE CREDBANCOR', 'credit', 'investment_redemption', 'investment', undefined],
    ['AG RESGATE CREDBANCOR', 'credit', 'investment_redemption', 'investment', undefined],
    ['APLICACAO CREDBANCOR AG', 'debit', 'investment_contribution', 'investment', undefined],
    ['AG APLICACAO CDB', 'debit', 'investment_contribution', 'investment', undefined],
    ['APLIC AG SP 500 GANHO', 'debit', 'investment_contribution', 'investment', undefined],
    ['COR COMP CDB BANCO C6 C', 'debit', 'investment_contribution', 'investment', undefined],
    ['COR COMP COE ITAU UNIBA', 'debit', 'investment_contribution', 'investment', undefined],
    ['COR VEND CDB BANCO C6 C', 'credit', 'investment_redemption', 'investment', undefined],
    ['ESTORNO APLICACAO CDB', 'credit', 'investment_redemption', 'investment', undefined],
    ['SEGURO CARTAO', 'debit', 'tariff', 'personal', undefined],
    ['PERS INFINIT 1234 5678', 'debit', 'card_payment', 'transfer', undefined],
    ['IOF', 'debit', 'iof', 'personal', undefined],
    ['INT DARF', 'debit', 'tax', 'personal', undefined],
    ['PGTO INSS 12345', 'credit', 'transfer_in', 'income', undefined],
    ['TED 104.1234FULANO', 'credit', 'transfer_in', 'income', '104.1234FULANO'],
    ['ALGO NOVO', 'debit', 'debit', 'personal', undefined],
    ['ALGO NOVO', 'credit', 'other', 'income', undefined],
    // NuConta
    [
      'Transferência enviada pelo Pix - Maria Exemplo - •••.123.456-•• - BANCO EXEMPLO S.A. (0001) Agência: 1 Conta: 12345-6',
      'debit',
      'pix_out',
      'personal',
      'Maria Exemplo',
    ],
    [
      'Transferência recebida pelo Pix - João Exemplo - •••.654.321-••',
      'credit',
      'pix_in',
      'income',
      'João Exemplo',
    ],
    [
      'Transferência Recebida - Empresa Exemplo Ltda - 12.345.678/0001-90',
      'credit',
      'transfer_in',
      'income',
      'Empresa Exemplo Ltda',
    ],
    ['Aplicação RDB', 'debit', 'investment_contribution', 'investment', undefined],
    ['Resgate RDB', 'credit', 'investment_redemption', 'investment', undefined],
    ['Dinheiro guardado', 'debit', 'investment_contribution', 'investment', undefined],
    ['Pagamento de fatura', 'debit', 'card_payment', 'transfer', undefined],
    ['Compra no débito - Padaria Exemplo', 'debit', 'debit', 'personal', 'Padaria Exemplo'],
    [
      'Pagamento de boleto efetuado - Condomínio Exemplo',
      'debit',
      'bill_payment',
      'personal',
      'Condomínio Exemplo',
    ],
  ] as const)('%s (%s)', (memo, dir, kind, treatment, party) => {
    const r = classifyMemo(memo, dir);
    expect(r).toMatchObject({ kind, treatment });
    expect(r.counterparty).toBe(party);
  });

  it('acha o cartão pago pelo produto', () => {
    const cards = [
      { id: 'u', name: 'Itau Uniclass Black Mastercard' },
      { id: 'm', name: 'Personnalite Mult Black Mastercard' },
      { id: 'v', name: 'Itaú Personnalite Infinite Visa' },
    ];
    expect(classifyMemo('FATURA PAGA Itau Uniclas', 'debit').cardHint).toBe('Itau Uniclas');
    expect(matchCardByHint('Itau Uniclas', cards)).toEqual(['u']);
    expect(matchCardByHint('PERSON MULTI', cards)).toEqual(['m']);
    expect(matchCardByHint('ITAU PERSON VS INFIN', cards)).toEqual(['v']);
    expect(matchCardByHint('PERSONNALITE', cards)).toEqual(['m', 'v']);
    expect(matchCardByHint('XYZ', cards)).toEqual([]);
    // Débito automático da fatura do Personnalité: o texto do banco já aponta o cartão.
    expect(matchCardByHint(classifyMemo('PERS INFINIT 1234 5678', 'debit').cardHint!, cards)).toEqual(['v']);
  });
});

describe('decodeOfx', () => {
  it('lê UTF-8 quando o cabeçalho diz ENCODING:UTF-8 (Nubank) ou quando os bytes são UTF-8 válido', () => {
    const body = '<MEMO>Transferência recebida';
    const utf8 = (h: string) => new TextEncoder().encode(`${h}\r\n\r\n${body}`);
    expect(decodeOfx(utf8('OFXHEADER:100\r\nENCODING:UTF-8\r\nCHARSET:NONE'))).toContain(body);
    expect(decodeOfx(utf8('OFXHEADER:100\r\nCHARSET:NONE'))).toContain(body);
    const latin = Uint8Array.from(`OFXHEADER:100\r\nCHARSET:1252\r\n\r\n${body}`, (c) => c.charCodeAt(0));
    expect(decodeOfx(latin)).toContain(body);
  });
});
