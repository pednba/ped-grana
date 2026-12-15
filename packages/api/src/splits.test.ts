import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type ImportBatchInfo,
  type StatementInfo,
  type TxDetail,
  type TxItem,
  type TxPage,
} from '@ped/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let cardId: string;
let holderId: string;
let dependentId: string;

type Row = (string | number | null)[];
const line = (date: string, desc: string, value: number, adic = false): Row => [
  null,
  serial(date),
  desc,
  null,
  value,
  null,
  adic ? 'Adicional' : 'Titular',
  adic ? 'ANA SOUZA' : 'PEDRO',
  'Físico',
  adic ? '****7777' : '****1234',
];
function fatura(total: number, lines: Row[]) {
  const rows: Record<number, Row> = {
    8: [null, 'Fatura Paga - Março/2026'],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, total, null, serial('2026-03-05')],
    14: [
      '',
      'Data',
      'Lançamento',
      'Parcelamento',
      'Valor',
      '',
      'Titularidade',
      'Nome',
      'Tipo do cartão',
      'Número do cartão',
    ],
  };
  lines.forEach((l, i) => (rows[15 + i] = l));
  return makeXlsx(rows);
}
const BASE = [
  line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-02-05', 'Drogaria Sao Paulo', 12.38, true),
  line('2026-02-07', 'Padaria Real', 20),
  line('2026-02-03', 'Pagamento Efetuado', -900),
];
const FATURA = fatura(72.28, BASE);
/** Mesma fatura reexportada com uma compra a mais. */
const FATURA_V2 = fatura(102.28, [...BASE, line('2026-02-12', 'Loja Teste', 30)]);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-split-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  dependentId = (await call('POST', '/api/people', { name: 'Ana Souza', role: 'dependent' })).body.id;
  cardId = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holderId,
    })
  ).body.id;
  expect((await upload(FATURA)).status).toBe(201);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function upload(bytes: Uint8Array) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/imports',
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: 'fatura.xlsx',
    },
  });
  return { status: res.statusCode, body: res.json() };
}
const list = async (qs = '') => (await call('GET', `/api/transactions${qs}`)).body as TxPage;
const byDesc = async (d: string, qs = '') =>
  (await list(qs)).items.find((i) => i.description.startsWith(d)) as TxItem;
const detail = async (id: string) => (await call('GET', `/api/transactions/${id}`)).body as TxDetail;
const statement = async () =>
  ((await call('GET', '/api/statements')).body as StatementInfo[]).find(
    (s) => s.referenceMonth === '2026-03',
  )!;
const split = async (id: string, amountCents: number, description?: string) => {
  const d = await detail(id);
  return call('POST', `/api/transactions/${id}/splits`, { version: d.version, amountCents, description });
};

describe('desmembrar lançamento', () => {
  let parentId: string;
  let partId: string;

  it('a parte sai do valor do original, fica na mesma fatura e os totais não mudam', async () => {
    const before = await statement();
    const padaria = await byDesc('Padaria Real');
    parentId = padaria.id;
    expect((await split(parentId, 2001)).status).toBe(422);
    const r = await split(parentId, 750, 'Padaria — parte da Ana');
    expect(r.status).toBe(201);
    partId = r.body.id;
    const part = await detail(partId);
    expect(part).toMatchObject({
      amountCents: 750,
      description: 'Padaria — parte da Ana',
      statementId: padaria.statementId,
      cardId: cardId,
      date: padaria.date,
      direction: 'debit',
      splitParentId: parentId,
      split: { parent: { id: parentId, totalCents: 2000, deleted: false }, parts: [] },
    });
    const parent = await detail(parentId);
    expect(parent.amountCents).toBe(1250);
    expect(parent.split).toEqual({
      parent: null,
      parts: [{ id: partId, description: 'Padaria — parte da Ana', amountCents: 750 }],
      totalCents: 2000,
    });
    const after = await statement();
    expect(after.computedTotalCents).toBe(before.computedTotalCents);
    expect(after.integrity).toBe(before.integrity);
    expect((await list()).summary.debitCents).toBe(7228);
  });

  it('a parte é independente (pessoa, tratamento) e o valor dela respeita o total', async () => {
    let part = await detail(partId);
    expect(
      (
        await call('PATCH', `/api/transactions/${partId}`, {
          version: part.version,
          personId: dependentId,
          treatment: 'third_party',
        })
      ).status,
    ).toBe(200);
    part = await detail(partId);
    expect(part).toMatchObject({ personId: dependentId, treatment: 'third_party' });
    expect((await detail(parentId)).treatment).toBe('personal');
    // Valor da parte: até o total; a diferença sai do (ou volta ao) original.
    const patch = (body: object) =>
      call('PATCH', `/api/transactions/${partId}`, { version: part.version, ...body });
    expect((await patch({ amountCents: 2001 })).status).toBe(422);
    expect((await patch({ date: '2026-02-08' })).status).toBe(422);
    expect((await patch({ amountCents: 2000 })).status).toBe(200);
    expect((await detail(parentId)).amountCents).toBe(0);
    part = await detail(partId);
    expect((await patch({ amountCents: 900 })).status).toBe(200);
    expect((await detail(parentId)).amountCents).toBe(1100);
    // O original importado continua sem edição de valor; a parte não se desmembra.
    const p = await detail(parentId);
    expect(
      (await call('PATCH', `/api/transactions/${parentId}`, { version: p.version, amountCents: 100 })).status,
    ).toBe(422);
    expect((await split(partId, 100)).status).toBe(422);
    const pay = await byDesc('Pagamento Efetuado', '?others=1');
    expect((await split(pay.id, 100)).status).toBe(422);
  });

  it('excluir a parte devolve o valor; excluir o original leva as partes, e restaurar traz de volta', async () => {
    let part = await detail(partId);
    expect((await call('DELETE', `/api/transactions/${partId}`, { version: part.version })).status).toBe(200);
    expect((await detail(parentId)).amountCents).toBe(2000);
    part = await detail(partId);
    expect(
      (await call('POST', `/api/transactions/${partId}/restore`, { version: part.version })).status,
    ).toBe(200);
    expect((await detail(parentId)).amountCents).toBe(1100);

    let parent = await detail(parentId);
    expect((await call('DELETE', `/api/transactions/${parentId}`, { version: parent.version })).status).toBe(
      200,
    );
    part = await detail(partId);
    expect(part.deleted).toBe(true);
    // Na lista de excluídas aparece só o original; a parte volta com ele.
    expect((await list('?deleted=1&q=padaria')).items.map((i) => i.id)).toEqual([parentId]);
    expect(
      (await call('POST', `/api/transactions/${partId}/restore`, { version: part.version })).status,
    ).toBe(409);
    parent = await detail(parentId);
    expect(
      (await call('POST', `/api/transactions/${parentId}/restore`, { version: parent.version })).status,
    ).toBe(200);
    expect(await detail(partId)).toMatchObject({ deleted: false, amountCents: 900 });
    expect((await detail(parentId)).amountCents).toBe(1100);
    // A parte de terceiro sai da lista padrão; com "outros", a soma é a da fatura.
    expect((await list('?others=1')).summary.debitCents).toBe(7228);
  });

  it('lançamento manual desmembrado: a fatura acha pelo total e as partes vão junto para ela', async () => {
    const id = (
      await call('POST', '/api/transactions', {
        date: '2026-02-12',
        description: 'Loja Teste',
        amountCents: 3000,
        cardId,
      })
    ).body.id as string;
    const pr = await split(id, 1000, 'Loja — presente');
    expect(pr.status).toBe(201);
    expect((await detail(pr.body.id)).statementId).toBeNull();
    const up = await upload(FATURA_V2);
    expect(up.status).toBe(201);
    const parent = await detail(id);
    expect(parent).toMatchObject({ amountCents: 2000, reconciliationStatus: 'matched' });
    expect(parent.statementId).not.toBeNull();
    expect((await detail(pr.body.id)).statementId).toBe(parent.statementId);
    expect((await list('?q=loja')).summary).toMatchObject({ count: 2, debitCents: 3000 });

    // Desfazer essa importação: o original volta a ser só manual, e a parte também sai da fatura.
    const hist = (await call('GET', '/api/imports')).body as ImportBatchInfo[];
    const last = hist[0]!;
    expect((await call('POST', `/api/imports/${last.id}/undo`, { version: last.version })).status).toBe(200);
    expect((await detail(id)).statementId).toBeNull();
    expect((await detail(pr.body.id)).statementId).toBeNull();
  });

  it('desfazer a importação do original leva as partes junto', async () => {
    const hist = (await call('GET', '/api/imports')).body as ImportBatchInfo[];
    const first = hist.find((b) => b.status !== 'rolled_back' && b.undoable)!;
    expect((await call('POST', `/api/imports/${first.id}/undo`, { version: first.version })).status).toBe(
      200,
    );
    expect((await detail(parentId)).deleted).toBe(true);
    expect((await detail(partId)).deleted).toBe(true);
    expect((await list('?q=padaria')).summary.count).toBe(0);
  });
});
