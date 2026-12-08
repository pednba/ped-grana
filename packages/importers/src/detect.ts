import { isItauCardXlsx, parseItauCardSheet, type CardStatementFile } from './itau-card';
import { looksLikeOfx, parseOfx, type OfxStatement } from './ofx';
import { FormatError, readFirstSheet } from './xlsx';

export type ParsedFile = CardStatementFile | OfxStatement;

/** Reconhece o formato pelo conteúdo (não pela extensão) e lê o arquivo. */
export function parseFile(bytes: Uint8Array): ParsedFile {
  if (looksLikeOfx(bytes)) return parseOfx(bytes);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const sheet = readFirstSheet(bytes);
    if (isItauCardXlsx(sheet)) return parseItauCardSheet(sheet);
    throw new FormatError('planilha não reconhecida: por enquanto só a fatura do cartão Itaú em Excel');
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50)
    throw new FormatError('PDF ainda não é suportado: use o Excel da fatura');
  throw new FormatError('formato não reconhecido: envie a fatura em Excel (.xlsx) ou o extrato em OFX');
}
