import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CaptureItem,
  type DeviceCreated,
  type ImportBatchInfo,
  type ImportSummary,
  type ReviewList,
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

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function send(items: Partial<CaptureItem>[]) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/captures',
    payload: { items },
    headers: { [CSRF_HEADER]: '1', authorization: `Bearer ${dev.token}` },
  });
  return res.statusCode;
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
      [FILE_NAME_HEADER]: encodeURIComponent('fatura.xlsx'),
    },
  });
  return { status: res.statusCode, body: res.json() as ImportSummary };
}
const txs = async (q = '') =>
  ((await call('GET', `/api/transactions?from=2026-01-01&to=2026-12-31${q}`)).body as TxPage).items;

const capture = (id: string, postedAt: string, text: string): Partial<CaptureItem> => ({
  id,
  packageName: 'com.samsung.android.spay',
  postedAt,
  title: 'Compra aprovada',
  text,
});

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
const FATURA = (() => {
  const rows: Record<number, Row> = {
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
  };
  return makeXlsx(rows);
})();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-cap-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = await call('POST', '/api/people', { name: 'Pedro', role: 'holder' });
  await call('POST', '/api/cards', {
    institutionName: 'Itaú',
    name: 'Itau Uniclass Black',
    last4Main: '1234',
    dueDay: 5,
    closingDaysBeforeDue: 7,
    holderPersonId: holder.body.id,
  });
  dev = (await call('POST', '/api/devices', { name: 'Galaxy' })).body as DeviceCreated;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('compra capturada no celular (2.3 e 2.4)', () => {
  it('vira lançamento do cartão; final desconhecido fica só na lista de capturas', async () => {
    expect(
      await send([
        capture(
          '01JEZ0000000000000000000B1',
          '2026-02-01T20:00:00-03:00',
          'Compra de R$ 39,90 aprovada em NETFLIX.COM, cartão final 1234.',
        ),
        capture(
          '01JEZ0000000000000000000B2',
          '2026-02-02T10:00:00-03:00',
          'Compra de R$ 10,00 aprovada em PADARIA, cartão final 9999.',
        ),
      ]),
    ).toBe(200);
    const items = await txs();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      origin: 'capture',
      amountCents: 3990,
      purchaseDate: '2026-02-01',
      description: 'NETFLIX',
      cardName: 'Itau Uniclass Black',
      personName: 'Pedro',
      statementId: null,
      reconciliationStatus: 'single',
    });
    expect(await txs('&origin=capture')).toHaveLength(1);
    expect(await txs('&origin=manual')).toHaveLength(0);
  });

  it('a fatura confirma o capturado em vez de duplicar, e desfazer devolve o capturado', async () => {
    const r = await upload(FATURA);
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ new: 1, known: 1 });
    let items = await txs();
    expect(items).toHaveLength(2);
    const netflix = items.find((i) => i.amountCents === 3990)!;
    expect(netflix).toMatchObject({
      origin: 'import',
      description: 'Netflix.comsao Paulobra',
      reconciliationStatus: 'matched',
    });
    expect(netflix.statementId).toBeTruthy();
    // Valor e data agora vêm do banco.
    const edit = await call('PATCH', `/api/transactions/${netflix.id}`, {
      version: 1,
      amountCents: 1,
    });
    expect(edit.status).not.toBe(200);

    const [batch] = (await call('GET', '/api/imports')).body as ImportBatchInfo[];
    expect((await call('POST', `/api/imports/${batch!.id}/undo`, { version: batch!.version })).status).toBe(
      200,
    );
    items = await txs();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: netflix.id,
      origin: 'capture',
      description: 'NETFLIX',
      statementId: null,
      reconciliationStatus: 'single',
    });
  });

  it('dois capturados iguais: a linha entra e a dúvida vai para a revisão', async () => {
    await send([
      capture(
        '01JEZ0000000000000000000B3',
        '2026-02-02T09:00:00-03:00',
        'Compra de R$ 39,90 aprovada em NETFLIX.COM, cartão final 1234.',
      ),
    ]);
    const r = await upload(FATURA);
    expect(r.body.counts).toMatchObject({ new: 2, known: 0 });
    expect((await txs()).filter((i) => i.amountCents === 3990)).toHaveLength(3);
    const reviews = (await call('GET', '/api/reviews')).body as ReviewList;
    expect(reviews.items.some((i) => i.reason === 'possible_duplicate')).toBe(true);
  });
});

describe('aviso que chega depois da fatura (#20)', () => {
  const FATURA_ABR = makeXlsx({
    8: [null, 'Fatura Paga - Abril/2026'],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, 108, null, serial('2026-04-05')],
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
    15: line('2026-03-20', 'Show Rio De Janeirbra', 108),
  });

  it('a compra já veio da fatura: o aviso tardio a confirma; um segundo aviso igual é outro gasto', async () => {
    expect((await upload(FATURA_ABR)).status).toBe(201);
    expect((await txs()).filter((i) => i.amountCents === 10800)).toHaveLength(1);

    await send([
      capture(
        '01JEZ0000000000000000000C1',
        '2026-03-20T21:00:00-03:00',
        'Compra de R$ 108,00 aprovada em SHOW, cartão final 1234.',
      ),
    ]);
    let rows = (await txs()).filter((i) => i.amountCents === 10800);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: 'import', statementId: expect.any(String) });

    // Outro aviso igual: a compra da fatura já tem o seu, então este é outro gasto.
    await send([
      capture(
        '01JEZ0000000000000000000C2',
        '2026-03-20T22:00:00-03:00',
        'Compra de R$ 108,00 aprovada em SHOW, cartão final 1234.',
      ),
    ]);
    rows = (await txs()).filter((i) => i.amountCents === 10800);
    expect(rows).toHaveLength(2);
  });
});

describe('aviso de uma parcela (#32)', () => {
  const HEAD: Row = [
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
  ];
  const fatura = (month: string, due: string, total: number, lines: Row[]) =>
    makeXlsx({
      8: [null, `Fatura Aberta - ${month}`],
      9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
      10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, total, null, serial(due)],
      14: HEAD,
      ...Object.fromEntries(lines.map((l, i) => [15 + i, l])),
    });
  const parcela = (n: number): Row => {
    const l = line('2026-05-12', 'Curso Exemplo        Rio De Janeir Bra', 200);
    l[3] = `Parcela ${n} de 6`;
    return l;
  };
  const payment = (final: string): Row => {
    const l = line('2026-08-04', 'Pagamento Com Saldo', -200);
    l[9] = `****${final}`;
    return l;
  };
  const doCurso = async () =>
    (await txs()).filter((i) => i.amountCents === 20000 && i.kind !== 'card_payment');
  const aviso = (id: string, at: string, loja = 'CURSOEXEMPLO') =>
    send([capture(id, at, `Compra de R$ 200,00 aprovada em ${loja}, cartão final 1234.`)]);

  it('a parcela já veio da fatura: o aviso a confirma; de outra loja é outro gasto', async () => {
    const r = await upload(fatura('Setembro/2026', '2026-09-05', 200, [parcela(4), payment('1234')]));
    expect(r.status).toBe(201);
    await aviso('01JEZ0000000000000000000D1', '2026-08-19T22:00:00-03:00');
    let rows = await doCurso();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'installment', origin: 'import', date: '2026-08-12' });

    await aviso('01JEZ0000000000000000000D2', '2026-08-19T23:00:00-03:00', 'PADARIA DO BAIRRO');
    rows = await doCurso();
    expect(rows).toHaveLength(2);
  });

  it('o pagamento com o final novo do cartão não entra de novo nem é dado como sumido', async () => {
    const r = await upload(
      fatura('Setembro/2026', '2026-09-05', 210, [
        parcela(4),
        payment('9876'),
        line('2026-08-20', 'Mercado', 10),
      ]),
    );
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ new: 1, known: 2, missing: 0 });
    expect((await txs('&others=1')).filter((i) => i.kind === 'card_payment')).toHaveLength(1);
  });

  it('o aviso veio antes: a parcela da fatura entra nele, e desfazer devolve o aviso', async () => {
    await aviso('01JEZ0000000000000000000D3', '2026-09-14T10:00:00-03:00');
    const antes = (await doCurso()).find((i) => i.origin === 'capture' && i.date === '2026-09-14')!;
    expect(antes).toBeTruthy();

    const r = await upload(fatura('Outubro/2026', '2026-10-05', 200, [parcela(5)]));
    expect(r.body.counts).toMatchObject({ new: 0, known: 1 });
    expect((await doCurso()).find((i) => i.id === antes.id)).toMatchObject({
      kind: 'installment',
      origin: 'import',
      date: '2026-09-12',
      installment: '5/6',
    });

    const [batch] = (await call('GET', '/api/imports')).body as ImportBatchInfo[];
    expect((await call('POST', `/api/imports/${batch!.id}/undo`, { version: batch!.version })).status).toBe(
      200,
    );
    expect((await doCurso()).find((i) => i.id === antes.id)).toMatchObject({
      kind: 'purchase',
      origin: 'capture',
      date: '2026-09-14',
      statementId: null,
      installment: null,
    });
  });
});
