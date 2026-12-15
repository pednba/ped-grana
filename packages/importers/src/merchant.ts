/**
 * Normalizador de estabelecimento (documento interno 2.4.1). As descrições do Itaú chegam em vários formatos:
 * colunas fixas ("Raia1755               Rio De Janeir Br"), cidade colada ("Netflix.comsao Paulobra"),
 * truncadas em 18 caracteres e com prefixo de adquirente ("Mp *Fulano", "Paypal      *Uber").
 * O objetivo não é acertar a cidade, e sim produzir um nome legível e uma chave estável para agrupar
 * e vincular estornos à compra original.
 */

const COUNTRY = /(?:^|\s+)(?:br|bra|us|usa|gb|ie|pt|pr|mlt|nl|de|fr|es|ca|sg|lu)$/i;
const GLUED_COUNTRY = /(?<=[a-z.])(?:br|bra)$/;

/** Cidades vistas (truncadas pelo banco). Comparadas sem acento e em minúsculas, como sufixo. */
const CITIES = [
  'rio de janeiro',
  'rio de janeir',
  'rio de janei',
  'rio de jane',
  'rio de jan',
  'rio de ja',
  'rio de j',
  'rio janeiro',
  'rio jane',
  'sao paulo',
  'sao goncalo',
  'sao caetano d',
  'sao pedro da',
  'barueri',
  'osasco',
  'niteroi',
  'belo horizont',
  'cabo frio',
  'santo andr',
  'santa barbara',
  'matao',
  'franca',
  'jau',
  'miguelopolis',
  'duque de caxi',
  'petropolis',
  'curitiba',
  'campinas',
  'lisbon',
  'london',
  'san juan',
  'san francisco',
  'chesterbrook',
  'st. julians',
  'lanarca',
];

/** Prefixos de adquirente/carteira: o estabelecimento real vem depois do asterisco. */
const ACQUIRERS = new Set([
  'mp',
  'pg',
  'paypal',
  'ifd',
  'dl',
  'dm',
  'ppro',
  'hna',
  'ec',
  'pag',
  'apx',
  'pagseguro',
  'sumup',
  'ebanx',
  'eventim',
]);

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export interface Merchant {
  /** Nome legível, sem cidade/país e sem adquirente. */
  name: string;
  /** Chave de agrupamento: minúsculas, sem acento, só letras e dígitos. */
  key: string;
  /** Adquirente/carteira, quando reconhecido ("mp", "paypal"…). */
  acquirer: string | null;
}

function stripLocation(raw: string): string {
  // colunas fixas: estabelecimento (22) + cidade (13) + país
  const fixed = /^(.{22}) .{13} ?[A-Za-z]{2,3}$/.exec(raw);
  let s = (fixed ? fixed[1]! : raw).replace(/\s+\*/g, '*').trimEnd();
  if (fixed) return s.trim();
  if (/\s{2,}/.test(s)) s = s.split(/\s{2,}/)[0]!;
  const spacedCountry = COUNTRY.exec(s);
  if (spacedCountry && /\s/.test(spacedCountry[0])) s = s.slice(0, spacedCountry.index);
  else if (GLUED_COUNTRY.test(s)) s = s.replace(GLUED_COUNTRY, '');
  const f = fold(s);
  for (const city of CITIES) {
    if (f.endsWith(city) && f.length > city.length + 2) return s.slice(0, s.length - city.length).trim();
  }
  return s.trim();
}

export function normalizeMerchant(description: string): Merchant {
  const clean = description.replace(/\u00a0/g, ' ').trim();
  let base = stripLocation(clean)
    .replace(/\s*-\s*ct\b.*$/i, '') // "Drogaria Ven-ct O" (sufixo de terminal)
    .replace(/-ct$/i, '');
  let acquirer: string | null = null;
  const star = /^([\w.]+)\s*\*\s*(.+)$/.exec(base);
  if (star && ACQUIRERS.has(fold(star[1]!))) {
    acquirer = fold(star[1]!);
    base = star[2]!;
  }
  const name = base.replace(/\s+/g, ' ').trim() || clean;
  const key = fold(name).replace(/[^a-z0-9]/g, '');
  return { name, key: key || fold(clean).replace(/[^a-z0-9]/g, ''), acquirer };
}

/**
 * Duas descrições referem-se ao mesmo estabelecimento? Como o banco trunca de jeitos diferentes, compara
 * o prefixo comum das chaves (mínimo de 6 caracteres, ou a chave inteira se for menor).
 */
export function sameMerchant(a: string, b: string): boolean {
  const ka = normalizeMerchant(a).key;
  const kb = normalizeMerchant(b).key;
  if (!ka || !kb) return false;
  const n = Math.min(ka.length, kb.length);
  if (n < 6) return ka === kb;
  return ka.slice(0, n) === kb.slice(0, n);
}
