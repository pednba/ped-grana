import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CategoryTree,
  type TxDetail,
  type CategoryChangeResult,
  type CategoryUndoResult,
  type ReviewList,
  type RuleInfo,
  type SameNameInfo,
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
let holderId: string;
let cats: CategoryTree[];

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
  dir = mkdtempSync(join(tmpdir(), 'ped-cat-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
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
  expect((await upload(FATURA)).status).toBe(201);
  cats = (await call('GET', '/api/categories')).body as CategoryTree[];
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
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
const list = async (qs = '') => (await call('GET', `/api/transactions${qs}`)).body as TxPage;
const detail = async (id: string) => (await call('GET', `/api/transactions/${id}`)).body as TxDetail;

const all = async (d: string) => (await list('?limit=200')).items.filter((i) => i.description.startsWith(d));
const setCat = async (id: string, categoryId: string | null, scope: string) => {
  const version = (await detail(id)).version;
  return call('POST', `/api/transactions/${id}/category`, { version, categoryId, scope });
};

describe('categorização (1.5b)', () => {
  let catA: string;
  let catB: string;
  beforeAll(() => {
    catA = cats[0]!.id;
    catB = cats[1]!.id;
  });

  it('conta os do mesmo nome; "todas já importadas" altera e pode ser desfeito', async () => {
    const [p1, p2] = await all('Padaria Real');
    const info = (await call('GET', `/api/transactions/${p1!.id}/same-name`)).body as SameNameInfo;
    expect(info).toEqual({
      name: 'Padaria Real',
      matchBy: 'merchant',
      others: 1,
      manual: 0,
      byField: { person: { others: 1, manual: 0 }, treatment: { others: 1, manual: 0 } },
    });

    const res = await setCat(p1!.id, catA, 'all');
    expect(res.status).toBe(200);
    const r = res.body as CategoryChangeResult;
    expect(r.changed).toBe(2);
    expect(r.ruleId).toBeNull();
    for (const p of await all('Padaria Real')) {
      expect([p.categoryId, p.categorySource]).toEqual([catA, 'user']);
    }
    const hist = (await detail(p2!.id)).history[0]!;
    expect(hist.actor.startsWith('user:cat:')).toBe(true);

    const undo = (await call('POST', `/api/category-changes/${r.opId}/undo`)).body as CategoryUndoResult;
    expect(undo).toEqual({ restored: 2, skipped: 0 });
    for (const p of await all('Padaria Real')) expect(p.categoryId).toBeNull();
    expect((await call('POST', `/api/category-changes/${r.opId}/undo`)).status).toBe(409);
    expect((await call('POST', '/api/category-changes/xyz/undo')).status).toBe(404);
  });

  it('não toca categoria escolhida à mão; "só esta" ensina os vazios do mesmo nome pelo histórico', async () => {
    const [p1, p2] = await all('Padaria Real');
    expect((await setCat(p2!.id, catB, 'one')).body).toEqual({ changed: 2, opId: null, ruleId: null });
    expect((await detail(p1!.id)).categorySource).toBe('history');
    const info = (await call('GET', `/api/transactions/${p1!.id}/same-name`)).body as SameNameInfo;
    expect([info.others, info.manual]).toEqual([0, 1]);
    expect(((await setCat(p1!.id, catA, 'all')).body as CategoryChangeResult).changed).toBe(1);
    const after = await all('Padaria Real');
    expect(after.map((p) => p.categoryId).sort()).toEqual([catA, catB].sort());
  });

  it('"todas e as próximas" cria regra retroativa; desfazer exclui a regra e restaura', async () => {
    const [m1] = await all('Mercado Bom');
    expect((await setCat(m1!.id, null, 'all_future')).status).toBe(400);
    const r = (await setCat(m1!.id, catB, 'all_future')).body as CategoryChangeResult;
    expect(r.ruleId).toBeTruthy();
    const rule = (await call('GET', '/api/rules')).body.find((x: RuleInfo) => x.id === r.ruleId) as RuleInfo;
    expect(rule.priority).toBe(50);
    expect(rule.name).toBe('Categoria de "Mercado Bom"');

    // Próxima fatura: a regra pega o Mercado novo; o histórico pega a Padaria (a última que você escolheu).
    expect((await upload(FATURA_ABRIL, 'abril.xlsx')).status).toBe(201);
    const mercados = await all('Mercado Bom');
    expect(mercados).toHaveLength(2);
    const novo = mercados.find((m) => m.id !== m1!.id)!;
    expect([novo.categoryId, novo.categorySource]).toEqual([catB, 'rule']);
    const padarias = await all('Padaria Real');
    const pNova = padarias.find((p) => p.date >= '2026-03-01')!;
    expect([pNova.categoryId, pNova.categorySource]).toEqual([catA, 'history']);
    expect((await detail(pNova.id)).history[0]!.actor).toBe('history');
    // Uber nunca foi categorizado: o histórico não inventa.
    for (const u of await all('Uber Trip')) expect(u.categoryId).toBeNull();

    const undo = (await call('POST', `/api/category-changes/${r.opId}/undo`)).body as CategoryUndoResult;
    expect(undo.restored).toBe(2);
    for (const m of await all('Mercado Bom')) expect(m.categoryId).toBeNull();
    const gone = (await call('GET', '/api/rules')).body.find((x: RuleInfo) => x.id === r.ruleId);
    expect(gone).toBeUndefined();
  });

  it('atalhos "todas e as próximas" do mesmo nome somam numa regra só; desfazer tira só a última ação', async () => {
    const people = (await call('GET', '/api/people')).body as { id: string; name: string }[];
    const ana = people.find((x) => x.name === 'Ana Souza')!.id;
    const [m1] = await all('Mercado Bom');
    const rulesNow = async () =>
      ((await call('GET', '/api/rules')).body as RuleInfo[]).filter((x) => !x.isSystem);
    const count0 = (await rulesNow()).length;
    const c = (await setCat(m1!.id, catB, 'all_future')).body as CategoryChangeResult;
    const p = (
      await call('POST', `/api/transactions/${m1!.id}/same-name`, {
        version: (await detail(m1!.id)).version,
        field: 'person',
        value: ana,
        scope: 'all_future',
      })
    ).body as CategoryChangeResult;
    expect(p.ruleId).toBe(c.ruleId);
    expect((await rulesNow()).length).toBe(count0 + 1);
    const rule = (await rulesNow()).find((x) => x.id === c.ruleId)!;
    expect(rule.name).toBe('Regra de "Mercado Bom"');
    expect(rule.actions.map((a) => a.type).sort()).toEqual(['set_category', 'set_person']);
    expect((await detail(m1!.id)).personId).toBe(ana);

    // Desfazer a pessoa: a regra volta a ter só a categoria, e a categoria continua aplicada.
    await call('POST', `/api/category-changes/${p.opId}/undo`);
    const back = (await rulesNow()).find((x) => x.id === c.ruleId)!;
    expect(back.actions.map((a) => a.type)).toEqual(['set_category']);
    expect(back.name).toBe('Categoria de "Mercado Bom"');
    const m = await detail(m1!.id);
    expect([m.categoryId, m.personId]).toEqual([catB, holderId]);
  });

  it('valida versão e categoria', async () => {
    const [u] = await all('Uber Trip');
    expect(
      (await call('POST', `/api/transactions/${u!.id}/category`, { version: 99, categoryId: catA })).status,
    ).toBe(409);
    expect((await setCat(u!.id, 'nope', 'one')).status).toBe(400);
    expect((await call('GET', '/api/transactions/nope/same-name')).status).toBe(404);
  });

  it('pessoa e tratamento: "todas" e "todas e as próximas", com desfazer', async () => {
    const people = (await call('GET', '/api/people')).body as { id: string; name: string }[];
    const ana = people.find((x) => x.name === 'Ana Souza')!.id;
    const [u1, u2] = await all('Uber Trip');
    const setField = async (id: string, field: string, value: string | null, scope: string) =>
      call('POST', `/api/transactions/${id}/same-name`, {
        version: (await detail(id)).version,
        field,
        value,
        scope,
      });

    const r = (await setField(u1!.id, 'person', ana, 'all')).body as CategoryChangeResult;
    expect(r.changed).toBe(2);
    for (const u of await all('Uber Trip')) expect(u.personId).toBe(ana);
    // Escolhida à mão: conta como "manual" para a próxima troca.
    const info = (await call('GET', `/api/transactions/${u2!.id}/same-name`)).body as SameNameInfo;
    expect(info.byField.person).toEqual({ others: 0, manual: 1 });
    const undo = (await call('POST', `/api/category-changes/${r.opId}/undo`)).body as CategoryUndoResult;
    expect(undo).toEqual({ restored: 2, skipped: 0 });
    for (const u of await all('Uber Trip')) expect(u.personId).toBe(holderId);

    expect((await setField(u1!.id, 'treatment', null, 'all')).status).toBe(400);
    expect((await setField(u1!.id, 'treatment', 'nope', 'all')).status).toBe(400);
    const t = (await setField(u1!.id, 'treatment', 'third_party', 'all_future')).body as CategoryChangeResult;
    const rule = (await call('GET', '/api/rules')).body.find((x: RuleInfo) => x.id === t.ruleId) as RuleInfo;
    expect(rule.name).toBe('Tratamento de "Uber Trip"');
    for (const u of await all('Uber Trip')) expect(u.treatment).toBe('third_party');
    expect(
      ((await call('POST', `/api/category-changes/${t.opId}/undo`)).body as CategoryUndoResult).restored,
    ).toBe(2);
    for (const u of await all('Uber Trip')) expect(u.treatment).toBe('personal');
    const after = await detail(u1!.id);
    expect(after.treatmentLocked).toBe(false);
  });
});

describe('histórico do mesmo nome sem estabelecimento', () => {
  it('lançamento novo sem estabelecimento herda a categoria pela descrição', async () => {
    const catId = cats[2]!.id;
    const make = async (description: string, date: string) =>
      (
        await call('POST', '/api/transactions', {
          direction: 'debit',
          amountCents: 1200,
          date,
          description,
        })
      ).body.id as string;
    const a = await make('Feira do Bairro', '2026-03-01');
    const b = await make('FEIRA DO BAIRRO', '2026-03-02');
    expect((await detail(b)).categoryId).toBeNull();
    // Escolher só para um ensina o outro, ainda vazio, e os que chegarem depois.
    expect(((await setCat(a, catId, 'one')).body as CategoryChangeResult).changed).toBe(2);
    expect([(await detail(b)).categoryId, (await detail(b)).categorySource]).toEqual([catId, 'history']);
    const c = await make('Feira do Bairro 15/03', '2026-03-15');
    expect([(await detail(c)).categoryId, (await detail(c)).categorySource]).toEqual([catId, 'history']);
    expect((await detail(await make('Outra coisa', '2026-03-16'))).categoryId).toBeNull();
  });

  it('"todas do mesmo nome" junta o Pix de dias diferentes (data no fim da descrição)', async () => {
    const make = async (description: string, date: string) =>
      (await call('POST', '/api/transactions', { direction: 'debit', amountCents: 900, date, description }))
        .body.id as string;
    const a = await make('PIX QRS VANZI DIS24 11', '2026-11-24');
    await make('PIX QRS VANZI DIS03 12', '2026-12-03');
    await make('PIX QRS VANZI DIS 05/12', '2026-12-05');
    const info = (await call('GET', `/api/transactions/${a}/same-name`)).body as SameNameInfo;
    expect(info).toMatchObject({ name: 'PIX QRS VANZI DIS', others: 2 });
  });
});

describe('fila de revisão (1.5b)', () => {
  it('lista, resolve e descarta; o lançamento volta a revisado quando não sobra item aberto', async () => {
    const created = await call('POST', '/api/rules', {
      name: 'Revisar Uber',
      conditions: { field: 'merchant', op: 'contains', value: 'uber' },
      actions: [{ type: 'require_review' }],
    });
    expect(created.status).toBe(201);
    const open = (await call('GET', '/api/reviews?reason=rule_review')).body as ReviewList;
    expect(open.items).toHaveLength(2);
    expect(open.open).toBeGreaterThanOrEqual(2);
    const [a, b] = open.items;
    expect(a!.transaction?.description).toMatch(/^Uber Trip/);
    expect((await detail(a!.transaction!.id)).reviewStatus).toBe('pending');

    expect((await call('POST', `/api/reviews/${a!.id}/resolve`, { version: 99 })).status).toBe(409);
    expect(
      (await call('POST', `/api/reviews/${a!.id}/resolve`, { version: a!.version, note: 'ok' })).status,
    ).toBe(200);
    expect((await call('POST', `/api/reviews/${a!.id}/resolve`, { version: a!.version + 1 })).status).toBe(
      409,
    );
    expect((await detail(a!.transaction!.id)).reviewStatus).toBe('reviewed');
    expect((await call('POST', `/api/reviews/${b!.id}/dismiss`, { version: b!.version })).status).toBe(200);
    expect((await call('POST', '/api/reviews/nope/dismiss', { version: 1 })).status).toBe(404);

    const after = (await call('GET', '/api/reviews?reason=rule_review&status=all')).body as ReviewList;
    expect(after.items.map((i) => i.status).sort()).toEqual(['dismissed', 'resolved']);
    expect(after.open).toBe(open.open - 2);
  });
});

describe('revisão em massa', () => {
  it('resolve e descarta os selecionados; sugestão da IA não se recusa por aqui', async () => {
    await call('POST', '/api/rules', {
      name: 'Revisar Mercado',
      conditions: { field: 'merchant', op: 'contains', value: 'mercado' },
      actions: [{ type: 'require_review' }],
    });
    const open = async () =>
      ((await call('GET', '/api/reviews?reason=rule_review')).body as ReviewList).items.filter((i) =>
        i.transaction?.description.startsWith('Mercado'),
      );
    const [a, b] = await open();
    expect(b).toBeTruthy();
    const bulk = (action: string, ids: string[]) => call('POST', '/api/reviews/bulk', { action, ids });
    expect((await bulk('ai_reject', [a!.id])).body).toEqual({ done: 0, skipped: 1, changed: 0 });
    expect((await bulk('resolve', [a!.id, a!.id, 'nope'])).body).toEqual({ done: 1, skipped: 1, changed: 0 });
    expect((await bulk('dismiss', [a!.id, b!.id])).body).toEqual({ done: 1, skipped: 1, changed: 0 });
    expect(await open()).toHaveLength(0);
    expect((await detail(a!.transaction!.id)).reviewStatus).toBe('reviewed');
  });
});

describe('revisão marcada na tela do lançamento', () => {
  it('"revisado" resolve o aviso; voltar à revisão reabre o mesmo aviso', async () => {
    await call('POST', '/api/rules', {
      name: 'Revisar Padaria',
      conditions: { field: 'merchant', op: 'contains', value: 'padaria' },
      actions: [{ type: 'require_review' }],
    });
    const item = ((await call('GET', '/api/reviews?reason=rule_review')).body as ReviewList).items[0]!;
    const txId = item.transaction!.id;
    const patch = async (reviewed: boolean) =>
      call('PATCH', `/api/transactions/${txId}`, { version: (await detail(txId)).version, reviewed });
    const status = async () =>
      ((await call('GET', '/api/reviews?reason=rule_review&status=all')).body as ReviewList).items.find(
        (i) => i.id === item.id,
      )!.status;

    expect((await patch(true)).status).toBe(200);
    expect([(await detail(txId)).reviewStatus, await status()]).toEqual(['reviewed', 'resolved']);
    expect((await patch(false)).status).toBe(200);
    expect([(await detail(txId)).reviewStatus, await status()]).toEqual(['pending', 'open']);
  });
});

describe('"todas do mesmo nome" só na mesma direção', () => {
  it('tratamento da compra não passa para o estorno de mesmo nome (nem na regra)', async () => {
    const f = fatura(
      10,
      [line('2026-04-08', 'Loja Dupla', 60), line('2026-04-09', 'Loja Dupla', -50)],
      'Maio/2026',
      '2026-05-05',
    );
    expect((await upload(f, 'maio.xlsx')).status).toBe(201);
    const items = await all('Loja Dupla');
    const debit = items.find((i) => i.direction === 'debit')!;
    const credit = items.find((i) => i.direction === 'credit')!;
    const before = credit.treatment;
    const info = (await call('GET', `/api/transactions/${debit.id}/same-name`)).body as SameNameInfo;
    expect(info.byField.treatment.others).toBe(0);
    const r = (
      await call('POST', `/api/transactions/${debit.id}/same-name`, {
        version: (await detail(debit.id)).version,
        field: 'treatment',
        value: 'third_party',
        scope: 'all_future',
      })
    ).body as CategoryChangeResult;
    expect((await detail(debit.id)).treatment).toBe('third_party');
    expect((await detail(credit.id)).treatment).toBe(before);
    const rule = (await call('GET', '/api/rules')).body.find((x: RuleInfo) => x.id === r.ruleId) as RuleInfo;
    expect(JSON.stringify(rule.conditions)).toContain('"direction"');
  });
});
