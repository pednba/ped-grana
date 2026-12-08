/**
 * Extrato OFX 1.x (SGML) ou 2.x (XML) de conta corrente (documento interno 2.4.3). Lê só o que a importação
 * usa: conta, período, saldo final e lançamentos. `amountCents` mantém o sinal do arquivo
 * (negativo = débito).
 */
import type { LocalDate } from '@ped/core';
import { FormatError } from './xlsx';

export interface OfxTransaction {
  type: string;
  postedDate: LocalDate;
  amountCents: number;
  fitId: string;
  checkNum: string | null;
  memo: string;
  name: string | null;
}

export interface OfxStatement {
  format: 'ofx';
  currency: string;
  bankId: string | null;
  branchId: string | null;
  accountId: string;
  accountType: string | null;
  startDate: LocalDate | null;
  endDate: LocalDate | null;
  ledgerBalanceCents: number | null;
  ledgerBalanceDate: LocalDate | null;
  transactions: OfxTransaction[];
}

const MAX_BYTES = 10 * 1024 * 1024;

export function looksLikeOfx(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 512));
  return /OFXHEADER|<OFX>|<\?OFX/i.test(head);
}

export function decodeOfx(bytes: Uint8Array): string {
  if (bytes.length > MAX_BYTES) throw new FormatError('arquivo OFX grande demais');
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 512));
  const charset = /CHARSET:\s*(\S+)/i.exec(head)?.[1] ?? '';
  const xmlEnc = /encoding="([^"]+)"/i.exec(head)?.[1] ?? '';
  const encoding = /ENCODING:\s*(\S+)/i.exec(head)?.[1] ?? '';
  if ([xmlEnc, charset, encoding].some((e) => /utf-?8/i.test(e)))
    return new TextDecoder('utf-8').decode(bytes);
  // Sem declaração de UTF-8: se os bytes formam UTF-8 válido, é UTF-8 (o Nubank declara ENCODING:UTF-8 e
  // CHARSET:NONE; outros bancos omitem). Texto em windows-1252 com acento quase nunca é UTF-8 válido.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const decodeEntities = (s: string) =>
  s.replace(
    /&(lt|gt|amp|quot|apos);/g,
    (_, e: string) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e]!,
  );

/** Valor de uma tag folha, em SGML (`<TAG>valor`) ou XML (`<TAG>valor</TAG>`). */
function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block);
  return m ? decodeEntities(m[1]!.trim()) : null;
}

/** "20261203000000[-03:EST]" → "2026-12-03" (data local do banco). */
export function ofxDate(s: string | null): LocalDate | null {
  if (!s) return null;
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  if (!m) throw new FormatError('data OFX inválida');
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** "-1.234,56", "-1234.56" ou "1234" → centavos. */
export function ofxAmount(s: string | null): number {
  if (!s) throw new FormatError('valor OFX ausente');
  let t = s.trim();
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) throw new FormatError('valor OFX inválido');
  const c = Math.round(Number(t) * 100);
  return Object.is(c, -0) ? 0 : c;
}

export function parseOfx(bytes: Uint8Array): OfxStatement {
  if (!looksLikeOfx(bytes)) throw new FormatError('o arquivo não é OFX');
  const text = decodeOfx(bytes);
  const stmt = /<STMTRS>([\s\S]*?)(?:<\/STMTRS>|$)/i.exec(text)?.[1];
  if (!stmt) {
    if (/<CCSTMTRS>/i.test(text)) throw new FormatError('OFX de cartão de crédito ainda não é suportado');
    throw new FormatError('extrato bancário não encontrado no OFX');
  }
  const acct = /<BANKACCTFROM>([\s\S]*?)<\/BANKACCTFROM>/i.exec(stmt)?.[1] ?? '';
  const accountId = tag(acct, 'ACCTID');
  if (!accountId) throw new FormatError('conta não encontrada no OFX');
  const list = /<BANKTRANLIST>([\s\S]*?)(?:<\/BANKTRANLIST>|$)/i.exec(stmt)?.[1] ?? '';
  const ledger = /<LEDGERBAL>([\s\S]*?)<\/LEDGERBAL>/i.exec(stmt)?.[1];

  const transactions: OfxTransaction[] = [];
  for (const m of list.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)) {
    const b = m[1]!;
    const fitId = tag(b, 'FITID');
    const posted = ofxDate(tag(b, 'DTPOSTED'));
    if (!fitId || !posted) throw new FormatError('lançamento OFX sem FITID ou data');
    transactions.push({
      type: (tag(b, 'TRNTYPE') ?? 'OTHER').toUpperCase(),
      postedDate: posted,
      amountCents: ofxAmount(tag(b, 'TRNAMT')),
      fitId,
      checkNum: tag(b, 'CHECKNUM'),
      memo: (tag(b, 'MEMO') ?? '').replace(/\s+/g, ' '),
      name: tag(b, 'NAME'),
    });
  }
  return {
    format: 'ofx',
    currency: tag(stmt, 'CURDEF') ?? 'BRL',
    bankId: tag(acct, 'BANKID'),
    branchId: tag(acct, 'BRANCHID'),
    accountId,
    accountType: tag(acct, 'ACCTTYPE'),
    startDate: ofxDate(tag(list, 'DTSTART')),
    endDate: ofxDate(tag(list, 'DTEND')),
    ledgerBalanceCents: ledger ? ofxAmount(tag(ledger, 'BALAMT')) : null,
    ledgerBalanceDate: ledger ? ofxDate(tag(ledger, 'DTASOF')) : null,
    transactions,
  };
}
