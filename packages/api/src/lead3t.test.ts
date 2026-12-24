import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type Lead3tPreview,
  type Lead3tStatus,
  type TxPage,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanDescription, holdOf } from './lead3t';
import { buildServer } from './server';

const KEY = `l3t_${'k'.repeat(43)}`;
const CODE = 'L3T-AAAA-BBBB-CCCC';
const open: { app: FastifyInstance; dir: string }[] = [];

afterEach(async () => {
  for (const { app, dir } of open.splice(0)) {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
  vi.unstubAllGlobals();
});

interface Sent {
  creditos: { id: string; dia: string; valor: number; pagador: string; descricao: string }[];
  removidos: string[];
}

/** Lead3T de mentira: responde como a API real e guarda o que chegou. */
function fakeLead3t() {
  const s = { sent: [] as Sent[], calls: [] as string[], fail: 0 as number, offline: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace('https://app.lead3t.com/api/conector/v1/', '');
      s.calls.push(`${init.method} ${path}`);
      if (s.offline) throw new TypeError('fetch failed');
      const reply = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code });
      if (s.fail) return reply(s.fail, { erro: 'x' });
      const auth = (init.headers as Record<string, string>).authorization;
      if (path === 'conexao' && init.method === 'POST') {
        const { codigo, app } = JSON.parse(init.body as string) as { codigo: string; app: string };
        return codigo === CODE && app === 'ped-grana'
          ? reply(200, {
              chave: KEY,
              destino: { nome: 'Console Lead3T', endereco: 'https://app.lead3t.com' },
              aceita: ['creditos'],
            })
          : reply(400, { erro: 'codigo_invalido' });
      }
      if (auth !== `Bearer ${KEY}`) return reply(401, { erro: 'sem_acesso' });
      if (path === 'lancamentos') s.sent.push(JSON.parse(init.body as string) as Sent);
      return reply(200, { ok: true });
    }),
  );
  return s;
}

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (body: string) =>
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>11111\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ped-lead3t-'));
  const app = await buildServer({ dataDir: dir, autoBackup: false });
  open.push({ app, dir });
  let cookie = '';
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
    const session = res.cookies.find((c) => c.name === 'ped_session');
    if (session) cookie = `ped_session=${session.value}`;
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  const auth = await call('POST', '/api/auth/setup', { password: 'senha-forte-123' });
  expect(auth).toMatchObject({ status: 200 });
  const holder = (await call('POST', '/api/people', { name: 'Fulano Teste da Silva', role: 'holder' })).body
    .id;
  const account = async (name: string) =>
    (
      await call('POST', '/api/accounts', {
        institutionName: 'Banco',
        name,
        kind: 'checking',
        ownerPersonId: holder,
      })
    ).body.id as string;
  const pj = await account('Conta PJ');
  const upload = async (body: string, accountId = pj) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${accountId}`,
      payload: Buffer.from(ofx(body)),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato.ofx',
      },
    });
    expect(res.statusCode).toBe(201);
  };
  const connect = () => call('POST', '/api/lead3t/connect', { code: CODE });
  const choose = (since = '2026-03-01') => call('PUT', '/api/lead3t/choice', { accountIds: [pj], since });
  const sync = async () => (await call('POST', '/api/lead3t/sync')).body as Lead3tStatus;
  const preview = async (since = '2026-03-01') =>
    (await call('POST', '/api/lead3t/preview', { accountIds: [pj], since })).body as Lead3tPreview;
  const tx = async (memo: string) =>
    ((await call('GET', '/api/transactions?limit=100')).body as TxPage).items.find((t) =>
      t.description.startsWith(memo),
    )!;
  return { call, upload, connect, choose, sync, preview, tx, account, dir };
}

const STATEMENT =
  trn('20260310', '1750.00', 'A1', 'PIX TRANSF CASA IPE10/03') +
  trn('20260311', '2000.00', 'A2', 'TED FULANO TESTE DA SILVA') +
  trn('20260312', '180.00', 'A3', 'CREDITO DIVERSO') +
  trn('20260313', '-90.00', 'A4', 'PIX TRANSF MERCADO13/03') +
  trn('20260314', '3.21', 'A5', 'REND PAGO APLIC AUT MAIS');

describe('conector Lead3T', () => {
  it('troca o código pela chave, não envia nada antes da escolha e não deixa a chave vazar', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    expect((await s.call('POST', '/api/lead3t/connect', { code: 'nada' })).status).toBe(400);
    const wrong = await s.call('POST', '/api/lead3t/connect', { code: 'L3T-ZZZZ-ZZZZ-ZZZZ' });
    expect(wrong).toMatchObject({ status: 400, body: { error: expect.stringContaining('gere outro') } });
    const ok = await s.connect();
    expect(ok.body).toMatchObject({
      connected: true,
      choice: null,
      destination: { name: 'Console Lead3T', host: 'app.lead3t.com' },
    });
    await s.sync();
    expect(l.sent).toEqual([]);
    expect((await s.connect()).status).toBe(409);
    expect(JSON.stringify(ok.body)).not.toContain(KEY);
    expect(JSON.stringify((await s.call('GET', '/api/export/json')).body)).not.toContain(KEY);
    expect(readFileSync(join(s.dir, 'events.log'), 'utf8')).not.toContain(KEY);
  });

  it('envia só dia, valor, pagador e descrição; o titular nunca vai e o sem pagador espera', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    const p = await s.preview();
    expect(p.go.map((c) => [c.payer, c.amountCents])).toEqual([['CASA IPE', 175000]]);
    expect(p.goCents).toBe(175000);
    expect(p.stay.map((c) => [c.amountCents, c.hold])).toEqual([
      [18000, 'unknown'],
      [200000, 'self'],
    ]);
    expect(p.others).toBe(1);

    await s.connect();
    const st = (await s.choose()).body as Lead3tStatus;
    expect(l.sent).toHaveLength(1);
    expect(l.sent[0]!.removidos).toEqual([]);
    expect(l.sent[0]!.creditos).toEqual([
      {
        id: p.go[0]!.id,
        dia: '2026-03-10',
        valor: 175000,
        pagador: 'CASA IPE',
        descricao: expect.any(String),
      },
    ]);
    expect(st).toMatchObject({ waiting: 1, pending: 0, lastError: null });
    expect(st.log).toMatchObject([{ created: 1, updated: 0, removed: 0, first: true }]);

    // Nada mudou: não envia de novo.
    await s.sync();
    expect(l.sent).toHaveLength(1);

    const [unknown, self] = p.stay;
    expect((await s.call('PUT', `/api/lead3t/credits/${self!.id}/release`, { released: true })).status).toBe(
      409,
    );
    expect(
      (await s.call('PUT', `/api/lead3t/credits/${unknown!.id}/release`, { released: true })).status,
    ).toBe(200);
    expect((await s.sync()).waiting).toBe(0);
    expect(l.sent[1]!.creditos).toMatchObject([{ id: unknown!.id, valor: 18000, pagador: '' }]);
  });

  it('respeita a data e as contas escolhidas', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    const other = await s.account('Conta pessoal');
    await s.connect();
    await s.choose('2026-03-11');
    expect(l.sent).toEqual([]);
    await s.call('PUT', '/api/lead3t/choice', { accountIds: [other], since: '2026-01-01' });
    expect(l.sent).toEqual([]);
    expect(
      (await s.call('PUT', '/api/lead3t/choice', { accountIds: ['x'], since: '2026-01-01' })).status,
    ).toBe(404);
    expect((await s.call('PUT', '/api/lead3t/choice', { accountIds: [], since: '2026-01-01' })).status).toBe(
      400,
    );
  });

  it('depois de importar, envia sozinho; excluir retira', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.connect();
    await s.choose();
    await s.upload(STATEMENT);
    await vi.waitFor(() => expect(l.sent).toHaveLength(1), { timeout: 8000, interval: 100 });
    const paid = await s.tx('PIX TRANSF CASA');
    expect(
      (await s.call('DELETE', `/api/transactions/${paid.id}`, { version: paid.version })).status,
    ).toBeLessThan(300);
    const st = await s.sync();
    expect(l.sent.at(-1)).toEqual({ creditos: [], removidos: [paid.id] });
    expect(st.log[0]).toMatchObject({ created: 0, removed: 1, first: false });
  });

  it('sem internet fica na fila e vai na próxima, sem perder nem repetir', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    await s.connect();
    l.offline = true;
    const off = (await s.choose()).body as Lead3tStatus;
    expect(off).toMatchObject({ connected: true, pending: 1, log: [] });
    expect(off.lastError).toContain('fila');
    expect(off.queuedSince).toBeTruthy();
    l.offline = false;
    const on = await s.sync();
    expect(on).toMatchObject({ pending: 0, lastError: null, queuedSince: null });
    expect(on.log).toMatchObject([{ created: 1, first: true, queuedSince: off.queuedSince }]);
    expect(l.sent).toHaveLength(1);
  });

  it('acesso revogado no Lead3T desliga aqui; conectar de novo manda outra vez com os mesmos ids', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    await s.connect();
    await s.choose();
    await s.upload(trn('20260320', '99.00', 'B1', 'PIX TRANSF OUTRO CLIENTE20/03'));
    l.fail = 401;
    const off = await s.sync();
    expect(off.connected).toBe(false);
    expect(off.lastError).toContain('revogado');
    l.fail = 0;
    await s.connect();
    await s.choose();
    const again = l.sent.at(-1)!.creditos.map((c) => c.id);
    expect(again).toHaveLength(2);
    expect(again).toContain(l.sent[0]!.creditos[0]!.id);
  });

  it('desconectar revoga lá e apaga a chave aqui, mesmo sem internet', async () => {
    const l = fakeLead3t();
    const s = await setup();
    await s.upload(STATEMENT);
    await s.connect();
    expect((await s.call('DELETE', '/api/lead3t')).body).toEqual({ ok: true, revoked: true });
    expect(l.calls.at(-1)).toBe('DELETE conexao');
    await s.connect();
    l.offline = true;
    expect((await s.call('DELETE', '/api/lead3t')).body).toEqual({ ok: true, revoked: false });
    expect(((await s.call('GET', '/api/lead3t')).body as Lead3tStatus).connected).toBe(false);
    const n = l.calls.length;
    await s.sync();
    expect(l.calls).toHaveLength(n);
  });
});

describe('quem pode ir', () => {
  const names = ['FULANO TESTE DA SILVA'];
  const hold = (counterparty: string | null, extra: object = {}) =>
    holdOf({ counterparty, treatment: 'income', ownLink: null, ...extra }, names);
  it('o titular nunca vai, nem por marcação, vínculo ou nome com sobra', () => {
    expect(hold('Fulano Teste da Silva')).toBe('self');
    expect(hold('FULANO TESTE DA SILVA 1234')).toBe('self');
    expect(hold('CASA IPE', { treatment: 'transfer' })).toBe('self');
    expect(hold('CASA IPE', { ownLink: 'confirmed' })).toBe('self');
  });
  it('nome cortado que pode ser o titular e crédito sem nome esperam', () => {
    expect(hold('FULANO T')).toBe('maybe_self');
    expect(hold('FULANO')).toBe('maybe_self');
    expect(hold(null)).toBe('unknown');
    expect(hold('  ')).toBe('unknown');
    expect(hold('CASA IPE')).toBe(null);
  });
  it('a descrição sai sem documento, agência e conta', () => {
    const clean = cleanDescription(
      'Pix recebido - CASA IPE - •••.123.456-•• - BANCO X Agência: 1 Conta: 12345678-9',
    );
    expect(clean).toContain('CASA IPE');
    expect(clean).not.toMatch(/\d{3}|•/);
    expect(cleanDescription('PIX 12.345.678/0001-90 LOJA')).toBe('PIX LOJA');
    expect(cleanDescription('PIX TRANSF CASA 18/12')).toBe('PIX TRANSF CASA 18/12');
  });
});
