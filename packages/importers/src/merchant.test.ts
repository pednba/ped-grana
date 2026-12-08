import { describe, expect, it } from 'vitest';
import { normalizeMerchant, sameMerchant } from './merchant';

describe('normalizador de estabelecimento', () => {
  it.each([
    ['Raia1755               Rio De Janeir Br', 'Raia1755', 'raia1755'],
    ['Raia1755          Rio De Janeir Bra', 'Raia1755', 'raia1755'],
    ['Netflix Entretenimentobarueribra', 'Netflix Entretenimento', 'netflixentretenimento'],
    ['Drogaria Venanciorio De Janeirbra', 'Drogaria Venancio', 'drogariavenancio'],
    ['Dl*99 Ridesao Paulobra', '99 Ride', '99ride'],
    ['Paypal      *Uber Brsao Paulobr', 'Uber Br', 'uberbr'],
    ['Mp *Alessandroribe', 'Alessandroribe', 'alessandroribe'],
    ['Drogaria Ven-ct O Rio De Janeir Bra', 'Drogaria Ven', 'drogariaven'],
    ['Claude.ai Subscription Anthropic.com Us', 'Claude.ai Subscription', 'claudeaisubscription'],
    ['Pagamento Efetuado', 'Pagamento Efetuado', 'pagamentoefetuado'],
    [
      'Mercadolivre*mercadolivso Paulo      Br',
      'Mercadolivre*mercadolivso Paulo',
      'mercadolivremercadolivsopaulo',
    ],
  ])('%s', (raw, name, key) => {
    expect(normalizeMerchant(raw)).toMatchObject({ name, key });
  });

  it('reconhece o adquirente', () => {
    expect(normalizeMerchant('Pg *Petfarma Come').acquirer).toBe('pg');
    expect(normalizeMerchant('Raia1755').acquirer).toBeNull();
  });

  it('compara estabelecimentos truncados de jeitos diferentes', () => {
    expect(sameMerchant('Drogaria Venancio ', 'Drogaria Venanciorio De Janeirbra')).toBe(true);
    expect(
      sameMerchant('Claude.ai Subscription San Francisco Us', 'Claude.ai Subscription Anthropic.com Us'),
    ).toBe(true);
    expect(sameMerchant('Raia1755', 'Raia2693')).toBe(false);
    expect(sameMerchant('Ag7', 'Ag8')).toBe(false);
  });
});
