import { describe, expect, it } from 'vitest';
import { parseNotification } from './notification';

// Textos inventados no formato típico dos avisos de banco; os parsers por app virão de amostras reais (2.3).
const n = (title: string, text: string, packageName = 'com.exemplo.banco') => ({ packageName, title, text });

describe('notificações capturadas', () => {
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
    expect(parseNotification(n('Pix recebido', 'Você recebeu R$ 30,00 de FULANO'))).toMatchObject({
      status: 'unrecognized',
      amountCents: 3000,
    });
    expect(parseNotification(n('Novidade', 'Conheça o app')).status).toBe('unrecognized');
  });
});
