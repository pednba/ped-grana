/**
 * Leitor mínimo de xlsx: só a primeira planilha, só valores (sem fórmulas, estilos ou datas formatadas).
 * Basta para as faturas do Itaú e evita uma dependência grande. Rejeita arquivos que não são xlsx e
 * conteúdo descompactado grande demais (proteção contra "zip bomb").
 */
import { unzipSync } from 'fflate';

export type CellValue = string | number;
/** Linha (1-based) → coluna ("B") → valor. */
export type Sheet = Map<number, Map<string, CellValue>>;

const MAX_UNZIPPED = 20 * 1024 * 1024;

export class FormatError extends Error {
  override name = 'FormatError';
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? '';
      return String.fromCodePoint(
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)),
      );
    })
    .replace(/_x([0-9A-F]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Concatena os `<t>` de um `<si>` ou `<is>`, ignorando a grafia fonética (`<rPh>`). */
function richText(xml: string): string {
  const plain = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of plain.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)) out += decodeXml(m[1] ?? '');
  return out;
}

function attr(attrs: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
}

export function readFirstSheet(bytes: Uint8Array): Sheet {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new FormatError('o arquivo não é uma planilha xlsx');
  }
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (f.name !== 'xl/sharedStrings.xml' && !/^xl\/worksheets\/sheet\d+\.xml$/.test(f.name))
          return false;
        total += f.originalSize;
        if (total > MAX_UNZIPPED) throw new FormatError('planilha grande demais');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof FormatError) throw e;
    throw new FormatError('não foi possível abrir a planilha xlsx');
  }
  const sheetName = Object.keys(files)
    .filter((n) => n.startsWith('xl/worksheets/'))
    .sort((a, b) => Number(/\d+/.exec(a.slice(14))![0]) - Number(/\d+/.exec(b.slice(14))![0]))[0];
  if (!sheetName) throw new FormatError('a planilha não tem abas');
  const td = new TextDecoder('utf-8');
  const shared: string[] = [];
  const ss = files['xl/sharedStrings.xml'];
  if (ss) for (const m of td.decode(ss).matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(richText(m[1]!));

  const sheet: Sheet = new Map();
  const xml = td.decode(files[sheetName]);
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number(attr(row[1]!, 'r'));
    const cells = new Map<string, CellValue>();
    for (const c of row[2]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1]!, 'r');
      const body = c[2];
      if (!ref || body === undefined) continue;
      const col = /^[A-Z]+/.exec(ref)![0];
      const t = attr(c[1]!, 't');
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: CellValue | undefined;
      if (t === 'inlineStr') value = richText(body);
      else if (v === undefined) continue;
      else if (t === 's') value = shared[Number(v)] ?? '';
      else if (t === 'str' || t === 'e') value = decodeXml(v);
      else if (t === 'b') value = v === '1' ? 1 : 0;
      else value = Number(v);
      if (typeof value === 'number' && !Number.isFinite(value)) continue;
      cells.set(col, value);
    }
    if (Number.isInteger(r) && r > 0 && cells.size) sheet.set(r, cells);
  }
  return sheet;
}

/** Serial de data do Excel (sistema 1900) → AAAA-MM-DD. */
export function excelDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) throw new FormatError('data inválida');
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** Valor decimal (número da planilha ou texto "1234.56") → centavos, sem erro de ponto flutuante. */
export function toCents(v: CellValue): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new FormatError('valor inválido');
  const c = Math.round(n * 100);
  return Object.is(c, -0) ? 0 : c;
}
