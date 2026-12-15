import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type ReviewList,
  type RuleInfo,
  type ThirdPartyItem,
  type ThirdPartySettlement,
  type TxDetail,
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
let acct: string;
let mae: string;
let tia: string;

type Row = (string | number | null)[];
const line = (date: string, desc: string, value: number, adic = false): Row => [
  null,
  serial(date),
  desc,
  null,
  value,
  null,
  adic ? 'Adicional' : 'Titular',
  adic ? 'ROSANGELA M S' : 'PEDRO',
  'Físico',
  adic ? '****7777' : '****1234',
];
function fatura(total: number, lines: Row[]) {
  const rows: Record<number, Row> = {
    8: [null, 'Fatura Paga - Março/2026'],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, total, null, serial('2026-03-05')],
    14: ['', 'Data', 'Lançamento', 'Parcelamento', 'Valor', '', 'Titularidade', 'Nome', 'Tipo do cartão'],
  };
  rows[14]!.push('Número do cartão');
  lines.forEach((l, i) => (rows[15 + i] = l));
  return makeXlsx(rows);
}
const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (body: string) =>
  new TextEncoder().encode(
    `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>11111\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
  );

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function upload(bytes: Uint8Array, name: string, accountId?: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/imports${accountId ? `?accountId=${accountId}` : ''}`,
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: encodeURIComponent(name),
    },
  });
  return res.statusCode;
}
const settlement = async () => (await call('GET', '/api/third-parties')).body as ThirdPartySettlement;
const pixReview = async (desc: string) =>
  ((await call('GET', '/api/reviews?limit=500&reason=incoming_pix')).body as ReviewList).items.find((i) =>
    i.transaction?.description.startsWith(desc),
  )!;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-third-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id as string;
  mae = (await call('POST', '/api/people', { name: 'Rosângela', role: 'third_party' })).body.id as string;
  tia = (await call('POST', '/api/people', { name: 'Marta', role: 'third_party' })).body.id as string;
  acct = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder,
    })
  ).body.id as string;
  const card = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holder,
    })
  ).body.id as string;
  expect(
    (await call('POST', `/api/cards/${card}/plastics`, { last4: '7777', kind: 'additional', personId: mae }))
      .status,
  ).toBe(201);
  // Fatura de março: R$ 150 dela (compra de 160 menos estorno de 10) e R$ 50 meus.
  expect(
    await upload(
      fatura(200, [
        line('2026-02-10', 'Farmacia Boa', 160, true),
        line('2026-02-12', 'Estorno Farmacia Boa', -10, true),
        line('2026-02-14', 'Padaria Real', 50),
      ]),
      'fatura.xlsx',
    ),
  ).toBe(201);
  expect(
    await upload(
      ofx(
        trn('20260306', '150.00', 'P1', 'PIX TRANSF JOAO CARLOS 06/03') +
          trn('20260320', '40.00', 'P2', 'PIX TRANSF ROSANGELA M 20/03') +
          trn('20260321', '25.00', 'P3', 'PIX TRANSF FULANO 21/03'),
      ),
      'extrato.ofx',
      acct,
    ),
  ).toBe(201);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('acerto com terceiros', () => {
  it('soma as compras dela pela fatura e sugere os Pix pelo valor ou pelo nome', async () => {
    const s = await settlement();
    expect(s.people.map((p) => p.name)).toEqual(['Marta', 'Rosângela']);
    const r = s.people.find((p) => p.personId === mae)!;
    expect(r.balanceCents).toBe(15000);
    expect(r.months).toEqual([
      { month: '2026-03', spentCents: 15000, paidCents: 0, balanceCents: 15000, excluded: false },
    ]);
    expect(r.lastPayment).toBeNull();
    // O Pix de outro nome, com o valor exato da parte dela e perto do vencimento, e o Pix com o nome dela.
    const by = new Map(s.suggestions.map((x) => [x.description.slice(0, 22), x]));
    expect(by.get('PIX TRANSF JOAO CARLOS')).toMatchObject({
      personId: mae,
      why: 'o valor é a parte da pessoa na fatura de 03/2026',
    });
    expect(by.get('PIX TRANSF ROSANGELA M')).toMatchObject({
      personId: mae,
      why: 'o remetente tem o mesmo nome',
    });
    expect(s.suggestions.some((x) => x.description.startsWith('PIX TRANSF FULANO'))).toBe(false);
  });

  it('"De terceiro" exige uma pessoa Terceiro, fica fora das receitas e entra no acerto', async () => {
    const item = await pixReview('PIX TRANSF JOAO CARLOS');
    const send = (body: object) => call('POST', `/api/reviews/${item.id}/incoming-pix`, body);
    expect((await send({ version: item.version, choice: 'third_party' })).status).toBe(400);
    expect((await send({ version: item.version, choice: 'third_party', personId: acct })).status).toBe(422);
    const ok = await send({ version: item.version, choice: 'third_party', personId: mae });
    expect(ok.status).toBe(200);
    const d = (await call('GET', `/api/transactions/${item.transaction!.id}`)).body as TxDetail;
    expect(d.treatment).toBe('third_party');
    expect(d.personId).toBe(mae);

    const r = (await settlement()).people.find((p) => p.personId === mae)!;
    expect(r.balanceCents).toBe(0);
    expect(r.months[0]).toMatchObject({ month: '2026-03', spentCents: 15000, paidCents: 15000 });
    expect(r.lastPayment).toEqual({ date: '2026-03-06', amountCents: 15000 });

    const items = (await call('GET', `/api/third-parties/${mae}/items?month=2026-03`))
      .body as ThirdPartyItem[];
    expect(items[0]).toMatchObject({ type: 'payment', amountCents: 15000, where: 'Conta corrente' });
    expect(items.map((i) => [i.type, i.amountCents]).sort()).toEqual([
      ['payment', 15000],
      ['purchase', 16000],
      ['refund', 1000],
    ]);
    expect((await call('GET', `/api/third-parties/${mae}/items?month=2026-13`)).status).toBe(400);
    expect((await call('GET', `/api/third-parties/${acct}/items?month=2026-03`)).status).toBe(404);
  });

  it('"Não é dela" tira a sugestão daquela pessoa e "restore" devolve', async () => {
    const item = await pixReview('PIX TRANSF ROSANGELA M');
    const path = `/api/reviews/${item.id}/third-party-suggestion`;
    expect((await call('POST', path, { personId: mae })).status).toBe(200);
    expect((await settlement()).suggestions.some((x) => x.reviewId === item.id)).toBe(false);
    // Continua aberto na revisão.
    expect((await pixReview('PIX TRANSF ROSANGELA M')).id).toBe(item.id);
    expect((await call('POST', path, { personId: mae, restore: true })).status).toBe(200);
    expect((await settlement()).suggestions.find((x) => x.reviewId === item.id)?.personId).toBe(mae);
  });

  it('"Desfazer" volta o Pix como estava, apaga a regra criada junto e reabre a revisão', async () => {
    const item = await pixReview('PIX TRANSF ROSANGELA M');
    const before = (await call('GET', `/api/transactions/${item.transaction!.id}`)).body as TxDetail;
    const res = await call('POST', `/api/reviews/${item.id}/incoming-pix`, {
      version: item.version,
      choice: 'third_party',
      personId: mae,
      rule: true,
    });
    expect(res.status).toBe(200);
    const undo = await call('POST', `/api/reviews/${item.id}/incoming-pix/undo`);
    expect(undo.status).toBe(200);
    const d = (await call('GET', `/api/transactions/${item.transaction!.id}`)).body as TxDetail;
    expect(d.treatment).toBe(before.treatment);
    expect(d.personId).toBe(before.personId);
    expect(((await call('GET', '/api/rules')).body as RuleInfo[]).some((x) => x.id === res.body.ruleId)).toBe(
      false,
    );
    const s = await settlement();
    expect(s.people.find((p) => p.personId === mae)!.balanceCents).toBe(0); // só o Pix do João (teste anterior)
    expect(s.suggestions.some((x) => x.reviewId === item.id)).toBe(true);
    // Desfazer de novo: não há mais decisão.
    expect((await call('POST', `/api/reviews/${item.id}/incoming-pix/undo`)).status).toBe(409);
  });

  it('com "sempre que vier de", a regra marca o Pix como terceiro e da pessoa', async () => {
    const item = await pixReview('PIX TRANSF ROSANGELA M');
    const res = await call('POST', `/api/reviews/${item.id}/incoming-pix`, {
      version: item.version,
      choice: 'third_party',
      personId: mae,
      rule: true,
    });
    expect(res.status).toBe(200);
    const rule = ((await call('GET', '/api/rules')).body as RuleInfo[]).find(
      (x) => x.id === res.body.ruleId,
    )!;
    expect(rule.name).toBe('Pix de "ROSANGELA M" é de terceiro');
    expect(rule.actions).toEqual([
      { type: 'set_treatment', treatment: 'third_party' },
      { type: 'set_person', personId: mae },
    ]);
    const r = (await settlement()).people.find((p) => p.personId === mae)!;
    expect(r.balanceCents).toBe(-4000);
    expect((await settlement()).people.find((p) => p.personId === tia)!.months).toEqual([]);
  });

  it('"Transferência Recebida - Fulano" (TED da NuConta) também é sugerida e confirmada como de terceiro', async () => {
    const nu = (
      await call('POST', '/api/accounts', { institutionName: 'Nubank', name: 'NuConta', kind: 'checking' })
    ).body.id as string;
    const body = trn('20260325', '33.00', 'T1', 'TRANSFERENCIA RECEBIDA - MARTA S - BANCO X');
    expect(await upload(ofx(body), 'nuconta.ofx', nu)).toBe(201);
    const s = await settlement();
    const sug = s.suggestions.find((x) => x.description.startsWith('TRANSFERENCIA RECEBIDA - MARTA'))!;
    expect(sug).toMatchObject({ personId: tia, why: 'o remetente tem o mesmo nome', amountCents: 3300 });
    const res = await call('POST', `/api/reviews/${sug.reviewId}/incoming-pix`, {
      version: sug.reviewVersion,
      choice: 'third_party',
      personId: tia,
    });
    expect(res.status).toBe(200);
    const d = (await call('GET', `/api/transactions/${sug.transactionId}`)).body as TxDetail;
    expect(d).toMatchObject({ treatment: 'third_party', treatmentLocked: true, personId: tia });
    expect((await settlement()).people.find((p) => p.personId === tia)!.lastPayment).toEqual({
      date: '2026-03-25',
      amountCents: 3300,
    });
  });

  it('início do acerto: meses antes dele aparecem, mas ficam fora do saldo, e dá para voltar a contar tudo', async () => {
    const before = (await settlement()).people.find((p) => p.personId === tia)!;
    expect(before.settleFrom).toBeNull();
    expect(before.months.length).toBeGreaterThan(0);
    const patch = (body: object) => call('PATCH', `/api/people/${tia}`, body);
    expect((await patch({ version: before.version, settleFrom: '2026-13' })).status).toBe(400);
    expect((await patch({ version: before.version, settleFrom: '2026-04' })).status).toBe(200);
    const after = (await settlement()).people.find((p) => p.personId === tia)!;
    expect(after).toMatchObject({ settleFrom: '2026-04', balanceCents: 0 });
    expect(after.months.length).toBe(before.months.length);
    expect(after.months.every((m) => m.excluded && m.balanceCents === null)).toBe(true);
    // Versão velha: conflito, nada muda.
    expect((await patch({ version: before.version, settleFrom: null })).status).toBe(409);
    expect((await patch({ version: after.version, settleFrom: null })).status).toBe(200);
    const back = (await settlement()).people.find((p) => p.personId === tia)!;
    expect(back.balanceCents).toBe(before.balanceCents);
    expect(back.months).toEqual(before.months);
  });
});
