/**
 * Regressão sobre os arquivos reais em fixtures/private (fora do git). Pulada quando eles não existem.
 * Só asserções agregadas: nenhum conteúdo bancário vai para a saída do teste.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFile } from './detect';
import type { CardStatementFile } from './itau-card';
import { classifyMemo } from './memo';
import { sameMerchant } from './merchant';
import type { OfxStatement } from './ofx';

const DIR = join(import.meta.dirname, '../../../fixtures/private');
const FATURAS = join(DIR, 'faturas');
const has = existsSync(FATURAS);

describe.skipIf(!has)('arquivos reais (fixtures/private)', () => {
  const files = has ? readdirSync(FATURAS).filter((f) => f.endsWith('.xlsx')) : [];
  const parsed = files.map((f) => ({ f, s: parseFile(readFileSync(join(FATURAS, f))) as CardStatementFile }));

  it('lê todas as faturas e o total confere em todas', () => {
    expect(files.length).toBeGreaterThanOrEqual(31);
    const bad = parsed.filter(({ s }) => s.integrity !== 'ok').map(({ f }) => f);
    expect(bad).toEqual([]);
    for (const { f, s } of parsed) {
      const [, last4, ym, aberta] = /^(\d{4})-(\d{4}-\d{2})(-aberta)?/.exec(f)!;
      expect({ f, last4: s.cardLast4, ym: s.referenceMonth, status: s.status }).toEqual({
        f,
        last4,
        ym,
        status: aberta ? 'open' : 'paid',
      });
      expect(s.paidCents === null).toBe(Boolean(aberta));
      expect(s.lines.every((l) => l.plasticLast4 && l.holder && l.plasticKind)).toBe(true);
    }
  });

  it('classifica as linhas especiais', () => {
    const lines = parsed.flatMap(({ s }) => s.lines);
    const count = (k: string) => lines.filter((l) => l.kind === k).length;
    expect(count('iof')).toBeGreaterThanOrEqual(50);
    expect(count('card_payment')).toBeGreaterThanOrEqual(31);
    expect(count('iof_refund')).toBe(1);
    expect(count('interest') + count('fee')).toBeGreaterThanOrEqual(4);
    expect(lines.filter((l) => l.foreign).length).toBeGreaterThanOrEqual(34);
    // crédito nunca é classificado como compra
    expect(lines.filter((l) => l.amountCents < 0 && ['purchase', 'installment'].includes(l.kind))).toEqual(
      [],
    );
  });

  it('acha a compra original de quase todo estorno pelo estabelecimento', () => {
    const byCard = new Map<string, CardStatementFile[]>();
    for (const { s } of parsed) byCard.set(s.cardLast4, [...(byCard.get(s.cardLast4) ?? []), s]);
    let credits = 0;
    let matched = 0;
    for (const list of byCard.values()) {
      const all = list.flatMap((s) => s.lines);
      for (const c of all.filter((l) => l.kind === 'refund')) {
        credits++;
        if (all.some((p) => p.amountCents > 0 && sameMerchant(p.description, c.description))) matched++;
      }
    }
    expect(credits).toBeGreaterThan(20);
    expect(matched / credits).toBeGreaterThanOrEqual(0.9);
  });

  const ofxFiles = has
    ? readdirSync(DIR).filter((f) => f.startsWith('extrato-cc') && f.endsWith('.ofx'))
    : [];
  it.skipIf(ofxFiles.length < 2)(
    'extratos OFX: FITID único, reexportação idêntica, MEMO classificado',
    () => {
      const [a, b] = ofxFiles
        .map((f) => parseFile(readFileSync(join(DIR, f))) as OfxStatement)
        .sort((x, y) => y.transactions.length - x.transactions.length);
      expect(a!.transactions.length).toBeGreaterThanOrEqual(797);
      const ids = new Map(a!.transactions.map((t) => [t.fitId, t]));
      expect(ids.size).toBe(a!.transactions.length);
      for (const t of b!.transactions) expect(ids.get(t.fitId)).toEqual(t);
      for (const t of a!.transactions) expect(t.type).toBe(t.amountCents < 0 ? 'DEBIT' : 'CREDIT');
      const unknown = a!.transactions.filter((t) => {
        const c = classifyMemo(t.memo, t.amountCents < 0 ? 'debit' : 'credit');
        return c.kind === 'debit' || c.kind === 'other' ? c.review && !/^PAY /.test(t.memo) : false;
      });
      expect(unknown.length).toBeLessThanOrEqual(3);
      const payments = a!.transactions.filter((t) => classifyMemo(t.memo, 'debit').kind === 'card_payment');
      expect(payments.length).toBe(28); // 18 "FATURA …" + 10 "PERS INFINIT" (débito automático da fatura)
    },
  );
});
