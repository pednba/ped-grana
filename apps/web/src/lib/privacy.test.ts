import { afterEach, describe, expect, it } from 'vitest';
import { brl, moneyText } from './format';
import { nextPrivacyMode, privacyMode, setPrivacyMode } from './privacy';

afterEach(() => setPrivacyMode('real'));

describe('modo de privacidade', () => {
  it('real → oculto → demonstração → real', () => {
    expect(nextPrivacyMode('real')).toBe('hidden');
    expect(nextPrivacyMode('hidden')).toBe('demo');
    expect(nextPrivacyMode('demo')).toBe('real');
  });

  it('oculto esconde todo valor; demonstração troca por outro coerente; edição segue real', () => {
    expect(brl(123456)).toBe('R$ 1.234,56');
    setPrivacyMode('hidden');
    expect(brl(123456)).toBe('R$ •••••');
    expect(moneyText(123456)).toBe('1.234,56');
    setPrivacyMode('demo');
    expect(privacyMode()).toBe('demo');
    const shown = brl(100000);
    expect(shown).not.toBe('R$ 1.000,00');
    // Mesmo fator em tudo: o dobro continua o dobro.
    const n = (s: string) => Number(s.replace(/[^\d,]/g, '').replace(',', '.'));
    expect(n(brl(200000))).toBeCloseTo(n(shown) * 2, 1);
    expect(moneyText(100000)).toBe('1.000,00');
    expect(JSON.parse(localStorage.getItem('ped.privacy')!).mode).toBe('demo');
    setPrivacyMode('real');
    expect(localStorage.getItem('ped.privacy')).toBeNull();
    expect(brl(100000)).toBe('R$ 1.000,00');
  });
});
