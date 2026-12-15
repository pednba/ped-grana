/** Texto sem acento, minúsculo e com pontuação trocada por espaço (para comparar termos). */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Código de etapa para o servidor (`^[a-z0-9_]{1,40}$`): só nomes que o próprio robô procura (nunca
 * texto lido do banco), sem acento e com `_`.
 */
export function stepCode(...parts: string[]): string {
  return normalizeText(parts.join(' ')).replace(/ /g, '_').slice(0, 40).replace(/_+$/, '') || 'passo';
}

/** Primeiro termo encontrado como palavra inteira (sem acento, sem caixa), ou null. */
export function findTerm(text: string, terms: readonly string[]): string | null {
  const haystack = ` ${normalizeText(text)} `;
  for (const term of terms) {
    const needle = normalizeText(term);
    if (needle && haystack.includes(` ${needle} `)) return term;
  }
  return null;
}

const MAX_LABEL = 60;

/**
 * Nome acessível pronto para o arquivo de reconhecimento: valores em R$ e sequências de dígitos viram
 * `#`, e-mails viram `@`; textos longos são descartados (costumam ser conteúdo, não navegação).
 */
export function maskLabel(raw: string): string | null {
  let text = raw.replace(/\s+/g, ' ').trim();
  text = text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '@');
  text = text.replace(/(R\$|US\$|\$)\s*-?\s*\d[\d.,]*/gi, '$1 #');
  text = text.replace(/\d(?:[\d.,]*\d)?/g, '#');
  if (!text || text.length > MAX_LABEL) return null;
  return text;
}

/** Caminho da URL sem query string nem fragmento, com números e identificadores longos mascarados. */
export function sanitizePath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const segments = parsed.pathname.split('/').map((segment) => {
    if (!segment) return '';
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // segmento mal codificado: segue como veio
    }
    if (decoded.length > 24) return ':id';
    const masked = maskLabel(decoded) ?? ':id';
    return masked.replace(/[^\w#@:.~-]/g, '_');
  });
  return segments.join('/') || '/';
}

/** Nome de arquivo seguro para gravar no disco (sem diretórios nem caracteres reservados do Windows). */
export function safeFileName(name: string, fallback = 'arquivo'): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = [...base]
    .map((char) => (char.charCodeAt(0) < 0x20 || '<>:"|?*'.includes(char) ? '_' : char))
    .join('')
    .replace(/^\.+/, '')
    .trim();
  return (cleaned || fallback).slice(0, 120);
}
