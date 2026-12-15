import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { makeXlsx } from './__fixtures__/xlsx';
import { decodeXml, excelDate, FormatError, readFirstSheet, toCents } from './xlsx';

describe('xlsx', () => {
  it('lê strings compartilhadas, números e strings inline', () => {
    const bytes = makeXlsx({ 1: ['A & B', 12.5, null, 'x<y'] });
    const sheet = readFirstSheet(bytes);
    expect([...sheet.get(1)!]).toEqual([
      ['A', 'A & B'],
      ['B', 12.5],
      ['D', 'x<y'],
    ]);
    const inline = zipSync({
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="3"><c r="C3" t="inlineStr"><is><t>olá</t></is></c><c r="D3"/></row></sheetData></worksheet>',
      ),
    });
    expect(readFirstSheet(inline).get(3)!.get('C')).toBe('olá');
  });

  it('recusa o que não é xlsx', () => {
    expect(() => readFirstSheet(strToU8('não sou zip'))).toThrow(FormatError);
    expect(() => readFirstSheet(zipSync({ 'a.txt': strToU8('x') }))).toThrow('não tem abas');
    expect(() => readFirstSheet(new Uint8Array([0x50, 0x4b, 1, 2, 3]))).toThrow(FormatError);
  });

  it('converte datas e valores', () => {
    expect(excelDate(46178)).toBe('2026-06-05');
    expect(excelDate(1)).toBe('1899-12-31');
    expect(() => excelDate(0)).toThrow();
    expect(toCents(9101.92)).toBe(910192);
    expect(toCents(-0.04)).toBe(-4);
    expect(toCents(5347.969999999999)).toBe(534797);
    expect(toCents(-0)).toBe(0);
    expect(decodeXml('&#233;&#x41;_x000D_&amp;')).toBe('éA\r&');
  });
});
