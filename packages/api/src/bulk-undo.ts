/**
 * Desfazer alterações em lote. Cada escrita já deixa o antes e o depois no audit_log; aqui as linhas de uma
 * mesma operação ("Selecionar › Alterar" ou "aplicar aos outros do mesmo nome") são reagrupadas e revertidas.
 * Só volta o que ainda está como a operação deixou: o que foi mudado depois fica como está.
 */
import { schema, withActor, type Db } from '@ped/db';
import { TREATMENT_LABELS, type BulkChange } from '@ped/shared';
import { and, asc, between, eq, gte, inArray, like, or, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { notFound } from './errors';

const { auditLog, transactions: t, transactionTags, categories, people, tags } = schema;
const UNDO_ACTOR = 'user:undo';
/** Linhas seguidas com menos que isto entre elas são da mesma operação (um toque seu leva mais). */
const GAP_MS = 1500;
const DAYS = 7;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

/** Cada grupo: a primeira coluna diz se mudou; todas voltam juntas. */
const GROUPS = {
  category: ['category_id', 'category_status', 'category_source', 'category_confidence'],
  treatment: ['treatment', 'treatment_source', 'treatment_locked'],
  person: ['person_id', 'person_source'],
  review: ['review_status'],
} as const;
type Group = keyof typeof GROUPS;
type Row = Record<string, string | number | null>;

interface AuditRow {
  id: number;
  at: string;
  actor: string;
  entity: string;
  entityId: string;
  action: string;
  beforeJson: string | null;
  afterJson: string | null;
}
interface TxChange {
  before: Row;
  after: Row;
  /** Tag → true se a operação pôs, false se tirou. */
  tags: Map<string, boolean>;
}
interface Operation {
  id: string;
  at: string;
  txs: Map<string, TxChange>;
}

/** `range` = as linhas exatas de uma operação (o "Desfazer" logo depois de alterar em massa). */
function operations(db: Db, now: Date, range?: [number, number]): Operation[] {
  const since = new Date(now.getTime() - DAYS * 86_400_000).toISOString();
  const rows: AuditRow[] = db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      actor: auditLog.actor,
      entity: auditLog.entity,
      entityId: auditLog.entityId,
      action: auditLog.action,
      beforeJson: auditLog.beforeJson,
      afterJson: auditLog.afterJson,
    })
    .from(auditLog)
    .where(
      and(
        gte(auditLog.at, since),
        range && between(auditLog.id, range[0], range[1]),
        // `user:cat:<op>` é o "aplicar aos outros do mesmo nome"; `mcp:<acesso>` é o Claude, a pedido do usuário.
        or(eq(auditLog.actor, 'user'), like(auditLog.actor, 'user:cat:%'), like(auditLog.actor, 'mcp:%')),
        inArray(auditLog.entity, ['transactions', 'transaction_tags']),
      ),
    )
    .orderBy(asc(auditLog.id))
    .all();

  const clusters: AuditRow[][] = [];
  for (const r of rows) {
    const last = clusters.at(-1);
    // Mudança do Claude nunca se mistura com a sua na mesma operação.
    const prev = last?.at(-1);
    const sameAuthor = prev && prev.actor.startsWith('mcp:') === r.actor.startsWith('mcp:');
    if (prev && (range || (sameAuthor && Date.parse(r.at) - Date.parse(prev.at) <= GAP_MS))) last!.push(r);
    else clusters.push([r]);
  }

  return clusters.map((cluster) => {
    const txs = new Map<string, TxChange>();
    const of = (id: string) => {
      let c = txs.get(id);
      if (!c) txs.set(id, (c = { before: {}, after: {}, tags: new Map() }));
      return c;
    };
    for (const r of cluster) {
      if (r.entity === 'transactions' && r.action === 'update') {
        const c = of(r.entityId);
        if (!Object.keys(c.before).length) c.before = JSON.parse(r.beforeJson!) as Row;
        c.after = JSON.parse(r.afterJson!) as Row;
      } else if (r.entity === 'transaction_tags' && r.action !== 'update') {
        const row = JSON.parse((r.action === 'insert' ? r.afterJson : r.beforeJson)!) as Row;
        of(String(row.transaction_id)).tags.set(String(row.tag_id), r.action === 'insert');
      }
    }
    return { id: `${cluster[0]!.id}-${cluster.at(-1)!.id}`, at: cluster.at(-1)!.at, txs };
  });
}

/** O que ainda dá para voltar numa operação (vazio se já foi desfeita ou mudada depois). */
function revertible(db: Db, op: Operation) {
  const ids = [...op.txs.keys()];
  const current = new Map(
    db
      .select()
      .from(t)
      .where(inArray(t.id, ids))
      .all()
      .map((r) => [r.id, r]),
  );
  const have = new Set(
    db
      .select()
      .from(transactionTags)
      .where(inArray(transactionTags.transactionId, ids))
      .all()
      .map((r) => `${r.transactionId}:${r.tagId}`),
  );
  const out: {
    id: string;
    description: string;
    amountCents: number;
    change: TxChange;
    groups: Group[];
    tags: [string, boolean][];
  }[] = [];
  for (const [id, change] of op.txs) {
    const now = current.get(id);
    if (!now || now.deletedAt) continue;
    const value: Record<Group, unknown> = {
      category: now.categoryId,
      treatment: now.treatment,
      person: now.personId,
      review: now.reviewStatus,
    };
    const groups = (Object.keys(GROUPS) as Group[]).filter((g) => {
      const key = GROUPS[g][0];
      return (
        key in change.after && change.before[key] !== change.after[key] && value[g] === change.after[key]
      );
    });
    const tagged = [...change.tags].filter(([tag, added]) => have.has(`${id}:${tag}`) === added);
    if (groups.length || tagged.length) {
      out.push({
        id,
        description: now.descriptionRaw,
        amountCents: now.amountCents,
        change,
        groups,
        tags: tagged,
      });
    }
  }
  return out;
}

export function listBulkChanges(db: Db, now = new Date()): BulkChange[] {
  const names = (table: typeof categories | typeof people | typeof tags) =>
    new Map(
      db
        .select({ id: table.id, name: table.name })
        .from(table)
        .all()
        .map((r) => [r.id, r.name]),
    );
  const cats = names(categories);
  const who = names(people);
  const tagNames = names(tags);
  const text: Record<Group, (v: unknown) => string> = {
    category: (v) => cats.get(String(v)) ?? 'Sem categoria',
    treatment: (v) => TREATMENT_LABELS[v as keyof typeof TREATMENT_LABELS] ?? String(v),
    person: (v) => who.get(String(v)) ?? 'Ninguém',
    review: (v) => (v === 'reviewed' ? 'Revisado' : 'Por revisar'),
  };
  const out: BulkChange[] = [];
  for (const op of operations(db, now).reverse()) {
    // Um lançamento só é a edição normal: a própria folha dele desfaz.
    const items = op.txs.size < 2 ? [] : revertible(db, op);
    if (!items.length) continue;
    const count = (g: Group | 'tags') =>
      items.filter((i) => (g === 'tags' ? i.tags.length : i.groups.includes(g))).length;
    out.push({
      id: op.id,
      at: op.at,
      total: items.length,
      counts: {
        category: count('category'),
        treatment: count('treatment'),
        person: count('person'),
        review: count('review'),
        tags: count('tags'),
      },
      examples: items.slice(0, 8).map((i) => ({
        description: i.description,
        amountCents: i.amountCents,
        changes: [
          ...i.groups.map((g) => ({
            field: g,
            before: text[g](i.change.before[GROUPS[g][0]]),
            after: text[g](i.change.after[GROUPS[g][0]]),
          })),
          ...i.tags.map(([tag, added]) => ({
            field: 'tags' as const,
            before: added ? '' : (tagNames.get(tag) ?? ''),
            after: added ? (tagNames.get(tag) ?? '') : '',
          })),
        ],
      })),
    });
    if (out.length === 10) break;
  }
  return out;
}

export function undoBulkChange(db: Db, id: string, now = new Date()): { changed: number } {
  const [from, to] = id.split('-').map(Number);
  const op =
    Number.isSafeInteger(from) && Number.isSafeInteger(to) ? operations(db, now, [from!, to!])[0] : null;
  const items = op ? revertible(db, op) : [];
  if (!items.length) throw notFound('alteração');
  withActor(db, UNDO_ACTOR, (tx) => {
    for (const i of items) {
      const b = i.change.before;
      tx.update(t)
        .set({
          ...(i.groups.includes('category') && {
            categoryId: b.category_id as string | null,
            categoryStatus: b.category_status as never,
            categorySource: b.category_source as never,
            categoryConfidence: b.category_confidence as number | null,
          }),
          ...(i.groups.includes('treatment') && {
            treatment: b.treatment as never,
            treatmentSource: b.treatment_source as never,
            treatmentLocked: !!b.treatment_locked,
          }),
          ...(i.groups.includes('person') && {
            personId: b.person_id as string | null,
            personSource: b.person_source as never,
          }),
          ...(i.groups.includes('review') && { reviewStatus: b.review_status as never }),
          version: sql`${t.version} + 1`,
          updatedAt: NOW,
        })
        .where(eq(t.id, i.id))
        .run();
      for (const [tagId, added] of i.tags) {
        if (added) {
          tx.delete(transactionTags)
            .where(and(eq(transactionTags.transactionId, i.id), eq(transactionTags.tagId, tagId)))
            .run();
        } else {
          tx.insert(transactionTags).values({ transactionId: i.id, tagId }).onConflictDoNothing().run();
        }
      }
    }
  });
  return { changed: items.length };
}

export function registerBulkUndo(app: FastifyInstance, getDb: () => Db, auth: preHandlerHookHandler): void {
  const opts = { preHandler: auth };
  app.get('/api/transactions/changes', opts, async () => listBulkChanges(getDb()));
  app.post<{ Params: { id: string } }>('/api/transactions/changes/:id/undo', opts, async (req) =>
    undoBulkChange(getDb(), req.params.id),
  );
}
