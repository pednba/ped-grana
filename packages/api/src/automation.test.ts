import { openDb, schema, withActor, type Db } from '@ped/db';
import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type AutomationPlan,
  type AutomationRun,
  type Device,
  type DeviceCreated,
  type DeviceImportResult,
  type ImportSummary,
} from '@ped/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { autoCommitBlocker, automationPlan, deviceImport } from './automation';
import { buildServer } from './server';

// ---------------------------------------------------------------------------------------------------------
// Plano (função pura sobre o banco)
// ---------------------------------------------------------------------------------------------------------

describe('plano do robô', () => {
  let db: Db;
  // Cartão Itaú com vencimento dia 5 e fechamento 7 dias antes: a fatura 2026-03 fecha em 26/02 e a 2026-04
  // em 29/03. Em 10/03 a aberta é a 2026-04 e a última fechada é a 2026-03.
  const NOW = new Date('2026-03-10T15:00:00Z');

  beforeEach(() => {
    db = openDb({ path: ':memory:' });
    withActor(db, 'user', (tx) => {
      tx.insert(schema.institutions).values({ id: 'I1', name: 'Itaú', code: '341', kind: 'bank' }).run();
      tx.insert(schema.institutions).values({ id: 'I2', name: 'Nubank', kind: 'bank' }).run();
      const card = { institutionId: 'I1', dueDay: 5, closingDaysBeforeDue: 7 };
      tx.insert(schema.cards)
        .values({ id: 'C1', name: 'Black', last4Main: '1234', ...card })
        .run();
      tx.insert(schema.cards)
        .values({ id: 'C2', name: 'Cancelado', last4Main: '9999', status: 'cancelled', ...card })
        .run();
      tx.insert(schema.cards)
        .values({ id: 'C3', name: 'Roxinho', last4Main: '5555', ...card, institutionId: 'I2' })
        .run();
      tx.insert(schema.accounts)
        .values({ id: 'A1', institutionId: 'I1', name: 'Previdência', kind: 'investment' })
        .run();
      tx.insert(schema.accounts)
        .values({ id: 'A2', institutionId: 'I1', name: 'Corrente', kind: 'checking' })
        .run();
      tx.insert(schema.accounts)
        .values({ id: 'A3', institutionId: 'I2', name: 'Caixinha', kind: 'investment' })
        .run();
    });
  });

  const statement = (id: string, month: string, status: 'open' | 'paid', importedAt?: string) =>
    withActor(db, 'user', (tx) => {
      tx.insert(schema.statements).values({ id, cardId: 'C1', referenceMonth: month, status }).run();
      if (importedAt)
        tx.insert(schema.importBatches)
          .values({
            id: `B-${id}`,
            source: 'xlsx',
            statementId: id,
            status: 'committed',
            createdAt: importedAt,
          })
          .run();
    });

  it('sem nada importado: a fechada e a aberta de cada cartão ativo do Itaú, e os investimentos sem saldo', () => {
    // Plásticos: o físico repete o final principal; o virtual ativo vai junto; o inativo não.
    withActor(db, 'user', (tx) => {
      tx.insert(schema.cardPlastics)
        .values({ id: 'K1', cardId: 'C1', last4: '1234', kind: 'physical' })
        .run();
      tx.insert(schema.cardPlastics)
        .values({ id: 'K2', cardId: 'C1', last4: '7777', kind: 'virtual_recurring' })
        .run();
      tx.insert(schema.cardPlastics)
        .values({ id: 'K3', cardId: 'C1', last4: '8888', kind: 'virtual_temporary', active: false })
        .run();
    });
    const plan = automationPlan(db, NOW);
    expect(plan.institution).toBe('itau');
    const c1 = { cardId: 'C1', cardName: 'Black', last4: '1234', otherLast4: ['7777'] };
    expect(plan.statements).toEqual([
      { ...c1, referenceMonth: '2026-03', reason: 'closed_missing' },
      { ...c1, referenceMonth: '2026-04', reason: 'open_stale' },
    ]);
    expect(plan.accounts).toEqual([{ accountId: 'A2', accountName: 'Corrente' }]);
    expect(plan.investments).toEqual([{ accountId: 'A1', accountName: 'Previdência' }]);
  });

  it('conta corrente com saldo gravado há menos de 6 horas sai do plano; mais antigo volta', () => {
    const balance = (createdAt: string) =>
      withActor(db, 'user', (tx) =>
        tx
          .insert(schema.accountBalances)
          .values({
            id: `AB-${createdAt}`,
            accountId: 'A2',
            asOfDate: '2026-03-01',
            balanceCents: 1,
            createdAt,
          })
          .run(),
      );
    balance('2026-03-05T10:00:00.000Z');
    expect(automationPlan(db, NOW).accounts).toHaveLength(1);
    balance('2026-03-09T10:00:00.000Z');
    expect(automationPlan(db, NOW).accounts).toHaveLength(1);
    balance('2026-03-10T10:00:00.000Z');
    expect(automationPlan(db, NOW).accounts).toEqual([]);
  });

  it('fechada já importada e aberta importada há menos de 3 dias: nada de cartão', () => {
    statement('S3', '2026-03', 'paid', '2026-02-27T10:00:00.000Z');
    statement('S4', '2026-04', 'open', '2026-03-08T16:00:00.000Z');
    expect(automationPlan(db, NOW).statements).toEqual([]);
  });

  it('aberta importada há mais de 3 dias volta ao plano; fechada só com a versão aberta também', () => {
    statement('S3', '2026-03', 'open', '2026-02-20T10:00:00.000Z');
    statement('S4', '2026-04', 'open', '2026-03-06T10:00:00.000Z');
    expect(automationPlan(db, NOW).statements.map((s) => [s.referenceMonth, s.reason])).toEqual([
      ['2026-03', 'closed_missing'],
      ['2026-04', 'open_stale'],
    ]);
  });

  it('no dia do fechamento a fechada ainda espera um dia', () => {
    statement('S4', '2026-04', 'open', '2026-03-27T10:00:00.000Z');
    // 29/03: a 2026-04 acabou de fechar e a aberta passa a ser a 2026-05.
    const plan = automationPlan(db, new Date('2026-03-29T15:00:00Z'));
    expect(plan.statements.map((s) => [s.referenceMonth, s.reason])).toEqual([['2026-05', 'open_stale']]);
    const next = automationPlan(db, new Date('2026-03-30T15:00:00Z'));
    expect(next.statements.map((s) => s.reason)).toEqual(['closed_missing', 'open_stale']);
  });

  it('investimento sem aplicações ligadas: uma leitura por dia; ligado: até ter o saldo de hoje', () => {
    const position = (asOfDate: string) =>
      withActor(db, 'user', (tx) =>
        tx
          .insert(schema.bankPositions)
          .values({ id: `BP-${asOfDate}`, institution: 'itau', asOfDate, totalCents: 1, payloadJson: '[]' })
          .run(),
      );
    position('2026-03-09');
    expect(automationPlan(db, NOW).investments).toEqual([{ accountId: 'A1', accountName: 'Previdência' }]);
    position('2026-03-10');
    expect(automationPlan(db, NOW).investments).toEqual([]);
    withActor(db, 'user', (tx) => {
      tx.update(schema.accounts)
        .set({ bankProductsJson: JSON.stringify(['Prev Exemplo']) })
        .where(eq(schema.accounts.id, 'A1'))
        .run();
      tx.insert(schema.accountBalances)
        .values({ id: 'AB0', accountId: 'A1', asOfDate: '2026-03-09', balanceCents: 1 })
        .run();
    });
    expect(automationPlan(db, NOW).investments).toHaveLength(1);
    withActor(db, 'user', (tx) =>
      tx
        .insert(schema.accountBalances)
        .values({ id: 'AB1', accountId: 'A1', asOfDate: '2026-03-10', balanceCents: 1 })
        .run(),
    );
    expect(automationPlan(db, NOW).investments).toEqual([]);
  });
});

describe('importação pelo robô (auditoria)', () => {
  it('grava com o ator device:<id> e origem automation', () => {
    const db = openDb({ path: ':memory:' });
    withActor(db, 'user', (tx) => {
      tx.insert(schema.people).values({ id: 'P1', name: 'Pedro', role: 'holder' }).run();
      tx.insert(schema.institutions).values({ id: 'I1', name: 'Itaú', code: '341', kind: 'bank' }).run();
      tx.insert(schema.cards)
        .values({
          id: 'C1',
          name: 'Black',
          institutionId: 'I1',
          last4Main: '1234',
          dueDay: 5,
          closingDaysBeforeDue: 7,
          holderPersonId: 'P1',
        })
        .run();
      tx.insert(schema.cardPlastics)
        .values({ id: 'K1', cardId: 'C1', last4: '1234', personId: 'P1', kind: 'physical' })
        .run();
    });
    const inbox = mkdtempSync(join(tmpdir(), 'ped-auto-inbox-'));
    try {
      const r = deviceImport(db, 'D1', OK, 'f.xlsx', inbox);
      expect(r).toEqual({ outcome: 'committed', batchId: expect.any(String) });
      const actors = db
        .select({ actor: schema.auditLog.actor })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.entityId, r.batchId!))
        .all();
      expect(actors.length).toBeGreaterThan(0);
      expect(actors.every((a) => a.actor === 'device:D1')).toBe(true);
      const batch = db
        .select()
        .from(schema.importBatches)
        .where(eq(schema.importBatches.id, r.batchId!))
        .get();
      expect(batch?.source).toBe('automation');
    } finally {
      rmSync(inbox, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------------------------------------

let app: FastifyInstance;
let cookie: string;
let dir: string;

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
const LINES = [line('2026-02-07', 'Padaria Real', 20), line('2026-02-14', 'Uber Trip', 30)];
const OK = fatura(50, LINES);
const MISMATCH = fatura(77, [...LINES, line('2026-02-15', 'Mercado Bom', 15)]);

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function dev(
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: object | Buffer,
  name?: string,
) {
  const res = await app.inject({
    method,
    url,
    payload,
    headers: {
      [CSRF_HEADER]: '1',
      authorization: `Bearer ${token}`,
      ...(Buffer.isBuffer(payload)
        ? { 'content-type': 'application/octet-stream', [FILE_NAME_HEADER]: encodeURIComponent(name ?? '') }
        : {}),
    },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-auto-'));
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
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('o computador como aparelho', () => {
  let phone: DeviceCreated;
  let pc: DeviceCreated;
  let pc2: DeviceCreated;

  it('pareia celular (padrão) e computador; a lista mostra o tipo', async () => {
    phone = (await call('POST', '/api/devices', { name: 'Galaxy' })).body;
    pc = (await call('POST', '/api/devices', { name: 'Notebook', kind: 'desktop' })).body;
    pc2 = (await call('POST', '/api/devices', { name: 'Desktop sala', kind: 'desktop' })).body;
    expect((await call('POST', '/api/devices', { name: 'x', kind: 'tv' })).status).toBe(400);
    const list = (await call('GET', '/api/devices')).body as Device[];
    expect(Object.fromEntries(list.map((d) => [d.name, d.kind]))).toEqual({
      Galaxy: 'android',
      Notebook: 'desktop',
      'Desktop sala': 'desktop',
    });
    expect((await dev(pc.token, 'GET', '/api/device')).body).toMatchObject({ kind: 'desktop' });
  });

  it('atualização do app do computador: manifesto e só os arquivos dele', async () => {
    const appDir = join(dir, 'desktop', 'app');
    expect((await dev(pc.token, 'GET', '/api/device/desktop/update')).status).toBe(404);
    mkdirSync(join(appDir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(appDir, 'main.js'), 'console.log(1)');
    writeFileSync(join(appDir, 'segredo.txt'), 'não publicado');
    const sha = createHash('sha256').update('console.log(1)').digest('hex');
    const manifest = {
      version: '0.3.90',
      electron: '45.0.0',
      files: [{ path: 'main.js', sha256: sha, size: 14 }],
    };
    writeFileSync(join(appDir, 'manifest.json'), JSON.stringify(manifest));
    expect((await dev(pc.token, 'GET', '/api/device/desktop/update')).body).toEqual(manifest);
    expect((await dev(phone.token, 'GET', '/api/device/desktop/update')).status).toBe(403);
    const file = await app.inject({
      method: 'GET',
      url: '/api/device/desktop/files/main.js',
      headers: { authorization: `Bearer ${pc.token}` },
    });
    expect(file.statusCode).toBe(200);
    expect(file.body).toBe('console.log(1)');
    for (const path of ['segredo.txt', '..%2Fped.db', 'manifest.json'])
      expect((await dev(pc.token, 'GET', `/api/device/desktop/files/${path}`)).status).toBe(404);
    // Manifesto com caminho perigoso não é servido.
    writeFileSync(
      join(appDir, 'manifest.json'),
      JSON.stringify({ ...manifest, files: [{ path: '../ped.db', sha256: sha, size: 1 }] }),
    );
    expect((await dev(pc.token, 'GET', '/api/device/desktop/update')).status).toBe(404);
  });

  it('cada token só abre as rotas do seu tipo', async () => {
    expect((await dev(phone.token, 'GET', '/api/device/automation/plan')).status).toBe(403);
    expect(
      (await dev(phone.token, 'POST', '/api/device/automation/runs', { trigger: 'manual' })).status,
    ).toBe(403);
    expect((await dev(phone.token, 'POST', '/api/device/imports', Buffer.from(OK), 'f.xlsx')).status).toBe(
      403,
    );
    expect((await dev(pc.token, 'POST', '/api/captures', { items: [] })).status).toBe(403);
    expect((await dev('x'.repeat(43), 'GET', '/api/device/automation/plan')).status).toBe(401);
    // A sessão do usuário não substitui o token.
    expect((await call('GET', '/api/device/automation/plan')).status).toBe(401);
  });

  it('o plano lista o cartão do Itaú', async () => {
    const plan = (await dev(pc.token, 'GET', '/api/device/automation/plan')).body as AutomationPlan;
    expect(plan.statements.length).toBeGreaterThan(0);
    expect(plan.statements.every((s) => s.last4 === '1234')).toBe(true);
  });

  it('arquivo novo que confere é importado direto, com o aparelho na auditoria', async () => {
    const r = await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(OK), 'fatura-marco.xlsx');
    expect(r.status).toBe(201);
    const res = r.body as DeviceImportResult;
    expect(res).toMatchObject({ outcome: 'committed' });
    const imports = (await call('GET', '/api/imports')).body as { id: string; source: string }[];
    expect(imports.find((b) => b.id === res.batchId)?.source).toBe('automation');
  });

  it('o mesmo arquivo de novo é duplicado', async () => {
    const r = await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(OK), 'fatura-marco.xlsx');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ outcome: 'duplicate' });
    expect((r.body as DeviceImportResult).batchId).toBeTruthy();
  });

  it('total que não confere vai para a caixa de entrada, sem importar', async () => {
    const before = ((await call('GET', '/api/imports')).body as unknown[]).length;
    const r = await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(MISMATCH), 'fatura.xlsx');
    expect(r.body).toEqual({ outcome: 'inbox', batchId: null, inboxReason: 'total_mismatch' });
    expect(((await call('GET', '/api/imports')).body as unknown[]).length).toBe(before);
    expect(readdirSync(join(dir, 'inbox'))).toEqual(['fatura.xlsx']);
    // Reenviar o mesmo arquivo não duplica na caixa de entrada; outro com o mesmo nome ganha sufixo.
    await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(MISMATCH), 'fatura.xlsx');
    await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(fatura(1, LINES)), 'fatura.xlsx');
    expect(readdirSync(join(dir, 'inbox')).sort()).toEqual(['fatura (2).xlsx', 'fatura.xlsx']);
    // Nome inaceitável vira um nome gerado.
    await dev(pc.token, 'POST', '/api/device/imports', Buffer.from(fatura(2, LINES)), '../x.pdf');
    expect(readdirSync(join(dir, 'inbox')).some((n) => /^robo-\w+\.xlsx$/.test(n))).toBe(true);
  });

  it('arquivo que não é fatura nem extrato é recusado', async () => {
    const r = await dev(pc.token, 'POST', '/api/device/imports', Buffer.from('oi'), 'x.ofx');
    expect(r.status).toBe(422);
  });

  it('posição dos investimentos: guarda a leitura e dá saldo às contas ligadas, sem aplicação repetida', async () => {
    const acc = (name: string) =>
      call('POST', '/api/accounts', { institutionName: 'Itaú', name, kind: 'investment' });
    const prev = (await acc('Previdência')).body.id as string;
    const tesouro = (await acc('Tesouro')).body.id as string;
    const products = (id: string, bankProducts: string[]) =>
      call('PATCH', `/api/accounts/${id}`, { bankProducts, version: 1 });
    expect((await products(prev, ['Prev Exemplo Pgbl', 'Prev Exemplo Vgbl'])).status).toBe(200);
    // A mesma aplicação em duas contas contaria duas vezes.
    expect((await products(tesouro, ['Prev Exemplo Vgbl'])).status).toBe(409);

    const upload = {
      institution: 'itau',
      totalCents: 300000,
      positions: [
        { group: 'Previdência', product: 'Prev Exemplo Pgbl', cents: 100000 },
        { group: 'Previdência', product: 'Prev Exemplo Vgbl', cents: 50000 },
        { group: 'Tesouro Direto', product: 'Tesouro Exemplo 2030', cents: 150000 },
      ],
    };
    expect((await call('POST', '/api/device/automation/investments', upload)).status).toBe(401);
    expect(
      (await dev(pc.token, 'POST', '/api/device/automation/investments', { ...upload, totalCents: 1 }))
        .status,
    ).toBe(422);
    const res = await dev(pc.token, 'POST', '/api/device/automation/investments', upload);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ accountsUpdated: 1, unlinked: 1 });

    const accounts = (await call('GET', '/api/accounts')).body as { id: string; bankProducts: string[] }[];
    expect(accounts.find((a) => a.id === prev)!.bankProducts).toEqual([
      'Prev Exemplo Pgbl',
      'Prev Exemplo Vgbl',
    ]);
    const latest = (await call('GET', '/api/automation/investments/latest')).body;
    expect(latest).toMatchObject({ institution: 'itau', totalCents: 300000 });
    expect(latest.positions.map((p: { product: string; accountId: string | null }) => p.accountId)).toEqual([
      prev,
      prev,
      null,
    ]);
    // A conta ligada já tem o saldo de hoje: sai do plano; a sem aplicações também (já houve leitura hoje).
    const plan = (await dev(pc.token, 'GET', '/api/device/automation/plan')).body as AutomationPlan;
    expect(plan.investments).toEqual([]);
    // A leitura não é um arquivo importado: o histórico de importações abre e não a lista.
    const imports = await call('GET', '/api/imports');
    expect(imports.status).toBe(200);
    expect((imports.body as { parser: string }[]).some((b) => b.parser === 'itau-posicao-consolidada')).toBe(
      false,
    );
  });

  it('execuções: inicia, atualiza só pelo dono e aparece no histórico', async () => {
    const { id } = (await dev(pc.token, 'POST', '/api/device/automation/runs', { trigger: 'manual' })).body;
    expect(id).toBeTruthy();
    const upd = { status: 'running', step: 'login' };
    expect((await dev(pc2.token, 'PATCH', `/api/device/automation/runs/${id}`, upd)).status).toBe(404);
    expect((await dev(pc.token, 'PATCH', `/api/device/automation/runs/${id}`, upd)).status).toBe(200);
    expect(
      (await dev(pc.token, 'PATCH', `/api/device/automation/runs/${id}`, { status: 'ok', step: 'Login!' }))
        .status,
    ).toBe(400);
    expect(
      (
        await dev(pc.token, 'PATCH', `/api/device/automation/runs/${id}`, {
          status: 'needs_human',
          reason: 'login_timeout',
          filesDownloaded: 2,
          filesImported: 1,
        })
      ).status,
    ).toBe(200);

    // Uma execução nova encerra a que ficou rodando.
    const { id: id2 } = (await dev(pc.token, 'POST', '/api/device/automation/runs', { trigger: 'schedule' }))
      .body;
    const { id: id3 } = (await dev(pc.token, 'POST', '/api/device/automation/runs', { trigger: 'manual' }))
      .body;

    expect((await app.inject({ method: 'GET', url: '/api/automation/runs' })).statusCode).toBe(401);
    const runs = (await call('GET', '/api/automation/runs')).body as AutomationRun[];
    expect(runs).toHaveLength(3);
    // As duas últimas podem cair no mesmo milissegundo: a ordem entre elas não importa aqui.
    expect(new Set(runs.slice(0, 2).map((r) => r.id))).toEqual(new Set([id2, id3]));
    const byId = (x: string) => runs.find((r) => r.id === x)!;
    expect(runs[2]!.id).toBe(id);
    expect(runs[2]).toMatchObject({
      deviceName: 'Notebook',
      trigger: 'manual',
      status: 'needs_human',
      step: 'login',
      reason: 'login_timeout',
      filesDownloaded: 2,
      filesImported: 1,
    });
    expect(runs[2]!.finishedAt).toBeTruthy();
    expect(byId(id2)).toMatchObject({ status: 'aborted', trigger: 'schedule' });
    expect(byId(id3)).toMatchObject({ status: 'running', finishedAt: null });
  });
});

describe('confirmação automática do extrato', () => {
  const ofx = (balance: ImportSummary['balance']) =>
    ({
      format: 'ofx',
      account: { id: 'A1', needsChoice: false },
      balance,
      reviews: [],
    }) as unknown as ImportSummary;
  const bal = (status: 'ok' | 'mismatch' | 'unchecked', ledgerCents: number | null = 100) => ({
    status,
    previousCents: null,
    previousDate: null,
    expectedCents: null,
    ledgerCents,
    ledgerDate: '2026-03-01',
  });

  it('saldo conferido ou 1º saldo da conta (vira a referência) confirmam sozinhos', () => {
    expect(autoCommitBlocker(ofx(bal('ok')))).toBeNull();
    expect(autoCommitBlocker(ofx(bal('unchecked')))).toBeNull();
  });

  it('linhas que abrem revisão não seguram o arquivo: a dúvida vai para a Revisão', () => {
    const withReviews = {
      ...ofx(bal('ok')),
      reviews: [{ reason: 'incoming_pix', count: 2 }],
    } as ImportSummary;
    expect(autoCommitBlocker(withReviews)).toBeNull();
    const card = {
      format: 'xlsx',
      totals: { integrity: 'ok' },
      reviews: [{ reason: 'possible_duplicate', count: 1 }],
    } as unknown as ImportSummary;
    expect(autoCommitBlocker(card)).toBeNull();
    expect(
      autoCommitBlocker({ ...card, totals: { integrity: 'mismatch' } } as unknown as ImportSummary),
    ).toBe('total_mismatch');
  });

  it('saldo que não confere, ou extrato sem saldo do banco, vão para a caixa de entrada', () => {
    expect(autoCommitBlocker(ofx(bal('mismatch')))).toBe('total_mismatch');
    expect(autoCommitBlocker(ofx(bal('unchecked', null)))).toBe('total_mismatch');
    expect(autoCommitBlocker(ofx(null))).toBe('total_mismatch');
  });
});
