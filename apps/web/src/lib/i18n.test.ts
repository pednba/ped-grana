import { afterEach, describe, expect, it } from 'vitest';
import { _setLangForTest, EN, EN_PARTS, t, tn } from './i18n';

describe('i18n', () => {
  afterEach(() => _setLangForTest('pt'));

  it('português é a chave; inglês traduz e cai no português quando falta', () => {
    expect(t('Texto sem tradução {x}', { x: 1 })).toBe('Texto sem tradução 1');
    _setLangForTest('en');
    expect(t('Texto sem tradução')).toBe('Texto sem tradução');
    const [pt, en] = Object.entries(EN)[0]!;
    expect(t(pt)).toBe(en);
    expect(tn(2, '{n} item', '{n} itens')).toBe(EN['{n} itens']?.replace('{n}', '2') ?? '2 itens');
  });

  it('cada tradução usa exatamente as mesmas variáveis do original', () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const bad = Object.entries(EN).filter(([pt, en]) => vars(pt).join() !== vars(en).join());
    expect(bad).toEqual([]);
  });

  it('o mesmo texto não tem traduções diferentes em áreas diferentes', () => {
    const seen = new Map<string, string>();
    const clash: string[] = [];
    for (const dict of Object.values(EN_PARTS))
      for (const [pt, en] of Object.entries(dict)) {
        if (seen.has(pt) && seen.get(pt) !== en) clash.push(`${pt} → ${seen.get(pt)} | ${en}`);
        seen.set(pt, en);
      }
    expect(clash).toEqual([]);
  });

  it('nenhuma tradução vazia', () => {
    expect(Object.entries(EN).filter(([, en]) => !en.trim())).toEqual([]);
  });
});
