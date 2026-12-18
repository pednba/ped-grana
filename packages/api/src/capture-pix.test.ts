/**
 * Pix e compra da carteira avisados no celular viram lançamento na hora; o mesmo Pix avisado pela carteira e
 * pelo SMS do banco vira um lançamento só; o extrato confirma depois. Nomes e documentos inventados.
 */
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CaptureItem,
  type CaptureLinkState,
  type CaptureList,
  type DeviceCreated,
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
let itauId: string;
let nuId: string;
let cardId: string;

async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function send(items: Partial<CaptureItem>[], from: DeviceCreated = dev) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/captures',
    payload: { items },
    headers: { [CSRF_HEADER]: '1', authorization: `Bearer ${from.token}` },
  });
  expect(res.statusCode).toBe(200);
}
const txs = async () =>
  ((await call('GET', '/api/transactions?from=2026-01-01&to=2026-12-31')).body as TxPage).items;

let n = 0;
const id = () => `01JF00000000000000000000${String(++n).padStart(2, '0')}`;
const WALLET = 'com.samsung.android.spay';
const SMS = 'com.google.android.apps.messaging';
const wallet = (postedAt: string, title: string, text: string): Partial<CaptureItem> => ({
  id: id(),
  packageName: WALLET,
  postedAt,
  title,
  text,
});
const sms = (postedAt: string, text: string): Partial<CaptureItem> => ({
  id: id(),
  packageName: SMS,
  postedAt,
  title: '29040',
  text,
});

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const OFX = new TextEncoder().encode(
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>99999\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260401000000[-03:EST]\r\n<DTEND>20260410000000[-03:EST]\r\n` +
    trn('20260402', '-52.00', 'P1', 'PIX TRANSF PADARIA 02/04') +
    trn('20260403', '26.00', 'P2', 'PIX TRANSF FULANO 03/04') +
    `</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>974.00\r\n<DTASOF>20260410000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-pix-'));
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
      name: 'Personnalite Visa Infinite',
      last4Main: '4321',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holder.body.id,
    })
  ).body.id;
  const account = (institutionName: string, name: string) =>
    call('POST', '/api/accounts', {
      institutionName,
      name,
      kind: 'checking',
      ownerPersonId: holder.body.id,
      openingBalanceCents: 100000,
      openingBalanceDate: '2026-03-31',
    });
  itauId = (await account('Itaú', 'Conta Itaú')).body.id;
  nuId = (await account('Nubank', 'Conta Nubank')).body.id;
  dev = (await call('POST', '/api/devices', { name: 'Galaxy' })).body as DeviceCreated;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Pix e carteira viram lançamento na hora', () => {
  it('SMS do Itaú lança na conta do Itaú; o aviso da carteira do mesmo Pix junta ao mesmo lançamento', async () => {
    await send([
      sms(
        '2026-04-02T12:00:00-03:00',
        'Itau: Pix enviado no valor de R$ 52,00 para PADARIA MODELO, CNPJ 00.000.000/0001-00.',
      ),
    ]);
    let items = await txs();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      origin: 'capture',
      kind: 'pix_out',
      direction: 'debit',
      amountCents: 5200,
      accountId: itauId,
      cardId: null,
      description: 'PADARIA MODELO',
    });
    // Dois apps (carteira, depois SMS), minutos de diferença: um lançamento só.
    await send([
      wallet(
        '2026-04-02T12:03:00-03:00',
        'Pagamento via Pix concluído',
        'R$ 52,00 foi pago a PADARIA MODELO.',
      ),
    ]);
    items = await txs();
    expect(items).toHaveLength(1);
    const list = (await call('GET', '/api/captures')).body as CaptureList;
    expect(list.items.filter((i) => i.status === 'pix_out' && i.booked)).toHaveLength(2);
  });

  it('dois Pix iguais do mesmo app são dois lançamentos', async () => {
    await send([
      sms(
        '2026-04-04T09:00:00-03:00',
        'Itau: Pix enviado no valor de R$ 5,00 para BELTRANO, CPF XXX.000.000-XX.',
      ),
      sms(
        '2026-04-04T09:05:00-03:00',
        'Itau: Pix enviado no valor de R$ 5,00 para BELTRANO, CPF XXX.000.000-XX.',
      ),
    ]);
    expect((await txs()).filter((t) => t.amountCents === 500)).toHaveLength(2);
  });

  it('o mesmo aviso republicado (segundos depois, outro ID) não duplica o lançamento', async () => {
    const text = 'Itau: Pix enviado no valor de R$ 7,00 para CICRANO TESTE, CPF XXX.000.000-XX.';
    await send([
      sms('2026-04-05T10:00:00.100-03:00', text),
      sms('2026-04-05T10:00:00.400-03:00', text),
      sms('2026-04-05T10:00:20-03:00', text),
    ]);
    expect((await txs()).filter((t) => t.amountCents === 700)).toHaveLength(1);
  });

  it('o mesmo Pix avisado pelo app do banco nos dois celulares é um lançamento só; outro igual do mesmo celular, não', async () => {
    const other = (await call('POST', '/api/devices', { name: 'Outro celular' })).body as DeviceCreated;
    const text = 'Itau: Pix enviado no valor de R$ 8,00 para DULANO TESTE, CPF XXX.000.000-XX.';
    await send([sms('2026-04-06T10:00:00-03:00', text)]);
    await send([sms('2026-04-06T10:03:00-03:00', text)], other);
    expect((await txs()).filter((t) => t.amountCents === 800)).toHaveLength(1);
    // Um segundo Pix igual, de verdade, avisado de novo pelo primeiro celular: é outro gasto.
    await send([sms('2026-04-06T10:10:00-03:00', text)]);
    expect((await txs()).filter((t) => t.amountCents === 800)).toHaveLength(2);
  });

  it('a notificação republicada horas depois (mesmo horário original) não duplica; outro SMS igual, sim', async () => {
    const text = 'Itau: Pix enviado no valor de R$ 9,00 para BELTRANO TESTE, CPF XXX.000.000-XX.';
    const w1 = Date.parse('2026-04-07T13:28:00-03:00');
    const w2 = Date.parse('2026-04-07T13:30:00-03:00');
    await send([{ ...sms('2026-04-07T13:28:01-03:00', text), when: w1 }]);
    await send([{ ...sms('2026-04-07T13:49:00-03:00', text), when: w1 }]);
    await send([{ ...sms('2026-04-07T15:43:00-03:00', text), when: w1 }]);
    expect((await txs()).filter((t) => t.amountCents === 900)).toHaveLength(1);
    // O segundo SMS de verdade, com texto igual e horário original próprio, é outro gasto.
    await send([{ ...sms('2026-04-07T13:30:01-03:00', text), when: w2 }]);
    expect((await txs()).filter((t) => t.amountCents === 900)).toHaveLength(2);
  });

  it('Pix recebido entra como receita e vai para a Revisão', async () => {
    await send([
      sms(
        '2026-04-03T08:00:00-03:00',
        'Itau: Pix recebido no valor de R$ 26,00 de FULANO DE TAL, CPF XXX.000.000-XX.',
      ),
    ]);
    const pix = (await txs()).find((t) => t.amountCents === 2600)!;
    expect(pix).toMatchObject({
      kind: 'pix_in',
      direction: 'credit',
      accountId: itauId,
      treatment: 'income',
      reviewStatus: 'pending',
    });
    const reviews = (await call('GET', '/api/reviews?reason=incoming_pix')).body as ReviewList;
    expect(reviews.items.some((r) => r.transaction?.id === pix.id)).toBe(true);
  });

  it('carteira sem banco e duas contas: espera a escolha da conta; escolher lança', async () => {
    await send([
      wallet('2026-04-05T18:00:00-03:00', 'Pagamento via Pix concluído', 'R$ 7,50 foi pago a ----------.'),
    ]);
    expect((await txs()).some((t) => t.amountCents === 750)).toBe(false);
    let state = (await call('GET', '/api/captures/links')).body as CaptureLinkState;
    expect(state.pixApps.find((a) => a.packageName === WALLET)).toMatchObject({
      pending: 1,
      autoAccountId: null,
    });
    const put = await call('PUT', '/api/captures/links', { pixAccounts: { [WALLET]: nuId }, cardLabels: {} });
    expect(put.status).toBe(200);
    state = put.body as CaptureLinkState;
    expect(state.pixAccounts[WALLET]).toBe(nuId);
    expect((await txs()).find((t) => t.amountCents === 750)).toMatchObject({
      accountId: nuId,
      description: 'Pix enviado',
    });
  });

  it('compra da carteira vai ao cartão do banco pelo nome mostrado', async () => {
    await send([
      wallet('2026-04-06T13:00:00-03:00', 'Itau Personnalite Visa Infinite', 'MERCADO BOM R$ 45,50'),
    ]);
    expect((await txs()).find((t) => t.amountCents === 4550)).toMatchObject({
      kind: 'purchase',
      cardId,
      origin: 'capture',
    });
  });

  it('o extrato confirma os Pix capturados sem duplicar', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${itauId}`,
      payload: Buffer.from(OFX),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: encodeURIComponent('extrato.ofx'),
      },
    });
    expect(res.statusCode).toBe(201);
    const r = res.json() as ImportSummary;
    expect(r.counts).toMatchObject({ lines: 2, new: 0, known: 2 });
    expect(r.lines.every((l) => l.link === 'Pix capturado no celular')).toBe(true);
    const items = await txs();
    expect(items.filter((t) => t.amountCents === 5200)).toHaveLength(1);
    expect(items.filter((t) => t.amountCents === 2600)).toHaveLength(1);
    expect(items.find((t) => t.amountCents === 5200)!.reconciliationStatus).toBe('matched');
  });

  it('dois Pix iguais capturados: o extrato com as duas linhas iguais funde um a um, sem duplicar', async () => {
    const two = new TextEncoder().encode(
      `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>99999\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260404000000[-03:EST]\r\n<DTEND>20260404000000[-03:EST]\r\n` +
        trn('20260404', '-5.00', 'Q1', 'PIX QRS BELTRANO 04/04') +
        trn('20260404', '-5.00', 'Q2', 'PIX QRS BELTRANO 04/04') +
        `</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0\r\n<DTASOF>20260404000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
    );
    const res = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${itauId}`,
      payload: Buffer.from(two),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: encodeURIComponent('dois.ofx'),
      },
    });
    expect(res.statusCode).toBe(201);
    const r = res.json() as ImportSummary;
    expect(r.counts).toMatchObject({ lines: 2, new: 0, known: 2 });
    const fives = (await txs()).filter((t) => t.amountCents === 500);
    expect(fives).toHaveLength(2);
    expect(fives.every((t) => t.reconciliationStatus === 'matched')).toBe(true);
  });

  it('aviso do app do banco com o nome do cartão: vai para o plástico adicional dele, como terceiro', async () => {
    const holder = (await call('GET', '/api/people')).body.find((p: { role: string }) => p.role === 'holder');
    const mae = (await call('POST', '/api/people', { name: 'Rosângela Teste', role: 'third_party' })).body.id;
    const uni = (
      await call('POST', '/api/cards', {
        institutionName: 'Itaú',
        name: 'Uniclass Teste Black',
        last4Main: '5544',
        dueDay: 5,
        closingDaysBeforeDue: 7,
        holderPersonId: holder.id,
      })
    ).body.id;
    const add = (kind: string, last4: string) =>
      call('POST', `/api/cards/${uni}/plastics`, { last4, kind, personId: mae });
    const post = (hhmm: string, value: string) =>
      send([
        {
          id: id(),
          packageName: 'com.itau',
          postedAt: `2026-04-09T${hhmm}:00-03:00`,
          title: 'Sua compra foi aprovada',
          text: `Compra aprovada de R$ ${value} no dia 09/04 às ${hhmm} no cartão Uniclass Teste`,
        },
      ]);
    // Sem plástico adicional cadastrado: segue com o titular.
    await post('10:00', '11,11');
    expect((await txs()).find((t) => t.amountCents === 1111)).toMatchObject({
      cardId: uni,
      treatment: 'personal',
    });
    // Com o adicional da mãe: compra dela, como terceiro.
    expect((await add('additional', '9911')).status).toBe(201);
    await post('11:00', '22,22');
    const all = (await call('GET', '/api/transactions?from=2026-01-01&to=2026-12-31&others=1'))
      .body as TxPage;
    expect(all.items.find((t) => t.amountCents === 2222)).toMatchObject({
      cardId: uni,
      treatment: 'third_party',
      personId: mae,
    });
  });

  it('compra do app do banco sem cartão no aviso: espera a escolha do cartão do app; escolher lança', async () => {
    const holder = (await call('GET', '/api/people')).body.find((p: { role: string }) => p.role === 'holder');
    const second = (
      await call('POST', '/api/cards', {
        institutionName: 'Itaú',
        name: 'Azul Mastercard',
        last4Main: '8765',
        dueDay: 5,
        closingDaysBeforeDue: 7,
        holderPersonId: holder.id,
      })
    ).body.id;
    await send([
      {
        id: id(),
        packageName: 'com.itau',
        postedAt: '2026-04-08T09:48:00-03:00',
        title: 'Sua compra foi aprovada',
        text: 'Olá! Compra aprovada de R$ 51,00 em VALDECI TOL no dia 08/04 às 09:48 no seu cartão Itau. Boas compras.',
      },
    ]);
    expect((await txs()).some((t) => t.amountCents === 5100)).toBe(false);
    let state = (await call('GET', '/api/captures/links')).body as CaptureLinkState;
    expect(state.cardAppsSeen.find((a) => a.packageName === 'com.itau')).toMatchObject({
      pending: 1,
      autoCardId: null,
    });
    const put = await call('PUT', '/api/captures/links', { cardApps: { 'com.itau': second } });
    expect(put.status).toBe(200);
    state = put.body as CaptureLinkState;
    expect(state.cardApps['com.itau']).toBe(second);
    expect((await txs()).find((t) => t.amountCents === 5100)).toMatchObject({
      kind: 'purchase',
      cardId: second,
    });
  });
});
