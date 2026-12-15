import { makeXlsx, serial } from '@ped/importers/testing';
import { CSRF_HEADER, FILE_NAME_HEADER, type InboxFile, type InboxResult } from '@ped/shared';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let inbox: string;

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
function fatura(total: number, lines: Row[], month = 'Março/2026', due = '2026-03-05') {
  const rows: Record<number, Row> = {
    8: [null, `Fatura Paga - ${month}`],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, total, null, serial(due)],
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
const FATURA = fatura(119.9, [
  line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-02-07', 'Padaria Real', 20),
  line('2026-02-12', 'Padaria Real', 15),
  line('2026-02-14', 'Uber Trip', 30),
  line('2026-02-15', 'Mercado Bom', 15),
  line('2026-02-03', 'Pagamento Efetuado', -900),
]);
const FATURA_ABRIL = fatura(
  73,
  [
    line('2026-03-08', 'Padaria Real', 18),
    line('2026-03-09', 'Uber Trip', 25),
    line('2026-03-10', 'Mercado Bom', 30),
  ],
  'Abril/2026',
  '2026-04-05',
);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-inbox-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  await call('POST', '/api/people', { name: 'Ana Souza', role: 'dependent' });
  await call('POST', '/api/accounts', {
    institutionName: 'Itaú',
    name: 'Conta corrente',
    kind: 'checking',
    ownerPersonId: holderId,
  });
  await call('POST', '/api/cards', {
    institutionName: 'Itaú',
    name: 'Itau Uniclass Black',
    last4Main: '1234',
    dueDay: 5,
    closingDaysBeforeDue: 7,
    holderPersonId: holderId,
  });
  inbox = join(dir, 'inbox');
  mkdirSync(inbox, { recursive: true });
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function upload(bytes: Uint8Array, name = 'fatura.xlsx') {
  const res = await app.inject({
    method: 'POST',
    url: '/api/imports',
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: name,
    },
  });
  return { status: res.statusCode, body: res.json() };
}
describe('caixa de entrada do servidor', () => {
  it('exige sessão e lista só .xlsx/.ofx', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/imports/inbox' })).statusCode).toBe(401);
    writeFileSync(join(inbox, 'notas.txt'), 'x');
    writeFileSync(join(inbox, 'extrato.ofx'), 'não é ofx');
    writeFileSync(join(inbox, 'marco.xlsx'), FATURA);
    writeFileSync(join(inbox, 'abril.xlsx'), FATURA_ABRIL);
    const files = (await call('GET', '/api/imports/inbox')).body as InboxFile[];
    // Faturas antes dos extratos.
    expect(files.map((f) => f.name)).toEqual(['abril.xlsx', 'marco.xlsx', 'extrato.ofx']);
  });

  it('devolve o arquivo para conferir e recusa nomes fora da pasta', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/imports/inbox/marco.xlsx',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(Buffer.from(FATURA))).toBe(true);
    expect((await call('GET', '/api/imports/inbox/..%2Fped.db')).status).toBe(400);
    expect((await call('GET', '/api/imports/inbox/nao-existe.xlsx')).status).toBe(404);
  });

  it('importa todos, apaga os gravados e mantém os que falharam', async () => {
    await upload(FATURA); // importado antes pelo fluxo normal
    const results = (await call('POST', '/api/imports/inbox', {})).body as InboxResult[];
    expect(results.map((r) => [r.name, r.status])).toEqual([
      ['abril.xlsx', 'imported'],
      ['marco.xlsx', 'duplicate'],
      ['extrato.ofx', 'error'],
    ]);
    expect(results[0]!.newCount).toBe(3);
    expect(existsSync(join(inbox, 'abril.xlsx'))).toBe(false);
    expect(existsSync(join(inbox, 'marco.xlsx'))).toBe(false);
    expect(existsSync(join(inbox, 'extrato.ofx'))).toBe(true);
    expect((await call('DELETE', '/api/imports/inbox/extrato.ofx')).status).toBe(204);
    expect((await call('GET', '/api/imports/inbox')).body).toEqual([]);
  });
});
