import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CategoryTree,
  type RuleSuggestion,
  type TxDetail,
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
let cats: CategoryTree[];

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
function fatura(total: number, lines: Row[], month: string, due: string) {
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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-learn-'));
  app = await buildServer({ dataDir: dir, autoBackup: false });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  await call('POST', '/api/cards', {
    institutionName: 'Itaú',
    name: 'Itau Uniclass Black',
    last4Main: '1234',
    dueDay: 5,
    closingDaysBeforeDue: 7,
    holderPersonId: holderId,
  });
  const f1 = fatura(
    100,
    [
      line('2026-02-07', 'Padaria Real', 20),
      line('2026-02-12', 'Padaria Real', 15),
      line('2026-02-14', 'Uber Trip', 30),
      line('2026-02-15', 'Mercado Bom', 15),
      line('2026-02-16', 'Mercado Bom', 20),
    ],
    'Março/2026',
    '2026-03-05',
  );
  const f2 = fatura(
    43,
    [line('2026-03-08', 'Padaria Real', 18), line('2026-03-09', 'Uber Trip', 25)],
    'Abril/2026',
    '2026-04-05',
  );
  expect((await upload(f1, 'marco.xlsx')).status).toBe(201);
  expect((await upload(f2, 'abril.xlsx')).status).toBe(201);
  cats = (await call('GET', '/api/categories')).body as CategoryTree[];
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function upload(bytes: Uint8Array, name: string) {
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
const all = async (d: string) =>
  ((await call('GET', '/api/transactions?limit=200')).body as TxPage).items
    .filter((i) => i.description === d)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
const setCat = async (id: string, categoryId: string | null, scope = 'one') => {
  const version = ((await call('GET', `/api/transactions/${id}`)).body as TxDetail).version;
  const r = await call('POST', `/api/transactions/${id}/category`, { version, categoryId, scope });
  expect(r.status).toBe(200);
  return r;
};
const suggestions = async (qs = '') =>
  (await call('GET', `/api/rule-suggestions${qs}`)).body as RuleSuggestion[];

describe('aprendizado de categoria (4.3)', () => {
  let catA: string;
  let catB: string;
  beforeAll(() => {
    catA = cats[0]!.id;
    catB = cats[1]!.id;
  });

  it('uma escolha só não basta; a segunda (mesmo confirmando o histórico) gera a sugestão com prévia', async () => {
    const [p1, p2, p3] = await all('Padaria Real');
    await setCat(p1!.id, catA);
    // O histórico já levou a categoria para as outras padarias, mas isso não é uma escolha sua.
    expect((await all('Padaria Real')).map((p) => p.categorySource)).toEqual(['user', 'history', 'history']);
    expect(await suggestions()).toEqual([]);

    await setCat(p2!.id, catA);
    const [s] = await suggestions();
    expect(s).toMatchObject({
      key: `cat:${s!.merchantId}:${catA}`,
      merchantName: 'Padaria Real',
      categoryId: catA,
      corrections: 2,
      matched: 3,
    });
    expect(s!.rule).toMatchObject({
      conditions: { field: 'merchant', op: 'equals', value: 'Padaria Real' },
      actions: [{ type: 'set_category', categoryId: catA }],
      applyMode: 'retroactive',
    });
    expect(typeof s!.changed).toBe('number');

    // Filtro pelo lançamento (o aviso no detalhe): só o estabelecimento dele.
    expect((await suggestions(`?transactionId=${p3!.id}`)).map((x) => x.key)).toEqual([s!.key]);
    const [uber] = await all('Uber Trip');
    expect(await suggestions(`?transactionId=${uber!.id}`)).toEqual([]);
    expect((await call('GET', '/api/rule-suggestions?transactionId=nao-existe')).status).toBe(404);

    // Aceitar = criar pela rota de regras; com a regra cobrindo o estabelecimento, a sugestão some.
    expect((await call('POST', '/api/rules', s!.rule)).status).toBe(201);
    expect(await suggestions()).toEqual([]);
  });

  it('uma troca em bloco conta como uma ação só', async () => {
    const [m1] = await all('Mercado Bom');
    await setCat(m1!.id, catB, 'all');
    expect(await suggestions()).toEqual([]);
  });

  it('mudou de ideia: vale só a última categoria escolhida', async () => {
    const [m1, m2] = await all('Mercado Bom');
    await setCat(m2!.id, catA);
    await setCat(m1!.id, catA);
    expect((await suggestions()).map((x) => [x.merchantName, x.categoryId])).toEqual([['Mercado Bom', catA]]);
    await setCat(m2!.id, catB);
    expect(await suggestions()).toEqual([]);
  });

  it('dispensar lembra a escolha e fica na auditoria', async () => {
    const [u1, u2] = await all('Uber Trip');
    await setCat(u1!.id, catB);
    await setCat(u2!.id, catB);
    const [s] = await suggestions();
    expect(s!.merchantName).toBe('Uber Trip');
    expect((await call('POST', `/api/rule-suggestions/${s!.key}/dismiss`)).status).toBe(200);
    expect((await call('POST', `/api/rule-suggestions/${s!.key}/dismiss`)).status).toBe(200);
    expect(await suggestions()).toEqual([]);
    expect((await call('POST', '/api/rule-suggestions/lixo/dismiss')).status).toBe(400);

    const exp = (
      await app.inject({ method: 'GET', url: '/api/export/json', headers: { cookie } })
    ).json() as {
      tables: Record<string, Record<string, unknown>[]>;
    };
    const audit = exp.tables.audit_log!.filter((r) => r.entity === 'suggestion_dismissals');
    expect(audit.map((r) => [r.entity_id, r.action, r.actor])).toEqual([[s!.key, 'insert', 'user']]);
  });
});
