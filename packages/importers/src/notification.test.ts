import { describe, expect, it } from 'vitest';
import { parseNotification } from './notification';

// Textos inventados no formato típico dos avisos de banco; os parsers por app virão de amostras reais (2.3).
const n = (title: string, text: string, packageName = 'com.exemplo.banco') => ({ packageName, title, text });

describe('notificações capturadas', () => {
  it('app do Itaú: lê o nome do cartão e não toma a data por estabelecimento', () => {
    expect(
      parseNotification(
        n(
          'Compra aprovada',
          'Compra de R$ 69,98 aprovada no dia 15/12 às 17:20 no cartão Uniclass',
          'com.itau',
        ),
      ),
    ).toMatchObject({
      status: 'purchase',
      amountCents: 6998,
      merchant: null,
      cardLabel: 'Uniclass',
      institution: 'itau',
    });
    // Formato real com loja: "seu cartão Itau" é só o banco, não um nome de cartão.
    expect(
      parseNotification(
        n(
          'Sua compra foi aprovada',
          'Olá! Compra aprovada de R$ 51,00 em VALDECI TOL no dia 08/04 às 09:48 no seu cartão Itau. Boas compras.',
          'com.itau',
        ),
      ),
    ).toMatchObject({ cardLabel: null, amountCents: 5100 });
    // Com estabelecimento e final do cartão, nada muda.
    expect(
      parseNotification(
        n('Compra aprovada', 'Compra de R$ 51,00 aprovada em VALDECI TOL, cartão final 7930.', 'com.itau'),
      ),
    ).toMatchObject({ merchant: 'VALDECI TOL', cardLast4: '7930', cardLabel: null });
  });

  it('compra aprovada com valor, cartão e estabelecimento', () => {
    expect(
      parseNotification(
        n('Compra aprovada', 'Compra de R$ 1.234,56 aprovada em PADARIA BOM PAO, cartão final 1234.'),
      ),
    ).toMatchObject({
      status: 'purchase',
      amountCents: 123456,
      merchant: 'PADARIA BOM PAO',
      cardLast4: '1234',
    });
    expect(
      parseNotification(n('Você pagou R$ 25,90', 'no MERCADO CENTRAL com o cartão terminado em 9876')),
    ).toMatchObject({
      status: 'purchase',
      amountCents: 2590,
      merchant: 'MERCADO CENTRAL',
      cardLast4: '9876',
    });
  });

  it('sem estabelecimento ainda é compra', () => {
    expect(parseNotification(n('Pagamento realizado', 'R$ 10,00'))).toMatchObject({
      status: 'purchase',
      amountCents: 1000,
      merchant: null,
    });
  });

  it('códigos, recusas e avisos de fatura são ignorados', () => {
    expect(parseNotification(n('Seu código', 'Use o código 123456 para entrar')).status).toBe('ignored');
    expect(parseNotification(n('Compra recusada', 'Compra de R$ 50,00 em LOJA X foi recusada')).status).toBe(
      'ignored',
    );
    expect(parseNotification(n('Fatura', 'Sua fatura fechou: R$ 900,00')).status).toBe('ignored');
  });

  it('o resto fica não reconhecido, com o que der para extrair', () => {
    expect(parseNotification(n('Saldo', 'Seu saldo é R$ 30,00'))).toMatchObject({
      status: 'unrecognized',
      amountCents: 3000,
    });
    expect(parseNotification(n('Pix recebido', 'Você recebeu R$ 30,00 de FULANO'))).toMatchObject({
      status: 'pix_in',
      merchant: 'FULANO',
    });
    expect(parseNotification(n('Novidade', 'Conheça o app')).status).toBe('unrecognized');
  });

  // Formatos reais (12/12/2026), com nomes e documentos trocados.
  describe('Samsung Wallet e SMS do Itaú', () => {
    const wallet = (title: string, text: string) => n(title, text, 'com.samsung.android.spay');
    const sms = (text: string) => n('29040', text, 'com.google.android.apps.messaging');

    it('aviso só com título, sem texto, é ignorado', () => {
      expect(parseNotification(wallet('Samsung Wallet', '')).status).toBe('ignored');
    });

    it('compra na carteira: título é o cartão, texto é loja e valor', () => {
      expect(
        parseNotification(wallet('Itau Personnalite Visa Infinite', 'CINEMA CENTRO R$ 45,50')),
      ).toMatchObject({
        status: 'purchase',
        amountCents: 4550,
        merchant: 'CINEMA CENTRO',
        cardLabel: 'Itau Personnalite Visa Infinite',
        cardLast4: null,
        institution: 'itau',
      });
    });

    it('Pix pago pela carteira, com e sem nome', () => {
      expect(
        parseNotification(wallet('Pagamento via Pix concluído', 'R$ 52,00 foi pago a CINEMA CENTRO.')),
      ).toMatchObject({ status: 'pix_out', amountCents: 5200, merchant: 'CINEMA CENTRO', institution: null });
      expect(
        parseNotification(wallet('Pagamento via Pix concluído', 'R$ 5,00 foi pago a ----------.')),
      ).toMatchObject({ status: 'pix_out', amountCents: 500, merchant: null });
    });

    it('SMS do Itaú: Pix enviado e recebido', () => {
      expect(
        parseNotification(
          sms('Itau: Pix enviado no valor de R$ 1.052,00 para LOJA EXEMPLO LTDA, CNPJ 00.000.000/0001-00.'),
        ),
      ).toMatchObject({
        status: 'pix_out',
        amountCents: 105200,
        merchant: 'LOJA EXEMPLO LTDA',
        institution: 'itau',
      });
      expect(
        parseNotification(sms('Itau: Pix recebido no valor de R$ 26,00 de Fulano, CPF XXX.000.000-XX.')),
      ).toMatchObject({ status: 'pix_in', amountCents: 2600, merchant: 'Fulano', institution: 'itau' });
    });

    it('Pix agendado ou devolvido não vira lançamento', () => {
      expect(parseNotification(sms('Itau: Pix agendado no valor de R$ 10,00 para Fulano.')).status).toBe(
        'ignored',
      );
    });
  });
});
