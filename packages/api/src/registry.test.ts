import { CSRF_HEADER, type Account, type Card, type CategoryTree, type Person, type Tag } from '@ped/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-reg-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
};
const get = async <T>(url: string) => (await call('GET', url)).body as T;

describe('cadastros', () => {
  it('pessoas: cria, edita com lock otimista e desativa', async () => {
    const { status, body } = await call('POST', '/api/people', { name: 'Pedro', role: 'holder' });
    expect(status).toBe(201);
    await call('POST', '/api/people', { name: 'Ana', role: 'dependent' });
    expect((await call('POST', '/api/people', { name: '  ', role: 'holder' })).status).toBe(400);
    expect((await call('POST', '/api/people', { name: 'X' })).body.error).toMatch(/inválid/i);

    expect((await call('PATCH', `/api/people/${body.id}`, { name: 'Pedro N.', version: 1 })).status).toBe(
      200,
    );
    // Versão antiga: recusa com 409 em vez de sobrescrever.
    expect((await call('PATCH', `/api/people/${body.id}`, { active: false, version: 1 })).status).toBe(409);
    expect((await call('PATCH', '/api/people/naoexiste', { active: false, version: 1 })).status).toBe(404);
    const people = await get<Person[]>('/api/people');
    expect(people.map((p) => [p.name, p.role, p.version])).toEqual([
      ['Ana', 'dependent', 1],
      ['Pedro N.', 'holder', 2],
    ]);
  });

  it('conta e cartão criam a instituição pelo nome, sem duplicar', async () => {
    const holder = (await get<Person[]>('/api/people')).find((p) => p.role === 'holder')!;
    const acc = await call('POST', '/api/accounts', {
      institutionName: 'itaú',
      name: 'Conta corrente',
      kind: 'checking',
      branch: '1234',
      numberMasked: '•••45-6',
      ownerPersonId: holder.id,
    });
    expect(acc.status).toBe(201);
    const card = await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itaú Visa Infinite',
      brand: 'Visa',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holder.id,
      paymentAccountId: acc.body.id,
    });
    expect(card.status).toBe(201);
    const insts = await get<{ name: string; code: string }[]>('/api/institutions');
    expect(insts).toEqual([expect.objectContaining({ name: 'Itaú', code: '341' })]);

    expect((await call('POST', '/api/accounts', { name: 'Sem banco', kind: 'checking' })).status).toBe(400);
    expect(
      (
        await call('POST', '/api/cards', {
          institutionName: 'Itaú',
          name: 'X',
          last4Main: '12a4',
          dueDay: 5,
          closingDaysBeforeDue: 7,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/cards', {
          institutionId: 'naoexiste',
          name: 'X',
          last4Main: '1111',
          dueDay: 5,
          closingDaysBeforeDue: 7,
        })
      ).status,
    ).toBe(400);

    const accounts = await get<Account[]>('/api/accounts');
    expect(accounts[0]).toMatchObject({ institutionName: 'Itaú', name: 'Conta corrente', active: true });
  });

  it('cartão: plástico físico automático, adicionais e virtuais, ciclo calculado', async () => {
    const [card] = await get<Card[]>('/api/cards');
    expect(card!.plastics).toEqual([expect.objectContaining({ last4: '1234', kind: 'physical' })]);
    expect(card!.next.closingDate < card!.next.dueDate).toBe(true);
    expect(card!.next.daysToPay).toBeGreaterThan(0);

    const dep = (await get<Person[]>('/api/people')).find((p) => p.role === 'dependent')!;
    expect(
      (
        await call('POST', `/api/cards/${card!.id}/plastics`, {
          last4: '5678',
          kind: 'additional',
          personId: dep.id,
        })
      ).status,
    ).toBe(201);
    expect(
      (await call('POST', `/api/cards/${card!.id}/plastics`, { last4: '9012', kind: 'virtual_recurring' }))
        .status,
    ).toBe(201);
    expect(
      (await call('POST', `/api/cards/${card!.id}/plastics`, { last4: '5678', kind: 'physical' })).status,
    ).toBe(409);

    expect((await call('PATCH', `/api/cards/${card!.id}`, { dueDay: 10, version: 1 })).status).toBe(200);
    expect(
      (await call('PATCH', `/api/cards/${card!.id}`, { closingDaysBeforeDue: 40, version: 2 })).status,
    ).toBe(400);
    const [after] = await get<Card[]>('/api/cards');
    expect(after!.dueDay).toBe(10);
    expect(after!.plastics.map((p) => p.last4)).toEqual(['1234', '5678', '9012']);
  });

  it('categorias: dois níveis, nomes únicos por nível, exclusão lógica', async () => {
    const created = await call('POST', '/api/categories', { name: 'Pets' });
    expect(created.status).toBe(201);
    const sub = await call('POST', '/api/categories', { name: 'Ração', parentId: created.body.id });
    expect(sub.status).toBe(201);
    expect((await call('POST', '/api/categories', { name: 'X', parentId: sub.body.id })).status).toBe(400);
    expect((await call('POST', '/api/categories', { name: 'pets' })).status).toBe(409);
    expect((await call('POST', '/api/categories', { name: 'Ração', parentId: created.body.id })).status).toBe(
      409,
    );
    expect(
      (await call('PATCH', `/api/categories/${sub.body.id}`, { name: 'Ração e petiscos', version: 1 }))
        .status,
    ).toBe(200);

    let tree = await get<CategoryTree[]>('/api/categories');
    expect(tree.find((c) => c.name === 'Pets')!.children.map((c) => c.name)).toEqual(['Ração e petiscos']);

    const del = await call('DELETE', `/api/categories/${created.body.id}`);
    expect(del.body).toEqual({ ok: true, removed: 2 });
    tree = await get<CategoryTree[]>('/api/categories');
    expect(tree.some((c) => c.name === 'Pets')).toBe(false);
    // Depois de excluída, o nome fica livre de novo.
    expect((await call('POST', '/api/categories', { name: 'Pets' })).status).toBe(201);
  });

  it('subcategoria muda de categoria sem perder o id (lançamentos e regras vão junto)', async () => {
    const a = (await call('POST', '/api/categories', { name: 'Vestuário X' })).body.id as string;
    const b = (await call('POST', '/api/categories', { name: 'Compras X' })).body.id as string;
    const sub = (await call('POST', '/api/categories', { name: 'Roupas', parentId: a })).body.id as string;
    await call('POST', '/api/categories', { name: 'Roupas', parentId: b });
    // Já existe "Roupas" em Compras X: recusa.
    expect(
      (await call('PATCH', `/api/categories/${sub}`, { name: 'Roupas', version: 1, parentId: b })).status,
    ).toBe(409);
    // Categoria não vira subcategoria; subcategoria não recebe subcategoria.
    expect(
      (await call('PATCH', `/api/categories/${a}`, { name: 'Vestuário X', version: 1, parentId: b })).status,
    ).toBe(400);
    expect(
      (await call('PATCH', `/api/categories/${sub}`, { name: 'Roupa', version: 1, parentId: sub })).status,
    ).toBe(400);
    const moved = await call('PATCH', `/api/categories/${sub}`, { name: 'Roupa', version: 1, parentId: b });
    expect(moved.status).toBe(200);
    const tree = await get<CategoryTree[]>('/api/categories');
    expect(tree.find((c) => c.id === a)!.children).toEqual([]);
    expect(tree.find((c) => c.id === b)!.children.map((c) => [c.id, c.name])).toContainEqual([sub, 'Roupa']);
  });

  it('tags e trilha de auditoria', async () => {
    const t = await call('POST', '/api/tags', { name: 'Viagem Chile' });
    expect(t.status).toBe(201);
    expect((await call('POST', '/api/tags', { name: 'viagem chile' })).status).toBe(409);
    expect((await call('PATCH', `/api/tags/${t.body.id}`, { name: 'Chile 2026', version: 1 })).status).toBe(
      200,
    );
    expect((await get<Tag[]>('/api/tags')).map((x) => x.name)).toEqual(['Chile 2026']);
    expect((await call('DELETE', `/api/tags/${t.body.id}`)).status).toBe(200);
    expect((await call('DELETE', `/api/tags/${t.body.id}`)).status).toBe(404);
  });

  it('exige sessão e o header anti-CSRF', async () => {
    expect((await app.inject({ url: '/api/people' })).statusCode).toBe(401);
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/tags',
      payload: { name: 'x' },
      headers: { cookie },
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});
