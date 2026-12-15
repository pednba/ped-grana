/**
 * Idiomas da interface: português (original) e inglês.
 *
 * O texto em português é a própria chave: `t('Salvar')` devolve a tradução do dicionário do idioma ativo ou,
 * se faltar, o português. Assim um texto novo nunca quebra a tela, só aparece sem tradução.
 * Variáveis entram como `{nome}`: `t('Versão {v}', { v: '0.2.1' })`.
 *
 * O idioma fica no aparelho (localStorage) e trocar recarrega a página: os componentes leem `t()` direto,
 * sem contexto do React. Os dicionários ficam em `src/i18n/<idioma>/*.ts` (um arquivo por área da tela).
 */
export type Lang = 'pt' | 'en';
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'pt', label: 'Português' },
  { id: 'en', label: 'English' },
];
const KEY = 'ped:lang';

type Dict = Record<string, string>;
const modules = import.meta.glob<{ default: Dict }>('../i18n/en/*.ts', { eager: true });
/** Dicionários por área (para o teste de conflito entre áreas). */
export const EN_PARTS: Record<string, Dict> = Object.fromEntries(
  Object.entries(modules).map(([path, m]) => [path, m.default]),
);
/** Dicionário inglês inteiro (todas as áreas juntas). */
export const EN: Dict = Object.assign({}, ...Object.values(modules).map((m) => m.default));

function stored(): Lang | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'pt' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

let lang: Lang = stored() ?? 'pt';

export const getLang = (): Lang => lang;
/** Já escolheu o idioma neste aparelho (a primeira abertura pergunta). */
export const hasChosenLang = (): boolean => stored() !== null;
/** Idioma sugerido na primeira abertura, pelo idioma do aparelho. */
export const suggestedLang = (): Lang =>
  typeof navigator !== 'undefined' && /^pt\b/i.test(navigator.language) ? 'pt' : 'en';

/** Grava a escolha; com `reload` (padrão) recarrega para a tela inteira trocar de idioma. */
export function setLang(l: Lang, reload = true): void {
  // Na primeira escolha o idioma já é o padrão ('pt'): recarrega mesmo assim, para sair da tela de escolha.
  const first = stored() === null;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* sem armazenamento: vale só nesta página */
  }
  const changed = l !== lang;
  lang = l;
  if (reload && (changed || first)) location.reload();
}

/** Só para testes: troca o idioma sem gravar nem recarregar. */
export const _setLangForTest = (l: Lang) => {
  lang = l;
};

const fill = (s: string, vars?: Record<string, string | number>) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

/** Texto no idioma ativo (a chave é o português). */
export function t(pt: string, vars?: Record<string, string | number>): string {
  return fill(lang === 'en' ? (EN[pt] ?? pt) : pt, vars);
}

/** Singular ou plural pelo número (`{n}` disponível nos dois). */
export function tn(n: number, one: string, many: string, vars?: Record<string, string | number>): string {
  return t(n === 1 ? one : many, { n, ...vars });
}

/** Traduz no lugar os valores de um mapa de rótulos vindo de @ped/shared (chamado uma vez, na partida). */
export function localizeMap(map: Record<string, string>): void {
  if (lang !== 'en') return;
  for (const k of Object.keys(map)) map[k] = EN[map[k]!] ?? map[k]!;
}

/** Locale para Intl (datas por extenso etc.). */
export const intlLocale = (): string => (lang === 'en' ? 'en-GB' : 'pt-BR');
