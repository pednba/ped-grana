import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CategoryTree,
  type TxDetail,
  type TxItem,
  type RuleApplicationInfo,
  type RuleInfo,
  type RulePreview,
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
let tagId: string;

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
const BASE = [
  line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-02-05', 'Drogaria Sao Paulo', 12.38, true),
  line('2026-02-07', 'Padaria Real', 20),
  line('2026-02-03', 'Pagamento Efetuado', -900),
];
const FATURA = fatura(72.28, BASE);
/** Mesma fatura reexportada com uma compra a mais. */
const FATURA_V2 = fatura(82.28, [...BASE, line('2026-02-10', 'Banca Jornal', 10)]);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-rules-'));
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
  tagId = (await call('POST', '/api/tags', { name: 'viagem' })).body.id;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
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
      [FILE_NAME_HEADER]: 'fatura.xlsx',
    },
  });
  return { status: res.statusCode, body: res.json() };
}
// Inclui terceiros e reembolsáveis: as regras deste teste marcam lançamentos assim.
const list = async (qs = '') =>
  (await call('GET', `/api/transactions${qs ? `${qs}&` : '?'}others=1`)).body as TxPage;
const byDesc = async (d: string, qs = '') =>
  (await list(qs)).items.find((i) => i.description.startsWith(d)) as TxItem;
const detail = async (id: string) => (await call('GET', `/api/transactions/${id}`)).body as TxDetail;

const rulesList = async () => (await call('GET', '/api/rules')).body as RuleInfo[];
const ruleById = async (id: string) => (await rulesList()).find((r) => r.id === id)!;
const padaria = { field: 'merchant', op: 'contains', value: 'padaria' } as const;

describe('regras', () => {
  it('lista as regras de sistema', async () => {
    const sys = (await rulesList()).filter((r) => r.isSystem);
    expect(sys.map((r) => r.id)).toEqual(['system:card_payment', 'system:dependent']);
    expect(sys.map((r) => r.applied)).toEqual([1, 1]);
  });

  it('dry-run conta e soma; criar aplica com o ator da regra; desativar desfaz e reativar reaplica', async () => {
    const rule = {
      name: 'Padaria é reembolsável',
      conditions: padaria,
      actions: [
        { type: 'set_treatment', treatment: 'reimbursable' },
        { type: 'add_tag', tagId },
      ],
      justification: 'café da equipe',
    };
    const prev = (await call('POST', '/api/rules/preview', { rule })).body as RulePreview;
    expect(prev).toMatchObject({ changed: 1, totalCents: 2000 });
    expect(prev.sample[0]!.changes).toEqual(['Tratamento: Pessoal → Reembolsável', 'Tag + viagem']);
    // Nada foi gravado no dry-run.
    expect((await byDesc('Padaria')).treatment).toBe('personal');

    const created = await call('POST', '/api/rules', rule);
    expect(created.status).toBe(201);
    expect(created.body.changed).toBe(1);
    const id = created.body.id as string;
    const tx = await byDesc('Padaria');
    expect(tx).toMatchObject({ treatment: 'reimbursable', treatmentSource: 'rule' });
    expect(tx.tags.map((g) => g.name)).toEqual(['viagem']);
    const hist = (await detail(tx.id)).history;
    expect(hist.some((h) => h.actor === `rule:${id}`)).toBe(true);
    expect((await ruleById(id)).applied).toBe(1);

    let r = await ruleById(id);
    expect(
      (await call('PATCH', `/api/rules/${id}`, { enabled: false, version: r.version })).body.changed,
    ).toBe(1);
    const off = await byDesc('Padaria');
    expect(off).toMatchObject({ treatment: 'personal', treatmentSource: 'default', tags: [] });
    const log = (await call('GET', `/api/rules/${id}/applications`)).body as RuleApplicationInfo[];
    expect(log).toHaveLength(2);
    expect(log.every((a) => a.revertedBy === 'rule_change')).toBe(true);

    r = await ruleById(id);
    await call('PATCH', `/api/rules/${id}`, { enabled: true, version: r.version });
    expect((await byDesc('Padaria')).treatment).toBe('reimbursable');
    await call('DELETE', `/api/rules/${id}`, { version: (await ruleById(id)).version });
    expect((await byDesc('Padaria')).treatment).toBe('personal');
    expect(await ruleById(id)).toBeUndefined();
  });

  it('edição manual e pagamento de fatura vencem; prioridade decide entre regras', async () => {
    const netflix = await byDesc('Netflix');
    await call('PATCH', `/api/transactions/${netflix.id}`, {
      treatment: 'reimbursable',
      version: netflix.version,
    });
    const all = { field: 'amount', op: 'gt', value: 0 } as const;
    const a = (
      await call('POST', '/api/rules', {
        name: 'tudo terceiro',
        priority: 50,
        conditions: all,
        actions: [{ type: 'set_treatment', treatment: 'third_party' }],
      })
    ).body.id as string;
    const b = (
      await call('POST', '/api/rules', {
        name: 'padaria excluída',
        priority: 10,
        conditions: padaria,
        actions: [{ type: 'set_treatment', treatment: 'excluded' }],
      })
    ).body.id as string;
    expect((await byDesc('Netflix')).treatment).toBe('reimbursable');
    expect((await byDesc('Pagamento')).treatment).toBe('transfer');
    expect((await byDesc('Padaria')).treatment).toBe('excluded');
    expect((await byDesc('Drogaria')).treatment).toBe('third_party');

    // Sem a de maior prioridade, a outra assume.
    await call('DELETE', `/api/rules/${b}`, { version: (await ruleById(b)).version });
    expect((await byDesc('Padaria')).treatment).toBe('third_party');
    await call('DELETE', `/api/rules/${a}`, { version: (await ruleById(a)).version });
    expect((await byDesc('Padaria')).treatment).toBe('personal');
    expect((await byDesc('Drogaria')).treatment).toBe('dependent');
  });

  it('aplicação desfeita pelo usuário não volta; revisão exigida entra e sai da fila', async () => {
    const id = (
      await call('POST', '/api/rules', {
        name: 'conferir padaria',
        conditions: padaria,
        actions: [{ type: 'require_review' }, { type: 'set_category', categoryId: cats[0]!.id }],
      })
    ).body.id as string;
    let tx = await detail((await byDesc('Padaria')).id);
    expect(tx.reviewStatus).toBe('pending');
    expect(tx.reviews.map((x) => x.reason)).toEqual(['rule_review']);
    expect(tx.categoryId).toBe(cats[0]!.id);

    const log = (await call('GET', `/api/rules/${id}/applications`)).body as RuleApplicationInfo[];
    const cat = log.find((x) => x.action === 'set_category')!;
    expect((await call('POST', `/api/rules/${id}/applications/${cat.id}/revert`)).status).toBe(200);
    expect((await call('POST', `/api/rules/${id}/applications/${cat.id}/revert`)).status).toBe(409);
    // Editar a regra reconcilia, mas a categoria desfeita não volta.
    await call('PATCH', `/api/rules/${id}`, {
      name: 'conferir padaria!',
      version: (await ruleById(id)).version,
    });
    tx = await detail(tx.id);
    expect(tx.categoryId).toBeNull();

    await call('DELETE', `/api/rules/${id}`, { version: (await ruleById(id)).version });
    tx = await detail(tx.id);
    expect(tx.reviewStatus).toBe('reviewed');
    expect(tx.reviews).toMatchObject([{ reason: 'rule_review', status: 'dismissed' }]);
  });

  it('somente futura não mexe no que já existe e vale para a próxima importação', async () => {
    const rule = {
      name: 'bancas',
      conditions: { field: 'description', op: 'starts_with', value: 'banca' },
      actions: [{ type: 'add_tag', tagId }],
      applyMode: 'future_only',
    };
    expect(((await call('POST', '/api/rules/preview', { rule })).body as RulePreview).changed).toBe(0);
    const id = (
      await call('POST', '/api/rules', { ...rule, conditions: { any: [rule.conditions, padaria] } })
    ).body.id as string;
    expect((await byDesc('Padaria')).tags).toEqual([]);
    expect((await ruleById(id)).effectiveFrom).toBeTruthy();
    expect((await upload(FATURA_V2)).status).toBe(201);
    expect((await byDesc('Banca')).tags.map((g) => g.name)).toEqual(['viagem']);
    expect((await byDesc('Padaria')).tags).toEqual([]);
  });

  it('valida a regra e a versão', async () => {
    expect((await call('POST', '/api/rules', { name: 'x', conditions: padaria, actions: [] })).status).toBe(
      400,
    );
    expect(
      (
        await call('POST', '/api/rules', {
          name: 'x',
          conditions: { field: 'amount', op: 'contains', value: 'a' },
          actions: [{ type: 'require_review' }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/rules', {
          name: 'x',
          conditions: padaria,
          actions: [{ type: 'set_category', categoryId: 'nao-existe' }],
        })
      ).status,
    ).toBe(400);
    const id = (
      await call('POST', '/api/rules', {
        name: 'x',
        conditions: padaria,
        actions: [{ type: 'require_review' }],
      })
    ).body.id as string;
    expect((await call('PATCH', `/api/rules/${id}`, { name: 'y', version: 99 })).status).toBe(409);
    expect((await call('PATCH', '/api/rules/system:card_payment', { name: 'y', version: 1 })).status).toBe(
      404,
    );
  });
});
