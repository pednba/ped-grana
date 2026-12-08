/**
 * Encadeamento sobre os arquivos reais em fixtures/private (fora do git). Pulado quando eles não existem.
 * Só asserções agregadas (contagens e status): nenhum conteúdo bancário vai para a saída do teste.
 */
import { parseFile, type CardStatementFile, type OfxStatement } from '@ped/importers';
import { CSRF_HEADER, type ImportSummary, type StatementInfo } from '@ped/shared';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server';

const DIR = join(import.meta.dirname, '../../../fixtures/private');
const FATURAS = join(DIR, 'faturas');
const has = existsSync(FATURAS);

describe.skipIf(!has)('importação dos arquivos reais (fixtures/private)', () => {
  let app: FastifyInstance;
  let cookie: string;
  let dir: string;
  const headers = () => ({ [CSRF_HEADER]: '1', cookie });
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) =>
    (await app.inject({ method, url, payload, headers: headers() })).json();
  const upload = async (url: string, bytes: Buffer) => {
    const r = await app.inject({
      method: 'POST',
      url,
      payload: bytes,
      headers: { ...headers(), 'content-type': 'application/octet-stream' },
    });
    return { status: r.statusCode, body: r.json() as ImportSummary };
  };

  const faturas = has
    ? readdirSync(FATURAS)
        .filter((f) => f.endsWith('.xlsx'))
        .map((f) => ({ f, bytes: readFileSync(join(FATURAS, f)) }))
        .map((x) => ({ ...x, s: parseFile(x.bytes) as CardStatementFile }))
        // ordem cronológica; o retrato "aberta" depois do fechado do mesmo mês
        .sort((a, b) => a.f.slice(5).localeCompare(b.f.slice(5)))
    : [];
  const extratos = has
    ? readdirSync(DIR)
        .filter((f) => f.startsWith('extrato-cc') && f.endsWith('.ofx'))
        .map((f) => ({ f, bytes: readFileSync(join(DIR, f)) }))
        .map((x) => ({ ...x, s: parseFile(x.bytes) as OfxStatement }))
        .sort((a, b) => a.s.startDate!.localeCompare(b.s.startDate!))
    : [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ped-priv-'));
    app = await buildServer({ dataDir: dir });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { password: 'senha-forte-123' },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
    const holder = await call('POST', '/api/people', { name: 'Titular', role: 'holder' });
    const acc = await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder.id,
    });
    const seen = new Set<string>();
    for (const { s } of faturas) {
      if (seen.has(s.cardLast4)) continue;
      seen.add(s.cardLast4);
      await call('POST', '/api/cards', {
        institutionName: 'Itaú',
        name: s.cardName.slice(0, 60),
        last4Main: s.cardLast4,
        dueDay: Number(s.dueDate.slice(8)),
        closingDaysBeforeDue: 7,
        holderPersonId: holder.id,
        paymentAccountId: acc.id,
      });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).__accountId = acc.id;
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('todas as faturas entram, conferem com o banco e reimportar não duplica', async () => {
    const results = [];
    for (const { bytes } of faturas) results.push(await upload('/api/imports', bytes));
    expect(results.filter((r) => r.status !== 201).map((r) => r.status)).toEqual([]);
    const sts = (await call('GET', '/api/statements')) as StatementInfo[];
    const byIntegrity = sts.reduce<Record<string, number>>(
      (m, s) => ((m[s.integrity] = (m[s.integrity] ?? 0) + 1), m),
      {},
    );
    const reviews = results
      .flatMap((r) => r.body.reviews)
      .reduce<Record<string, number>>((m, r) => ((m[r.reason] = (m[r.reason] ?? 0) + r.count), m), {});
    const counts = results.reduce(
      (m, r) => ({
        lines: m.lines + r.body.counts.lines,
        new: m.new + r.body.counts.new,
        known: m.known + r.body.counts.known,
        moved: m.moved + r.body.counts.moved,
      }),
      { lines: 0, new: 0, known: 0, moved: 0 },
    );
    expect(reviews.unmatched_refund ?? 0).toBeLessThanOrEqual(1);
    expect(byIntegrity).toEqual({ ok: sts.length });
    expect(counts.new + counts.known + counts.moved).toBe(counts.lines);

    // Reimportar a primeira fatura (com outro sha, por isso o preview) não cria nada novo.
    const again = await upload('/api/imports/preview', faturas[0]!.bytes);
    expect(again.body.duplicateOf).not.toBeNull();
    expect(again.body.counts.new).toBe(0);
  }, 120_000);

  it('os extratos encadeiam o saldo e conciliam os pagamentos de fatura', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const accountId = (globalThis as any).__accountId as string;
    const out = [];
    for (const [i, { bytes }] of extratos.entries()) {
      out.push(await upload(i === 0 ? `/api/imports?accountId=${accountId}` : '/api/imports', bytes));
    }
    expect(out.map((r) => r.status)).toEqual(extratos.map(() => 201));
    const balances = out.map((r) => r.body.balance?.status);
    const cardPayments = out.flatMap((r) => r.body.lines.filter((l) => l.kind === 'card_payment'));
    const linked = cardPayments.filter((l) => l.link?.includes('conciliado')).length;
    const reviews = out
      .flatMap((r) => r.body.reviews)
      .reduce<Record<string, number>>((m, r) => ((m[r.reason] = (m[r.reason] ?? 0) + r.count), m), {});
    expect(reviews).toHaveProperty('incoming_pix');
    expect(linked).toBeGreaterThanOrEqual(17);
    // O primeiro não tem saldo anterior; os seguintes precisam fechar.
    expect(balances.slice(1).every((b) => b === 'ok')).toBe(true);
  }, 120_000);
});
