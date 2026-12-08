/**
 * Interpretação de notificações capturadas no Android (Fase 2, marco 2.0). Roda no servidor: o bruto fica
 * imutável e, quando um parser melhora (a versão sobe), as capturas antigas podem ser reprocessadas.
 *
 * Versão 1 é genérica (sem amostras reais ainda): reconhece "compra/pagamento aprovado(a)" com valor em R$,
 * tenta o final do cartão e o estabelecimento. O resto fica "não reconhecida" para virar amostra no 2.3.
 */
import { parseBRL } from '@ped/core';

/** Mesmo formato de `CaptureParse` em @ped/shared (este pacote não depende dele). */
export interface CaptureParse {
  status: 'purchase' | 'unrecognized' | 'ignored';
  parser: string;
  parserVersion: number;
  amountCents: number | null;
  merchant: string | null;
  cardLast4: string | null;
}

export const NOTIFICATION_PARSER = 'generic';
export const NOTIFICATION_PARSER_VERSION = 1;

export interface NotificationInput {
  packageName: string;
  title: string;
  text: string;
  bigText?: string;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Avisos que não são compra: códigos, recusas, propaganda, fatura. */
const IGNORE =
  /\b(codigo|token|senha|recusad|negad|nao aprovad|cancelad|fatura (fechou|fechada|disponivel|vence)|limite disponivel|oferta|promoc|cashback)/;
const PURCHASE =
  /\b(compra|pagamento|pagou|pago|transacao)\b.{0,40}\b(aprovad|realizad|efetuad|confirmad|feit)|\b(aprovad[ao]|realizad[ao])\b.{0,40}\b(compra|pagamento)\b|\bvoce (pagou|comprou)\b/;
const AMOUNT = /R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{2})|\d+(?:,\d{2})?)/;
const CARD = /(?:final|terminad[oa] em|cartao)\s*(?:n[ºo°.]?\s*)?[*•.x\s]*(\d{4})\b/;
/** "em PADARIA X", "no MERCADO Y", "na LOJA Z": até o próximo marcador. */
const MERCHANT =
  /\b(?:em|no|na|com)\s+(?!r\$|\d|o cart|seu cart|cartao|credito|debito|valor)([^\n,;]{2,60}?)(?=\s+(?:no valor|de r\$|r\$|em \d|as \d|a \d|hoje|ontem|com (?:o|seu) cart|cartao|foi|esta|aprovad)|[,;.\n]|$)/i;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function parseNotification(n: NotificationInput): CaptureParse {
  const raw = [n.title, n.bigText || n.text].filter(Boolean).join('\n');
  const f = fold(raw);
  const base: CaptureParse = {
    status: 'unrecognized',
    parser: NOTIFICATION_PARSER,
    parserVersion: NOTIFICATION_PARSER_VERSION,
    amountCents: null,
    merchant: null,
    cardLast4: null,
  };
  const amount = AMOUNT.exec(raw);
  if (amount) base.amountCents = parseBRL(amount[1]!);
  base.cardLast4 = CARD.exec(f)?.[1] ?? null;
  if (IGNORE.test(f)) return { ...base, status: 'ignored' };
  if (!amount || !PURCHASE.test(f)) return base;

  // O estabelecimento é procurado no texto original (mantém maiúsculas), na mesma posição do texto sem acento.
  const m = MERCHANT.exec(raw.normalize('NFC'));
  base.merchant = m ? clean(m[1]!) : null;
  return { ...base, status: 'purchase' };
}
