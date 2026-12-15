import { CSRF_HEADER, FILE_NAME_HEADER, type TxDetail, type TxPage } from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let holder: string;
let acct: string;

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (body: string) =>
  new TextEncoder().encode(
    `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>33333\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
  );

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
const card = (institutionName: string, last4Main: string) =>
  call('POST', '/api/cards', {
    institutionName,
    name: `Cartão ${institutionName}`,
    last4Main,
    dueDay: 10,
    closingDaysBeforeDue: 7,
    holderPersonId: holder,
  });
const txBy = async (desc: string) => {
  const items = ((await call('GET', '/api/transactions?limit=100')).body as TxPage).items;
  const id = items.find((t) => t.description.startsWith(desc))!.id;
  return (await call('GET', `/api/transactions/${id}`)).body as TxDetail;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-cardpay-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  holder = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  acct = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder,
    })
  ).body.id;
  expect((await card('Itaú', '1234')).status).toBe(201);
  const up = await app.inject({
    method: 'POST',
    url: `/api/imports?accountId=${acct}`,
    payload: Buffer.from(
      ofx(
        trn('20260310', '-1234.56', 'C1', 'PAG BOLETO NU PAGAMENTOS SA') +
          trn('20260311', '-800.00', 'C2', 'PAG BOLETO ITAU UNIBANCO HOLDING S A') +
          trn('20260312', '-950.00', 'C3', 'PAG BOLETO APSA ADMINISTRACAO PREDIAL'),
      ),
    ),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: 'extrato.ofx',
    },
  });
  expect(up.statusCode).toBe(201);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('pagamento de fatura por boleto', () => {
  it('sem cartão do emissor, o boleto continua boleto', async () => {
    const nu = await txBy('PAG BOLETO NU');
    expect([nu.kind, nu.treatment]).toEqual(['bill_payment', 'personal']);
  });

  it('cadastrar o cartão do emissor converte o boleto em pagamento de fatura', async () => {
    expect((await card('Nubank', '9876')).status).toBe(201);
    const nu = await txBy('PAG BOLETO NU');
    expect([nu.kind, nu.treatment]).toEqual(['card_payment', 'transfer']);
    expect(nu.history.some((h) => h.actor === 'system')).toBe(true);
    // Banco que cobra outras coisas por boleto: só com fatura de mesmo valor.
    expect((await txBy('PAG BOLETO ITAU')).kind).toBe('bill_payment');
    expect((await txBy('PAG BOLETO APSA')).kind).toBe('bill_payment');
  });
});
