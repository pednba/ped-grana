/**
 * Interpretação de notificações capturadas no Android (Fase 2, marco 2.0). Roda no servidor: o bruto fica
 * imutável e, quando um parser melhora (a versão sobe), as capturas antigas podem ser reprocessadas.
 *
 * Versão 1 era genérica: "compra/pagamento aprovado(a)" com valor em R$, final do cartão e estabelecimento.
 * Versão 2 (amostras reais, 12/12/2026): compra da Samsung Wallet (título = nome do cartão, texto =
 * "LOJA R$ 45,50", sem final), Pix enviado/recebido (Samsung Wallet e SMS do Itaú) e o banco de origem.
 * O resto fica "não reconhecida".
 */
import { parseBRL } from '@ped/core';

/** Mesmo formato de `CaptureParse` em @ped/shared (este pacote não depende dele). */
export interface CaptureParse {
  status: 'purchase' | 'pix_out' | 'pix_in' | 'unrecognized' | 'ignored';
  parser: string;
  parserVersion: number;
  amountCents: number | null;
  merchant: string | null;
  cardLast4: string | null;
  /** Nome do cartão como a carteira mostra (ex.: "Itau Personnalite Visa Infinite"), quando não há final. */
  cardLabel: string | null;
  /** Banco do aviso ('itau', 'nubank'), pelo app ou pelo texto; ajuda a achar a conta do Pix. */
  institution: string | null;
}

export const NOTIFICATION_PARSER = 'generic';
export const NOTIFICATION_PARSER_VERSION = 4;

export const SAMSUNG_WALLET = 'com.samsung.android.spay';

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

/** "no cartão Uniclass", "no seu cartão Itau": o nome do cartão no texto do app do banco (sem final). */
const CARD_NAME =
  /\bno\s+(?:seu\s+)?cart[aã]o\s+(?!final\b|terminad|de\s|d[eé]bito|cr[eé]dito|\d)([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 ]{1,40}?)(?=\s+(?:final|terminad|r\$|\d)|[,;.\n]|$)/i;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Pix: recebido antes de enviado ("Pix recebido" nunca é saída). Agendado ainda não aconteceu. */
const PIX_IN = /\bpix\b.{0,20}\brecebid|\brecebeu (um )?pix\b/;
const PIX_OUT =
  /\bpix\b.{0,40}\b(enviad|realizad|concluid|efetuad|feit)|\b(pagamento|transferencia) (via |por |de )?pix\b|\b(enviou|fez|pagou) (um )?pix\b/;
const PIX_SKIP = /\b(agendad|devolvid|estornad|nao (foi )?(concluid|realizad|efetuad))/;
/** Quem pagou ou recebeu: até ", CPF/CNPJ", ponto final ou fim. "de R$" não conta. */
const PIX_OUT_PARTY = /\b(?:pago a|para)\s+(?!R\$|\d)(.+?)(?=,\s*(?:CPF|CNPJ)\b|\.\s|\.?$)/i;
const PIX_IN_PARTY = /\b(?:de|por)\s+(?!R\$|\d)(.+?)(?=,\s*(?:CPF|CNPJ)\b|\.\s|\.?$)/i;
/** Compra na Samsung Wallet: "KINOPLEX TIJUCA R$ 45,50". */
const WALLET_PURCHASE = /^(.{2,80}?)\s+R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/;

function institutionOf(pkg: string, f: string): string | null {
  if (pkg.startsWith('com.itau') || /^\s*ita[uú]\b/.test(f) || /\bitau\b/.test(f)) return 'itau';
  if (pkg === 'com.nu.production' || /\bnubank\b|\bnu pagamentos\b/.test(f)) return 'nubank';
  return null;
}

/** Nome oculto pela carteira ("----------") não é contraparte. */
const party = (s: string | undefined) => {
  const v = s ? clean(s) : '';
  return v && /[a-z0-9]/i.test(v) ? v.slice(0, 120) : null;
};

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
    cardLabel: null,
    institution: institutionOf(n.packageName, f),
  };
  const amount = AMOUNT.exec(raw);
  if (amount) base.amountCents = parseBRL(amount[1]!);
  base.cardLast4 = CARD.exec(f)?.[1] ?? null;
  if (IGNORE.test(f)) return { ...base, status: 'ignored' };
  // Só título, sem texto (a carteira mostra "Samsung Wallet" vazio enquanto processa): nada a ler.
  if (!amount && !(n.bigText || n.text || '').trim()) return { ...base, status: 'ignored' };
  if (!amount) return base;

  const nfc = raw.normalize('NFC');
  if (/\bpix\b/.test(f)) {
    if (PIX_SKIP.test(f)) return { ...base, status: 'ignored' };
    const body = (n.bigText || n.text).normalize('NFC');
    if (PIX_IN.test(f))
      return {
        ...base,
        status: 'pix_in',
        merchant: party(PIX_IN_PARTY.exec(body.replace(/^[^:]{0,40}:\s*/, ''))?.[1]),
      };
    if (PIX_OUT.test(f))
      return { ...base, status: 'pix_out', merchant: party(PIX_OUT_PARTY.exec(body)?.[1]) };
    return base;
  }

  // Samsung Wallet: o título é o cartão e o texto, "LOJA R$ valor".
  if (n.packageName === SAMSUNG_WALLET) {
    const w = WALLET_PURCHASE.exec(clean((n.bigText || n.text).normalize('NFC')));
    if (w && n.title.trim())
      return { ...base, status: 'purchase', merchant: clean(w[1]!), cardLabel: clean(n.title).slice(0, 120) };
  }

  if (!PURCHASE.test(f)) return base;

  // O estabelecimento é procurado no texto original (mantém maiúsculas), na mesma posição do texto sem acento.
  const m = MERCHANT.exec(nfc);
  // "no dia 15/12 às 17:20 no cartão X" não é estabelecimento (o "às" com acento escapa do marcador acima).
  const merchant = m ? clean(m[1]!) : null;
  base.merchant = merchant && !/^dia\s+\d/i.test(merchant) ? merchant : null;
  // "no seu cartão Itau" é só o banco, não o nome de um cartão: segue para o cartão padrão do app.
  const name = base.cardLast4 ? undefined : CARD_NAME.exec(nfc)?.[1];
  const label = name && !/^(?:ita[uú]|nubank|nu)$/i.test(clean(name)) ? name : null;
  return { ...base, status: 'purchase', cardLabel: label ? clean(label).slice(0, 120) : null };
}
