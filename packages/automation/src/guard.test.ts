import { describe, expect, it } from 'vitest';
import { FakePage } from './__fixtures__/fake-page.js';
import { FORBIDDEN_TERMS, ITAU_ALLOWED_HOSTS, isHostAllowed, RobotStop, SafetyGuard } from './guard.js';
import { findTerm } from './text.js';

const guard = () => new SafetyGuard({ allowedHosts: ITAU_ALLOWED_HOSTS, forbiddenTerms: FORBIDDEN_TERMS });

describe('hosts permitidos', () => {
  it('aceita o domínio do Itaú e subdomínios, só em https', () => {
    expect(isHostAllowed('https://www.itau.com.br/', ITAU_ALLOWED_HOSTS)).toBe(true);
    expect(isHostAllowed('https://internetpf5.itau.com.br/router-app/x?y=1', ITAU_ALLOWED_HOSTS)).toBe(true);
    expect(isHostAllowed('https://itau.com.br', ITAU_ALLOWED_HOSTS)).toBe(true);
    expect(isHostAllowed('http://www.itau.com.br/', ITAU_ALLOWED_HOSTS)).toBe(false);
  });

  it('recusa imitações e truques de URL', () => {
    for (const url of [
      'https://itau.com.br.evil.example/',
      'https://falsoitau.com.br/',
      'https://user@evil.example/?https://www.itau.com.br',
      'https://www.itau.com.br:8443/',
      'https://www.itau.com.br@evil.example/',
      'nao é url',
    ]) {
      expect(isHostAllowed(url, ITAU_ALLOWED_HOSTS), url).toBe(false);
    }
  });

  it('a lista é configurável', () => {
    expect(isHostAllowed('https://www.itaucard.com.br/', ITAU_ALLOWED_HOSTS)).toBe(false);
    expect(isHostAllowed('https://www.itaucard.com.br/', [...ITAU_ALLOWED_HOSTS, 'itaucard.com.br'])).toBe(
      true,
    );
  });

  it('navegação para host fora da lista para tudo com host_not_allowed', async () => {
    const g = guard();
    const page = new FakePage();
    g.watch(page);
    page.navigate({ url: 'https://www.itau.com.br/' });
    expect(g.reason).toBeNull();
    page.navigate({ url: 'https://evil.example/login' });
    expect(g.reason).toBe('host_not_allowed');
    await expect(g.stopped).rejects.toBeInstanceOf(RobotStop);
  });
});

describe('termos proibidos', () => {
  it('compara sem acento, sem caixa e por palavra inteira', () => {
    expect(findTerm('TRANSFERÊNCIA entre contas', FORBIDDEN_TERMS)).toBe('transferencia');
    expect(findTerm('Área Pix', FORBIDDEN_TERMS)).toBe('pix');
    expect(findTerm('Confirmar pagamento', FORBIDDEN_TERMS)).toBe('confirmar pagamento');
    expect(findTerm('Pagar fatura', FORBIDDEN_TERMS)).toBe('pagar');
    expect(findTerm('pixel art', FORBIDDEN_TERMS)).toBeNull();
    expect(findTerm('Faturas do cartão', FORBIDDEN_TERMS)).toBeNull();
  });

  it('depois do login, título principal com termo proibido para com forbidden_page', async () => {
    const g = guard();
    const page = new FakePage();
    g.watch(page);
    page.navigate({
      url: 'https://www.itau.com.br/',
      elements: [{ role: 'heading', name: 'Pix', level: 1 }],
    });
    expect(g.reason).toBeNull(); // durante o login só os hosts são conferidos
    g.enableContentChecks();
    await expect(g.inspect(page)).rejects.toMatchObject({ reason: 'forbidden_page' });
    expect(g.reason).toBe('forbidden_page');
  });

  it('atalhos da página inicial (títulos de seção "pagamentos") não param o robô', async () => {
    const g = guard();
    const page = new FakePage();
    g.enableContentChecks();
    page.navigate({
      url: 'https://internetpf6.itau.com.br/router-app/router',
      elements: [
        { role: 'heading', name: 'Esta é sua página inicial', level: 1 },
        { role: 'heading', name: 'pagamentos', level: 2 },
      ],
    });
    await expect(g.inspect(page)).resolves.toBeUndefined();
    expect(() => g.checkLabel('pagamentos')).toThrow(RobotStop);
  });

  it('caminho da URL com termo proibido também para', () => {
    const g = guard();
    g.enableContentChecks();
    expect(() => g.checkUrl('https://www.itau.com.br/pagamentos/boleto')).toThrow(RobotStop);
  });
});
