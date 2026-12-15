/**
 * Dinheiro sempre em centavos inteiros (nunca float). Ver documento interno 2.1.
 */
export type Cents = number & { readonly __cents: unique symbol };

export function cents(value: number): Cents {
  if (!Number.isSafeInteger(value)) throw new RangeError(`centavos devem ser inteiros: ${value}`);
  return (value + 0) as Cents; // normaliza -0
}

export function sum(values: readonly Cents[]): Cents {
  let total = 0;
  for (const v of values) total += v;
  return cents(total);
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** 123456 → "R$ 1.234,56" (espaço normal, não o NBSP do Intl). */
export function formatBRL(value: Cents): string {
  return BRL.format(value / 100).replace(/\u00a0/g, ' ');
}

/**
 * Converte texto em reais para centavos sem passar por float.
 * Aceita "1.234,56", "1234,56", "-12,3", "R$ 10", "1234.56" (ponto decimal só se for o último separador com 1–2 dígitos).
 */
export function parseBRL(text: string): Cents {
  let s = text.replace(/R\$|\s|\u00a0/g, '');
  const negative = s.startsWith('-') || (s.startsWith('(') && s.endsWith(')'));
  s = s.replace(/[-()]/g, '');
  if (!/^[\d.,]+$/.test(s)) throw new SyntaxError(`valor inválido: ${text}`);
  let intPart = s;
  let frac = '';
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0) {
    intPart = s.slice(0, lastComma);
    frac = s.slice(lastComma + 1);
  } else if (lastDot >= 0 && s.length - lastDot - 1 <= 2 && s.indexOf('.') === lastDot) {
    intPart = s.slice(0, lastDot);
    frac = s.slice(lastDot + 1);
  }
  intPart = intPart.replace(/[.,]/g, '');
  if (frac.length > 2 || /\D/.test(frac)) throw new SyntaxError(`valor inválido: ${text}`);
  const value = Number(intPart || '0') * 100 + Number(frac.padEnd(2, '0') || '0');
  return cents(negative ? -value : value);
}

/**
 * Texto de busca com jeito de valor ("4658,02", "R$ 4.658,02", "4658") → faixa de centavos (valor absoluto).
 * Sem centavos ("4658", "4.658"): qualquer valor desses reais (4.658,00 a 4.658,99). Fora disso, null.
 */
export function searchAmountRange(text: string): { min: number; max: number } | null {
  const s = text.trim();
  if (!/^(R\$\s*)?\d[\d.,]*$/.test(s)) return null;
  let v: number;
  try {
    v = parseBRL(s);
  } catch {
    return null;
  }
  if (v <= 0) return null;
  const whole = !s.includes(',') && v % 100 === 0;
  return { min: v, max: whole ? v + 99 : v };
}
