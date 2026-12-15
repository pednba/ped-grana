/**
 * Cadastros (documento interno, marco 1.2): pessoas, instituições, contas, cartões, plásticos, categorias e tags.
 * Nada é apagado de verdade quando há histórico: pessoas, contas e plásticos são desativados, cartões
 * cancelados e categorias marcadas como excluídas. Toda escrita passa por withActor (audit_log).
 */
import { applyPlasticPeople, plasticsOf } from './plastic-people';
import { bestPurchaseDay, statementDates, statementForPurchase, today, ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  accountInput,
  balanceAdjustmentInput,
  accountPatch,
  cardInput,
  cardPatch,
  categoryInput,
  categoryPatch,
  COMMON_INSTITUTIONS,
  institutionInput,
  institutionPatch,
  personInput,
  personPatch,
  plasticInput,
  plasticPatch,
  tagInput,
  tagPatch,
  type Account,
  type Card,
  type CategoryTree,
  type Institution,
  type Person,
  type Plastic,
  type Tag,
  compareAccounts,
} from '@ped/shared';
import { and, asc, count, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { conflict, HttpError, notFound } from './errors';
import { reconcile } from './rules';
import { bankProductsOf } from './investments';
import { pairOwnTransfers } from './transfer-pairing';

const {
  accountBalances,
  people,
  institutions,
  accounts,
  cards,
  cardPlastics,
  categories,
  tags,
  transactions,
  transactionTags,
} = schema;

const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const USER = 'user';

type VersionedTable = SQLiteTable & { id: SQLiteColumn; version: SQLiteColumn; updatedAt: SQLiteColumn };

/** UPDATE com lock otimista: só grava se a versão ainda for a que o cliente viu. */
function patchRow(
  db: Db,
  table: VersionedTable,
  id: string,
  version: number,
  values: Record<string, unknown>,
) {
  const clean = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
  const res = db
    .update(table)
    .set({ ...clean, version: sql`${table.version} + 1`, updatedAt: NOW })
    .where(and(eq(table.id, id), eq(table.version, version)))
    .run();
  if (res.changes === 1) return;
  const exists = db.select({ id: table.id }).from(table).where(eq(table.id, id)).get();
  throw exists ? conflict() : notFound();
}

function sameName(col: SQLiteColumn, value: string): SQL {
  return sql`lower(${col}) = lower(${value})`;
}

/** Usa a instituição informada ou acha/cria uma pelo nome (com o código COMPE quando conhecido). */
function resolveInstitution(
  db: Db,
  v: { institutionId?: string; institutionName?: string },
): string | undefined {
  if (v.institutionId) return v.institutionId;
  if (!v.institutionName) return undefined;
  const found = db.select().from(institutions).where(sameName(institutions.name, v.institutionName)).get();
  if (found) return found.id;
  const known = COMMON_INSTITUTIONS.find((i) => i.name.toLowerCase() === v.institutionName!.toLowerCase());
  const id = ulid();
  db.insert(institutions)
    .values({ id, name: known?.name ?? v.institutionName, code: known?.code ?? null, kind: 'bank' })
    .run();
  return id;
}

export function listPeople(db: Db): Person[] {
  return db
    .select({
      id: people.id,
      name: people.name,
      role: people.role,
      active: people.active,
      version: people.version,
    })
    .from(people)
    .orderBy(asc(people.role), asc(people.name))
    .all();
}

function listInstitutions(db: Db): Institution[] {
  return db
    .select({
      id: institutions.id,
      name: institutions.name,
      code: institutions.code,
      kind: institutions.kind,
      version: institutions.version,
    })
    .from(institutions)
    .orderBy(asc(institutions.name))
    .all();
}

export function listAccounts(db: Db): Account[] {
  return db
    .select({
      id: accounts.id,
      institutionId: accounts.institutionId,
      institutionName: institutions.name,
      name: accounts.name,
      kind: accounts.kind,
      branch: accounts.branch,
      numberMasked: accounts.numberMasked,
      ownerPersonId: accounts.ownerPersonId,
      active: accounts.active,
      showOnHome: accounts.showOnHome,
      openingBalanceCents: accounts.openingBalanceCents,
      openingBalanceDate: accounts.openingBalanceDate,
      bankProductsJson: accounts.bankProductsJson,
      version: accounts.version,
    })
    .from(accounts)
    .innerJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(isNull(accounts.deletedAt))
    .all()
    .map(({ bankProductsJson, ...a }) => ({ ...a, bankProducts: bankProductsOf(bankProductsJson) }))
    .sort((a, b) =>
      compareAccounts({ ...a, institution: a.institutionName }, { ...b, institution: b.institutionName }),
    );
}

/** Fatura aberta hoje (fechamento e vencimento) e o melhor dia de compra pela regra do cartão. */
function nextCycle(rule: { dueDay: number; closingDaysBeforeDue: number }, from = today()): Card['next'] {
  const open = statementDates(statementForPurchase(from, rule).referenceMonth, rule);
  const best = bestPurchaseDay(from, rule);
  return {
    closingDate: open.closingDate,
    dueDate: open.dueDate,
    bestPurchaseDay: best.date,
    daysToPay: best.daysToPay,
  };
}

export function listCards(db: Db): Card[] {
  const plastics: Plastic[] = db
    .select({
      id: cardPlastics.id,
      cardId: cardPlastics.cardId,
      last4: cardPlastics.last4,
      kind: cardPlastics.kind,
      personId: cardPlastics.personId,
      label: cardPlastics.label,
      active: cardPlastics.active,
      version: cardPlastics.version,
    })
    .from(cardPlastics)
    .orderBy(asc(cardPlastics.last4))
    .all();
  return db
    .select({
      id: cards.id,
      institutionId: cards.institutionId,
      institutionName: institutions.name,
      name: cards.name,
      brand: cards.brand,
      last4Main: cards.last4Main,
      limitCents: cards.limitCents,
      dueDay: cards.dueDay,
      closingDaysBeforeDue: cards.closingDaysBeforeDue,
      holderPersonId: cards.holderPersonId,
      paymentAccountId: cards.paymentAccountId,
      status: cards.status,
      version: cards.version,
    })
    .from(cards)
    .innerJoin(institutions, eq(institutions.id, cards.institutionId))
    .orderBy(asc(cards.name))
    .all()
    .map((c) => ({
      ...c,
      brand: c.brand as Card['brand'],
      plastics: plastics.filter((p) => p.cardId === c.id),
      next: nextCycle(c),
    }));
}

export function categoryTree(db: Db): CategoryTree[] {
  const rows = db
    .select({
      id: categories.id,
      parentId: categories.parentId,
      name: categories.name,
      version: categories.version,
    })
    .from(categories)
    .where(isNull(categories.deletedAt))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return rows
    .filter((r) => !r.parentId)
    .map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version,
      children: rows
        .filter((c) => c.parentId === p.id)
        .map(({ id, name, version }) => ({ id, name, version })),
    }));
}

function assertCategoryNameFree(db: Db, parentId: string | null, name: string, exceptId?: string) {
  const dup = db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId),
        isNull(categories.deletedAt),
        sameName(categories.name, name),
      ),
    )
    .all()
    .some((r) => r.id !== exceptId);
  if (dup) throw new HttpError(409, `já existe a categoria "${name}" neste nível`);
}

export function registerRegistry(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  const db = () => getDb();
  const write = <T>(fn: (tx: Db) => T): T => withActor(db(), USER, fn);
  type P = { Params: { id: string } };

  // Pessoas
  app.get('/api/people', opts, async () => listPeople(db()));
  app.post('/api/people', opts, async (req, reply) => {
    const v = personInput.parse(req.body);
    const id = ulid();
    write((tx) =>
      tx
        .insert(people)
        .values({ id, ...v })
        .run(),
    );
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/people/:id', opts, async (req) => {
    const { version, ...v } = personPatch.parse(req.body);
    write((tx) => patchRow(tx, people, req.params.id, version, v));
    // O nome do titular reconhece as transferências para você mesmo.
    if (v.name !== undefined) pairOwnTransfers(db());
    if (v.role !== undefined) applyPlasticPeople(db(), plasticsOf(db(), req.params.id));
    return { ok: true };
  });

  // Instituições
  app.get('/api/institutions', opts, async () => listInstitutions(db()));
  app.post('/api/institutions', opts, async (req, reply) => {
    const v = institutionInput.parse(req.body);
    if (db().select().from(institutions).where(sameName(institutions.name, v.name)).get()) {
      throw new HttpError(409, `a instituição "${v.name}" já existe`);
    }
    const id = ulid();
    write((tx) =>
      tx
        .insert(institutions)
        .values({ id, ...v })
        .run(),
    );
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/institutions/:id', opts, async (req) => {
    const { version, ...v } = institutionPatch.parse(req.body);
    write((tx) => patchRow(tx, institutions, req.params.id, version, v));
    return { ok: true };
  });

  // Contas
  app.get('/api/accounts', opts, async () => listAccounts(db()));
  app.post('/api/accounts', opts, async (req, reply) => {
    const { institutionId, institutionName, ...v } = accountInput.parse(req.body);
    const id = ulid();
    write((tx) => {
      const inst = resolveInstitution(tx, { institutionId, institutionName })!;
      tx.insert(accounts)
        .values({ id, institutionId: inst, ...v })
        .run();
    });
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/accounts/:id', opts, async (req) => {
    const { version, institutionId, institutionName, bankProducts, ...v } = accountPatch.parse(req.body);
    write((tx) => {
      const inst = resolveInstitution(tx, { institutionId, institutionName });
      const products = bankProducts && [...new Set(bankProducts)];
      // Cada aplicação entra no saldo de uma conta só (senão o valor contaria duas vezes).
      if (products?.length) {
        const taken = tx
          .select({ id: accounts.id, name: accounts.name, json: accounts.bankProductsJson })
          .from(accounts)
          .where(isNull(accounts.deletedAt))
          .all()
          .find((a) => a.id !== req.params.id && bankProductsOf(a.json).some((p) => products.includes(p)));
        if (taken) throw new HttpError(409, `essa aplicação já está na conta "${taken.name}"`);
      }
      patchRow(tx, accounts, req.params.id, version, {
        ...v,
        institutionId: inst,
        ...(products ? { bankProductsJson: products.length ? JSON.stringify(products) : null } : {}),
      });
    });
    return { ok: true };
  });

  // Acerto de saldo (ex.: zerar para acertar contas). Não mexe em lançamentos; fica no audit_log.
  app.post<P>('/api/accounts/:id/balance', opts, async (req, reply) => {
    const v = balanceAdjustmentInput.parse(req.body);
    if (v.date > today()) throw new HttpError(400, 'a data do acerto não pode ser futura');
    const id = ulid();
    write((tx) => {
      const acc = tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, req.params.id), isNull(accounts.deletedAt)))
        .get();
      if (!acc) throw notFound('conta');
      tx.insert(accountBalances)
        .values({ id, accountId: acc.id, asOfDate: v.date, balanceCents: v.balanceCents })
        .run();
    });
    return reply.code(201).send({ id });
  });
  app.delete<{ Params: { id: string; balanceId: string } }>(
    '/api/accounts/:id/balance/:balanceId',
    opts,
    async (req) => {
      write((tx) => {
        const row = tx
          .select({ id: accountBalances.id })
          .from(accountBalances)
          .where(
            and(
              eq(accountBalances.id, req.params.balanceId),
              eq(accountBalances.accountId, req.params.id),
              isNull(accountBalances.sourceImportBatchId),
            ),
          )
          .get();
        if (!row) throw notFound('acerto de saldo');
        tx.delete(accountBalances).where(eq(accountBalances.id, row.id)).run();
      });
      return { ok: true };
    },
  );

  // Cartões e plásticos
  app.get('/api/cards', opts, async () => listCards(db()));
  app.post('/api/cards', opts, async (req, reply) => {
    const { institutionId, institutionName, ...v } = cardInput.parse(req.body);
    const id = ulid();
    write((tx) => {
      const inst = resolveInstitution(tx, { institutionId, institutionName })!;
      tx.insert(cards)
        .values({ id, institutionId: inst, ...v })
        .run();
      // O final principal já vira o plástico físico do titular.
      tx.insert(cardPlastics)
        .values({
          id: ulid(),
          cardId: id,
          last4: v.last4Main,
          kind: 'physical',
          personId: v.holderPersonId ?? null,
        })
        .run();
    });
    // Boletos já importados pagos ao emissor deste cartão viram pagamento de fatura.
    reconcile(db());
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/cards/:id', opts, async (req) => {
    const { version, institutionId, institutionName, ...v } = cardPatch.parse(req.body);
    write((tx) => {
      const inst = resolveInstitution(tx, { institutionId, institutionName });
      patchRow(tx, cards, req.params.id, version, { ...v, institutionId: inst });
    });
    return { ok: true };
  });
  app.post<P>('/api/cards/:id/plastics', opts, async (req, reply) => {
    const v = plasticInput.parse(req.body);
    const card = db().select({ id: cards.id }).from(cards).where(eq(cards.id, req.params.id)).get();
    if (!card) throw notFound('cartão');
    const dup = db()
      .select({ id: cardPlastics.id })
      .from(cardPlastics)
      .where(and(eq(cardPlastics.cardId, card.id), eq(cardPlastics.last4, v.last4)))
      .get();
    if (dup) throw new HttpError(409, `o final ${v.last4} já está cadastrado neste cartão`);
    const id = ulid();
    write((tx) =>
      tx
        .insert(cardPlastics)
        .values({ id, cardId: card.id, ...v })
        .run(),
    );
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/plastics/:id', opts, async (req) => {
    const { version, ...v } = plasticPatch.parse(req.body);
    write((tx) => patchRow(tx, cardPlastics, req.params.id, version, v));
    // Dono ou tipo do plástico mudou: os lançamentos dele acompanham (Terceiro, Dependente…).
    applyPlasticPeople(db(), [req.params.id]);
    return { ok: true };
  });

  // Categorias (dois níveis: categoria › subcategoria)
  app.get('/api/categories', opts, async () => categoryTree(db()));
  app.post('/api/categories', opts, async (req, reply) => {
    const v = categoryInput.parse(req.body);
    const parentId = v.parentId ?? null;
    if (parentId) {
      const parent = db().select().from(categories).where(eq(categories.id, parentId)).get();
      if (!parent || parent.deletedAt) throw notFound('categoria');
      if (parent.parentId) throw new HttpError(400, 'subcategorias não podem ter subcategorias');
    }
    assertCategoryNameFree(db(), parentId, v.name);
    const id = ulid();
    write((tx) => tx.insert(categories).values({ id, parentId, name: v.name }).run());
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/categories/:id', opts, async (req) => {
    const v = categoryPatch.parse(req.body);
    const cur = db().select().from(categories).where(eq(categories.id, req.params.id)).get();
    if (!cur || cur.deletedAt) throw notFound('categoria');
    let parentId = cur.parentId;
    if (v.parentId !== undefined && v.parentId !== cur.parentId) {
      if (!cur.parentId) throw new HttpError(400, 'só subcategorias podem mudar de categoria');
      const parent = db().select().from(categories).where(eq(categories.id, v.parentId)).get();
      if (!parent || parent.deletedAt) throw notFound('categoria');
      if (parent.parentId) throw new HttpError(400, 'subcategorias não podem ter subcategorias');
      parentId = parent.id;
    }
    assertCategoryNameFree(db(), parentId, v.name, cur.id);
    write((tx) => patchRow(tx, categories, cur.id, v.version, { name: v.name, parentId }));
    return { ok: true };
  });
  app.delete<P>('/api/categories/:id', opts, async (req) => {
    const cur = db().select().from(categories).where(eq(categories.id, req.params.id)).get();
    if (!cur || cur.deletedAt) throw notFound('categoria');
    const ids = [
      cur.id,
      ...db()
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.parentId, cur.id), isNull(categories.deletedAt)))
        .all()
        .map((r) => r.id),
    ];
    const used = ids.reduce(
      (n, id) =>
        n +
        (db().select({ n: count() }).from(transactions).where(eq(transactions.categoryId, id)).get()?.n ?? 0),
      0,
    );
    if (used > 0) {
      throw new HttpError(
        409,
        `em uso por ${used} transaç${used === 1 ? 'ão' : 'ões'}; mova-as antes de excluir`,
      );
    }
    write((tx) => {
      for (const id of ids) {
        tx.update(categories)
          .set({ deletedAt: NOW, updatedAt: NOW, version: sql`${categories.version} + 1` })
          .where(eq(categories.id, id))
          .run();
      }
    });
    return { ok: true, removed: ids.length };
  });

  // Tags
  app.get('/api/tags', opts, async (): Promise<Tag[]> =>
    db()
      .select({ id: tags.id, name: tags.name, version: tags.version })
      .from(tags)
      .orderBy(asc(tags.name))
      .all(),
  );
  app.post('/api/tags', opts, async (req, reply) => {
    const v = tagInput.parse(req.body);
    if (db().select().from(tags).where(sameName(tags.name, v.name)).get()) {
      throw new HttpError(409, `a tag "${v.name}" já existe`);
    }
    const id = ulid();
    write((tx) => tx.insert(tags).values({ id, name: v.name }).run());
    return reply.code(201).send({ id });
  });
  app.patch<P>('/api/tags/:id', opts, async (req) => {
    const { version, name } = tagPatch.parse(req.body);
    write((tx) => patchRow(tx, tags, req.params.id, version, { name }));
    return { ok: true };
  });
  app.delete<P>('/api/tags/:id', opts, async (req) => {
    const used =
      db().select({ n: count() }).from(transactionTags).where(eq(transactionTags.tagId, req.params.id)).get()
        ?.n ?? 0;
    if (used > 0) throw new HttpError(409, `em uso por ${used} transações`);
    const res = write((tx) => tx.delete(tags).where(eq(tags.id, req.params.id)).run());
    if (res.changes === 0) throw notFound('tag');
    return { ok: true };
  });
}
