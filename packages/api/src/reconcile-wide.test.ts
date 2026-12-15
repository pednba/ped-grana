/**
 * Conciliação ampla (4.1): lançamento manual ↔ linha da fatura, manual ↔ débito do extrato e capturado ↔
 * débito do extrato. Candidato único funde; o desfazer da importação devolve o lançamento como estava.
 */
import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CaptureItem,
  type DeviceCreated,
  type ImportBatchInfo,
  type ImportSummary,
  type TxPage,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let dev: DeviceCreated;
let cardId: string;
let accountId: string;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function upload(url: string, bytes: Uint8Array, name: string) {
  const res = await app.inject({
    method: 'POST',
    url,
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: encodeURIComponent(name),
    },
  });
  return { status: res.statusCode, body: res.json() as ImportSummary };
}
const txs = async () =>
  ((await call('GET', '/api/transactions?from=2026-01-01&to=2026-12-31')).body as TxPage).items;
async function undoLast() {
  const [batch] = (await call('GET', '/api/imports')).body as ImportBatchInfo[];
  return (await call('POST', `/api/imports/${batch!.id}/undo`, { version: batch!.version })).status;
}

type Row = (string | number | null)[];
const line = (date: string, desc: string, value: number): Row => [
  null,
  serial(date),
  desc,
  null,
  value,
  null,
  'Titular',
  'PEDRO',
  'Físico',
  '****1234',
];
const FATURA = makeXlsx({
  8: [null, 'Fatura Paga - Março/2026'],
  9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
  10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, 52.28, null, serial('2026-03-05')],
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
  15: line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  16: line('2026-02-05', 'Drogaria', 12.38),
});

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const OFX = new TextEncoder().encode(
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>99999\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260315000000[-03:EST]\r\n` +
    trn('20260303', '-12.50', 'F1', 'PIX QRS PADARIA 03/03') +
    trn('20260312', '-50.00', 'F2', 'COMPRA CARTAO DEB MERCADO') +
    trn('20260313', '-7.00', 'F3', 'PIX QRS CAFE 13/03') +
    `</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>930.50\r\n<DTASOF>20260315000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-rec-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = await call('POST', '/api/people', { name: 'Pedro', role: 'holder' });
  cardId = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holder.body.id,
    })
  ).body.id;
  accountId = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder.body.id,
      openingBalanceCents: 100000,
      openingBalanceDate: '2026-02-28',
    })
  ).body.id;
  dev = (await call('POST', '/api/devices', { name: 'Galaxy' })).body as DeviceCreated;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('conciliação ampla (4.1)', () => {
  it('lançamento manual no cartão recebe a linha da fatura; desfazer o devolve como era', async () => {
    const manual = await call('POST', '/api/transactions', {
      date: '2026-02-02',
      description: 'Netflix do mês',
      amountCents: 3990,
      cardId,
    });
    expect(manual.status).toBe(201);
    const r = await upload('/api/imports', FATURA, 'fatura.xlsx');
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ new: 1, known: 1 });
    expect(r.body.lines.find((l) => l.amountCents === 3990)?.link).toBe('lançamento manual');
    let items = await txs();
    expect(items).toHaveLength(2);
    expect(items.find((i) => i.id === manual.body.id)).toMatchObject({
      description: 'Netflix.comsao Paulobra',
      purchaseDate: '2026-02-01',
      reconciliationStatus: 'matched',
    });

    expect(await undoLast()).toBe(200);
    items = await txs();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: manual.body.id,
      origin: 'manual',
      description: 'Netflix do mês',
      purchaseDate: '2026-02-02',
      statementId: null,
      reconciliationStatus: 'single',
    });
    // Exclusão lógica para o próximo cenário partir limpo.
    expect(
      (await call('DELETE', `/api/transactions/${manual.body.id}`, { version: items[0]!.version })).status,
    ).toBe(200);
  });

  it('compra do app do banco lançada no cartão padrão vai para o cartão da fatura que a traz; desfazer devolve', async () => {
    const holder = (await call('GET', '/api/people')).body[0];
    const other = (
      await call('POST', '/api/cards', {
        institutionName: 'Itaú',
        name: 'Outro cartão',
        last4Main: '8765',
        dueDay: 5,
        closingDaysBeforeDue: 7,
        holderPersonId: holder.id,
      })
    ).body.id;
    expect((await call('PUT', '/api/captures/links', { cardApps: { 'com.itau': other } })).status).toBe(200);
    const sent = await app.inject({
      method: 'POST',
      url: '/api/captures',
      payload: {
        items: [
          {
            id: '01JEZ0000000000000000000D1',
            packageName: 'com.itau',
            postedAt: '2026-02-02T10:00:00-03:00',
            title: 'Sua compra foi aprovada',
            text: 'Olá! Compra aprovada de R$ 39,90 em NETFLIX no dia 02/02 às 10:00 no seu cartão Itau. Boas compras.',
          } satisfies Partial<CaptureItem>,
        ],
      },
      headers: { [CSRF_HEADER]: '1', authorization: `Bearer ${dev.token}` },
    });
    expect(sent.statusCode).toBe(200);
    let tx = (await txs()).find((i) => i.amountCents === 3990)!;
    expect(tx.cardId).toBe(other);
    const r = await upload('/api/imports', FATURA, 'fatura.xlsx');
    expect(r.status).toBe(201);
    expect(r.body.lines.find((l) => l.amountCents === 3990)?.link).toBe('compra capturada no celular');
    tx = (await txs()).find((i) => i.amountCents === 3990)!;
    expect(tx.cardId).toBe(cardId);
    expect((await txs()).filter((i) => i.amountCents === 3990)).toHaveLength(1);
    expect(await undoLast()).toBe(200);
    tx = (await txs()).find((i) => i.amountCents === 3990)!;
    expect(tx.cardId).toBe(other);
    await call('PUT', '/api/captures/links', { cardApps: {} });
    await call('DELETE', `/api/transactions/${tx.id}`, { version: tx.version });
  });

  it('extrato: manual da conta e capturado no cartão de débito viram o débito; ambíguo vai para a revisão', async () => {
    const padaria = await call('POST', '/api/transactions', {
      date: '2026-03-03',
      description: 'Padaria',
      amountCents: 1250,
      accountId,
    });
    expect(padaria.status).toBe(201);
    const sent = await app.inject({
      method: 'POST',
      url: '/api/captures',
      payload: {
        items: [
          {
            id: '01JEZ0000000000000000000C1',
            packageName: 'com.samsung.android.spay',
            postedAt: '2026-03-11T18:00:00-03:00',
            title: 'Compra aprovada',
            text: 'Compra de R$ 50,00 aprovada em MERCADO, cartão final 1234.',
          } satisfies Partial<CaptureItem>,
        ],
      },
      headers: { [CSRF_HEADER]: '1', authorization: `Bearer ${dev.token}` },
    });
    expect(sent.statusCode).toBe(200);
    // Dois manuais iguais para a linha do café: não dá para escolher sozinho.
    for (const d of ['Café', 'Café de novo'])
      await call('POST', '/api/transactions', {
        date: '2026-03-13',
        description: d,
        amountCents: 700,
        accountId,
      });

    const r = await upload(`/api/imports?accountId=${accountId}`, OFX, 'extrato.ofx');
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ lines: 3, new: 1, known: 2 });
    const byAmount = (c: number) => r.body.lines.find((l) => l.amountCents === c)!;
    expect(byAmount(1250).link).toBe('lançamento manual');
    expect(byAmount(5000).link).toBe('compra capturada no celular');
    expect(byAmount(700).review).toBe('possible_duplicate');

    let items = await txs();
    const mercado = items.find((i) => i.amountCents === 5000)!;
    expect(mercado).toMatchObject({
      accountId,
      cardId: null,
      purchaseDate: '2026-03-12',
      reconciliationStatus: 'matched',
    });
    expect(items.filter((i) => i.amountCents === 700)).toHaveLength(3);

    expect(await undoLast()).toBe(200);
    items = await txs();
    expect(items.find((i) => i.id === mercado.id)).toMatchObject({
      origin: 'capture',
      cardId,
      accountId: null,
      purchaseDate: '2026-03-11',
      reconciliationStatus: 'single',
    });
    expect(items.find((i) => i.id === padaria.body.id)).toMatchObject({
      origin: 'manual',
      description: 'Padaria',
      reconciliationStatus: 'single',
    });
    expect(items.filter((i) => i.amountCents === 700)).toHaveLength(2);
  });
});
