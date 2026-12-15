import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type BulkChange,
  type CategoryTree,
  type TxBulkResult,
  type TxDetail,
  type TxItem,
  type TxPage,
} from '@ped/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { cents, formatBRL } from '@ped/core';
import { buildServer } from './server';
import { searchCents } from './transactions';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let cardId: string;
let accountId: string;
let holderId: string;
let dependentId: string;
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
  dir = mkdtempSync(join(tmpdir(), 'ped-tx-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  dependentId = (await call('POST', '/api/people', { name: 'Ana Souza', role: 'dependent' })).body.id;
  accountId = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holderId,
    })
  ).body.id;
  cardId = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holderId,
    })
  ).body.id;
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
const list = async (qs = '') => (await call('GET', `/api/transactions${qs}`)).body as TxPage;
const byDesc = async (d: string, qs = '') =>
  (await list(qs)).items.find((i) => i.description.startsWith(d)) as TxItem;
const detail = async (id: string) => (await call('GET', `/api/transactions/${id}`)).body as TxDetail;
const parentWithChild = () => cats.find((c) => c.children.length)!;

describe('lista de transações', () => {
  it('lista o que foi importado, com origem, pessoa, cartão e o resumo do filtro', async () => {
    const page = await list();
    expect(page.summary).toEqual({ count: 4, debitCents: 7228, creditCents: 90000 });
    expect(page.items.map((i) => i.date)).toEqual([...page.items.map((i) => i.date)].sort().reverse());
    const drog = page.items.find((i) => i.description.startsWith('Drogaria'))!;
    expect(drog).toMatchObject({
      origin: 'import',
      personName: 'Ana Souza',
      cardName: 'Itau Uniclass Black',
      plasticLast4: '7777',
      deleted: false,
    });
  });

  it('filtra por pessoa, texto, origem e "sem categoria"', async () => {
    expect((await list(`?personIds=${dependentId}`)).items.map((i) => i.description)).toEqual([
      'Drogaria Sao Paulo',
    ]);
    expect((await list('?q=PADARIA')).summary.count).toBe(1);
    expect((await list('?q=100%25')).summary.count).toBe(0);
    // Valor: em reais, com ou sem milhar, "R$" e centavos; acha entrada e saída e não confunde com texto.
    const items = (await list('?limit=100')).items;
    for (const it of items) {
      const reais = formatBRL(cents(Math.abs(it.amountCents)));
      for (const typed of [reais, reais.replace('R$ ', ''), reais.replace(/R\$ |\./g, '')]) {
        const found = await list(`?q=${encodeURIComponent(typed)}`);
        expect(found.items.map((i) => i.id)).toContain(it.id);
        expect(found.items.every((i) => Math.abs(i.amountCents) === Math.abs(it.amountCents))).toBe(true);
      }
    }
    expect((await list('?q=0,01')).summary.count).toBe(0);
    // Só os reais, sem centavos: acha qualquer centavo daquele valor (quem lembra "4658" de um 4.658,02).
    for (const it of items) {
      const r = Math.floor(Math.abs(it.amountCents) / 100);
      const found = await list(`?q=${r}`);
      expect(found.items.map((i) => i.id)).toContain(it.id);
    }
    expect((await list('?origin=manual')).summary.count).toBe(0);
    expect((await list(`?cardIds=${cardId}&categoryIds=none`)).summary.count).toBe(4);
    expect((await list('?from=2026-02-04&to=2026-02-06')).summary.count).toBe(1);
    // Cartão e conta juntos somam as duas origens (não exigem as duas ao mesmo tempo).
    const card = (await list(`?cardIds=${cardId}`)).summary.count;
    const acc = (await list(`?accountIds=${accountId}`)).summary.count;
    expect(card).toBeGreaterThan(0);
    expect((await list(`?cardIds=${cardId}&accountIds=${accountId}`)).summary.count).toBe(card + acc);
    // Só os lançamentos de uma fatura.
    const sid = (await list(`?cardIds=${cardId}`)).items.find((i) => i.statementId)!.statementId!;
    const bySt = await list(`?statementId=${sid}`);
    expect(bySt.summary.count).toBeGreaterThan(0);
    expect(bySt.items.every((i) => i.statementId === sid)).toBe(true);
  });

  it('lê o valor digitado na busca só quando o texto é um valor', () => {
    expect(searchCents('4658,02')).toBe(465802);
    expect(searchCents('4.658,02')).toBe(465802);
    expect(searchCents('R$ 4.658,02')).toBe(465802);
    expect(searchCents('4658.02')).toBe(465802);
    expect(searchCents('4658')).toBe(465800);
    expect(searchCents('4.658')).toBe(465800);
    for (const text of ['Pix 4658', '-10', '0', '0,00', '1,234', 'canano', ''])
      expect(searchCents(text)).toBeNull();
  });

  it('pagina com cursor sem repetir nem pular', async () => {
    const first = await list('?limit=3');
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).toBeTruthy();
    const second = await list(`?limit=3&cursor=${first.nextCursor}`);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(4);
  });

  it('ordena pelo valor, do maior ou do menor, paginando pelo valor', async () => {
    const all = (await list('?limit=100')).items.map((i) => i.amountCents);
    for (const [sort, want] of [
      ['amount_desc', [...all].sort((a, b) => b - a)],
      ['amount_asc', [...all].sort((a, b) => a - b)],
    ] as const) {
      const first = await list(`?sort=${sort}&limit=2`);
      const second = await list(`?sort=${sort}&limit=100&cursor=${first.nextCursor}`);
      expect([...first.items, ...second.items].map((i) => i.amountCents)).toEqual(want);
    }
    expect((await call('GET', '/api/transactions?sort=valor')).status).toBe(400);
  });
});

describe('edição', () => {
  it('categoriza, muda tratamento, tags e revisão; o histórico mostra cada mudança', async () => {
    const tag = (await call('POST', '/api/tags', { name: 'viagem' })).body.id as string;
    const child = parentWithChild().children[0]!;
    const tx = await byDesc('Padaria');
    expect(
      (
        await call('PATCH', `/api/transactions/${tx.id}`, {
          version: tx.version,
          categoryId: child.id,
          treatment: 'reimbursable',
          tagIds: [tag],
          notes: 'café com cliente',
          reviewed: true,
        })
      ).status,
    ).toBe(200);
    const d = await detail(tx.id);
    expect(d).toMatchObject({
      categoryId: child.id,
      categoryName: `${parentWithChild().name} › ${child.name}`,
      categoryStatus: 'confirmed',
      categorySource: 'user',
      treatment: 'reimbursable',
      treatmentSource: 'user',
      treatmentLocked: true,
      notes: 'café com cliente',
      tags: [{ id: tag, name: 'viagem' }],
      source: { kind: 'import', fileName: 'fatura.xlsx' },
    });
    const userEdit = d.history.find((h) => h.actor === 'user' && h.action === 'update')!;
    expect(userEdit.changes).toEqual(
      expect.arrayContaining([
        { field: 'category_id', before: null, after: child.name },
        { field: 'treatment', before: 'personal', after: 'reimbursable' },
      ]),
    );
    expect(d.history.some((h) => h.action === 'tag_added' && h.changes[0]?.after === 'viagem')).toBe(true);
    expect(d.history.at(-1)).toMatchObject({ action: 'insert' });
    expect(d.history.at(-1)!.actor).toMatch(/^import:/);

    // Reembolsável não é seu: some da lista por padrão e volta com others=1, filtrando o tratamento ou na busca
    // (quem procura o texto ou o valor quer achar o lançamento).
    expect((await list(`?categoryIds=${parentWithChild().id}`)).summary.count).toBe(0);
    expect((await list(``)).items.some((i) => i.id === tx.id)).toBe(false);
    expect((await list(`?q=Padaria`)).items.map((i) => i.id)).toEqual([tx.id]);
    expect(
      (await list(`?q=${encodeURIComponent(formatBRL(cents(Math.abs(tx.amountCents))))}`)).items.map(
        (i) => i.id,
      ),
    ).toContain(tx.id);
    expect((await list(`?treatments=reimbursable`)).summary.count).toBe(1);
    // Filtro pela categoria-mãe inclui a subcategoria; filtro por tag.
    expect((await list(`?categoryIds=${parentWithChild().id}&others=1`)).summary.count).toBe(1);
    expect((await list(`?tagIds=${tag}&others=1`)).summary.count).toBe(1);
  });

  it('recusa versão velha, mudar valor de importado e tratamento de pagamento de fatura', async () => {
    const tx = await byDesc('Netflix');
    const ok = await call('PATCH', `/api/transactions/${tx.id}`, { version: tx.version, personId: holderId });
    expect(ok.status).toBe(200);
    expect(
      (await call('PATCH', `/api/transactions/${tx.id}`, { version: tx.version, notes: 'x' })).status,
    ).toBe(409);
    const fresh = await byDesc('Netflix');
    const bank = await call('PATCH', `/api/transactions/${tx.id}`, {
      version: fresh.version,
      amountCents: 1,
    });
    expect(bank.status).toBe(422);
    const pay = await byDesc('Pagamento');
    expect(pay.kind).toBe('card_payment');
    const r = await call('PATCH', `/api/transactions/${pay.id}`, {
      version: pay.version,
      treatment: 'personal',
    });
    expect(r.status).toBe(422);
  });
});

describe('lançamento manual, exclusão e lote', () => {
  it('cria um manual, edita tudo dele, exclui e restaura', async () => {
    const created = await call('POST', '/api/transactions', {
      date: '2026-02-20',
      description: 'Feira',
      amountCents: 4550,
      accountId,
    });
    expect(created.status).toBe(201);
    let tx = await byDesc('Feira');
    expect(tx).toMatchObject({
      origin: 'manual',
      kind: 'debit',
      personName: 'Pedro',
      accountName: 'Conta corrente',
    });
    expect(
      (
        await call('PATCH', `/api/transactions/${tx.id}`, {
          version: tx.version,
          amountCents: 5000,
          date: '2026-02-21',
        })
      ).status,
    ).toBe(200);
    tx = await byDesc('Feira');
    expect(tx).toMatchObject({ amountCents: 5000, date: '2026-02-21' });

    expect((await call('DELETE', `/api/transactions/${tx.id}`, { version: tx.version })).status).toBe(200);
    expect(await byDesc('Feira')).toBeUndefined();
    const deleted = await list('?deleted=1');
    expect(deleted.items.map((i) => i.description)).toEqual(['Feira']);
    const d = deleted.items[0]!;
    expect((await call('POST', `/api/transactions/${d.id}/restore`, { version: d.version })).status).toBe(
      200,
    );
    expect(await byDesc('Feira')).toBeDefined();
    expect(
      (
        await call('POST', '/api/transactions', {
          date: '2026-02-20',
          description: 'x',
          amountCents: 1,
          accountId,
          cardId,
        })
      ).status,
    ).toBe(400);
  });

  it('exclusão do usuário vale na reimportação; o resto entra normalmente', async () => {
    const drog = await byDesc('Drogaria');
    expect((await call('DELETE', `/api/transactions/${drog.id}`, { version: drog.version })).status).toBe(
      200,
    );
    const re = await upload(FATURA_V2);
    expect(re.status).toBe(201);
    expect(re.body.counts).toMatchObject({ new: 1, known: 4 });
    expect((await list('?q=drogaria')).summary.count).toBe(0);
    expect((await list('?deleted=1&q=drogaria')).summary.count).toBe(1);
  });

  it('categoriza em lote e não muda o tratamento do pagamento de fatura', async () => {
    const parentCat = parentWithChild();
    const all = (await list(`?cardIds=${cardId}&others=1`)).items;
    const res = await call('POST', '/api/transactions/bulk', {
      ids: [...all.map((i) => i.id), 'inexistente'],
      categoryId: parentCat.id,
      treatment: 'third_party',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ changed: all.length, skipped: 1, undoId: expect.any(String) });
    expect((await list(`?cardIds=${cardId}`)).items.map((i) => i.kind)).toEqual(['card_payment']);
    const after = (await list(`?cardIds=${cardId}&others=1`)).items;
    expect(after.every((i) => i.categoryId === parentCat.id)).toBe(true);
    expect(after.find((i) => i.kind === 'card_payment')!.treatment).toBe('transfer');
    expect(after.filter((i) => i.kind !== 'card_payment').every((i) => i.treatment === 'third_party')).toBe(
      true,
    );
    expect((await call('POST', '/api/transactions/bulk', { ids: [all[0]!.id] })).status).toBe(400);
    // Pessoa em lote.
    const two = all.slice(0, 2).map((i) => i.id);
    expect((await call('POST', '/api/transactions/bulk', { ids: two, personId: dependentId })).body).toEqual({
      changed: 2,
      skipped: 0,
      undoId: expect.any(String),
    });
    for (const id of two)
      expect((await call('GET', `/api/transactions/${id}`)).body.personId).toBe(dependentId);
    expect((await call('POST', '/api/transactions/bulk', { ids: two, personId: 'nope' })).status).toBe(400);
  });
});

describe('desfazer alteração em lote', () => {
  it('volta categoria, tratamento e tags; o que foi mudado depois fica', async () => {
    const all = ((await call('GET', '/api/transactions?others=1&limit=50')).body as TxPage).items
      .filter((x) => x.kind !== 'card_payment' && x.treatment !== 'transfer')
      .slice(0, 3);
    const ids = all.map((x) => x.id);
    const snap = async () =>
      Promise.all(
        ids.map(async (id) => {
          const d = (await call('GET', `/api/transactions/${id}`)).body as TxDetail;
          return [
            d.treatment,
            d.categoryId,
            d.personId,
            d.tags
              .map((x) => x.id)
              .sort()
              .join(),
          ];
        }),
      );
    const was = await snap();
    // A lista agrupa o que foi gravado em seguida: separa do que os testes anteriores fizeram.
    await new Promise((r) => setTimeout(r, 1_600));
    const done = (
      await call('POST', '/api/transactions/bulk', { ids, treatment: 'transfer', categoryId: null })
    ).body as TxBulkResult;
    expect(done.changed).toBe(3);
    const listed = (await call('GET', '/api/transactions/changes')).body as BulkChange[];
    expect(listed[0]!.counts.treatment).toBe(3);
    expect(listed[0]!.examples[0]!.changes).toContainEqual(
      expect.objectContaining({ field: 'treatment', after: 'Transferência' }),
    );

    // Depois do lote, um deles é mudado à mão: o desfazer não mexe nesse campo.
    const third = (await call('GET', `/api/transactions/${ids[2]}`)).body as TxDetail;
    await call('PATCH', `/api/transactions/${ids[2]}`, { treatment: 'investment', version: third.version });

    const undone = await call('POST', `/api/transactions/changes/${done.undoId}/undo`, {});
    expect(undone.status).toBe(200);
    const now = await snap();
    expect(now.slice(0, 2)).toEqual(was.slice(0, 2));
    expect(now[2]![0]).toBe('investment');
    expect(now[2]![1]).toBe(was[2]![1]);
    expect((await call('POST', `/api/transactions/changes/${done.undoId}/undo`, {})).status).toBe(404);
  });
});
