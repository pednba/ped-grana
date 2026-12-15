/**
 * Aprendizado de categoria (marco 4.3, documento interno seções 2.8 e 10).
 *
 * Critério da sugestão, a partir da auditoria (toda troca de categoria fica no audit_log):
 * - conta as **ações suas** que puseram a categoria C em lançamentos do estabelecimento M: cada troca
 *   individual (ator `user`) é uma ação; uma troca em bloco ("todas de X", ator `user:cat:<op>`) conta uma
 *   vez só, por mais lançamentos que tenha mudado;
 * - vale trocar a categoria ou confirmar à mão uma que veio do histórico, da IA ou de regra (a categoria
 *   passa a ser "sua"); regravar a mesma escolha não conta;
 * - só valem as ações cujo lançamento **ainda** está com C escolhida por você (desfeitas ou trocadas depois
 *   não contam) e só quando a sua última escolha para M foi C e todos os lançamentos de M com categoria
 *   escolhida por você estão em C (mudou de ideia ou divide o estabelecimento ⇒ nada a sugerir);
 * - pelo menos `RULE_SUGGESTION_MIN` (2) ações; nenhuma regra ativa com `set_category` que pegue algum
 *   lançamento de M; categoria não excluída; chave não dispensada.
 *
 * A sugestão é uma regra `estabelecimento é <nome>` → `set_category` pronta para `POST /api/rules` (a
 * criação passa pela rota de regras, com a prévia e o desfazer de sempre), com o dry-run da mesma prévia do
 * editor. Dispensar grava a chave em `suggestion_dismissals` (auditada) e a sugestão não volta.
 */
import { matches, nameKey, withoutTrailingDate, type Condition } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { RULE_SUGGESTION_MIN, ruleInput, type RuleInput, type RuleSuggestion } from '@ped/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { HttpError, notFound } from './errors';
import { loadTxs, previewRule } from './rules';

const { transactions: t, merchants, categories, rules, suggestionDismissals: dismissals } = schema;

/** Prioridade das regras "do mesmo nome" (a mesma de "todas e as próximas" na troca de categoria). */
const PRIORITY = 50;
/** Sugestões calculadas por vez (cada uma faz um dry-run). */
const MAX_SUGGESTIONS = 10;
const KEY_RE = /^cat:[\w-]{1,40}:[\w-]{1,40}$/;

export const suggestionKey = (merchantId: string, categoryId: string) => `cat:${merchantId}:${categoryId}`;

interface Correction {
  auditId: number;
  txId: string;
  actor: string;
  categoryId: string;
}

/** Trocas de categoria feitas por você, da mais antiga para a mais nova. */
function corrections(db: Db): Correction[] {
  return db.$client
    .prepare(
      `SELECT id AS auditId, entity_id AS txId, actor, json_extract(after_json, '$.category_id') AS categoryId
         FROM audit_log
        WHERE entity = 'transactions' AND action = 'update'
          AND (actor = 'user' OR actor LIKE 'user:cat:%')
          AND json_extract(after_json, '$.category_source') = 'user'
          AND json_extract(after_json, '$.category_id') IS NOT NULL
          AND (json_extract(before_json, '$.category_id') IS NOT json_extract(after_json, '$.category_id')
               OR json_extract(before_json, '$.category_source') IS NOT 'user')
        ORDER BY id`,
    )
    .all() as Correction[];
}

interface Candidate {
  merchantId: string;
  categoryId: string;
  corrections: number;
}

/** Estabelecimento → representante do grupo de mesmo nome (sem a data no fim, como "PIX … 24/11"). */
function merchantGroups(db: Db): { rep: Map<string, string>; name: Map<string, string> } {
  const byKey = new Map<string, string>();
  const rep = new Map<string, string>();
  const name = new Map<string, string>();
  for (const m of db
    .select({ id: merchants.id, name: merchants.name })
    .from(merchants)
    .orderBy(merchants.id)
    .all()) {
    const k = nameKey(m.name);
    const r = byKey.get(k) ?? m.id;
    if (!byKey.has(k)) {
      byKey.set(k, m.id);
      name.set(m.id, withoutTrailingDate(m.name));
    }
    rep.set(m.id, r);
  }
  return { rep, name };
}

function candidates(db: Db, groups: ReturnType<typeof merchantGroups>, onlyMerchant?: string): Candidate[] {
  const all = corrections(db);
  if (!all.length) return [];
  const g = (id: string | null) => (id ? (groups.rep.get(id) ?? id) : null);
  const txIds = [...new Set(all.map((c) => c.txId))];
  const now = new Map<string, { merchantId: string | null; categoryId: string | null; byUser: boolean }>();
  for (let i = 0; i < txIds.length; i += 500) {
    for (const r of db
      .select({ id: t.id, merchantId: t.merchantId, categoryId: t.categoryId, source: t.categorySource })
      .from(t)
      .where(and(inArray(t.id, txIds.slice(i, i + 500)), isNull(t.deletedAt)))
      .all())
      now.set(r.id, { merchantId: g(r.merchantId), categoryId: r.categoryId, byUser: r.source === 'user' });
  }
  // Por estabelecimento: as ações na ordem e, para cada categoria, as ações que ainda valem.
  const byMerchant = new Map<
    string,
    { last: string; valid: Map<string, Set<string>>; mine: Set<string | null> }
  >();
  for (const c of all) {
    const cur = now.get(c.txId);
    if (!cur?.merchantId || (onlyMerchant && cur.merchantId !== onlyMerchant)) continue;
    const m = byMerchant.get(cur.merchantId) ?? { last: c.categoryId, valid: new Map(), mine: new Set() };
    m.last = c.categoryId;
    if (cur.byUser && cur.categoryId === c.categoryId) {
      const actions = m.valid.get(c.categoryId) ?? new Set<string>();
      actions.add(c.actor === 'user' ? `a:${c.auditId}` : c.actor);
      m.valid.set(c.categoryId, actions);
    }
    byMerchant.set(cur.merchantId, m);
  }
  const out: Candidate[] = [];
  // Categorias escolhidas por você hoje em cada estabelecimento (inclusive lançamentos fora da auditoria).
  for (const r of db
    .select({ m: t.merchantId, c: t.categoryId })
    .from(t)
    .where(and(eq(t.categorySource, 'user'), isNull(t.deletedAt)))
    .all())
    if (r.m) byMerchant.get(g(r.m)!)?.mine.add(r.c);
  for (const [merchantId, m] of byMerchant) {
    if (m.mine.size !== 1 || !m.mine.has(m.last)) continue;
    const n = m.valid.get(m.last)?.size ?? 0;
    if (n >= RULE_SUGGESTION_MIN) out.push({ merchantId, categoryId: m.last, corrections: n });
  }
  return out.sort((a, b) => b.corrections - a.corrections);
}

/** Condições das regras ativas que definem categoria. */
function categoryRuleConditions(db: Db): Condition[] {
  return db
    .select({ c: rules.conditionsJson, a: rules.actionsJson })
    .from(rules)
    .where(and(eq(rules.enabled, true), isNull(rules.deletedAt)))
    .all()
    .filter((r) => (JSON.parse(r.a) as { type: string }[]).some((x) => x.type === 'set_category'))
    .map((r) => JSON.parse(r.c) as Condition);
}

export function ruleSuggestions(db: Db, opts: { transactionId?: string } = {}): RuleSuggestion[] {
  let onlyMerchant: string | undefined;
  const groups = merchantGroups(db);
  if (opts.transactionId) {
    const tx = db.select({ m: t.merchantId }).from(t).where(eq(t.id, opts.transactionId)).get();
    if (!tx) throw notFound('lançamento');
    if (!tx.m) return [];
    onlyMerchant = groups.rep.get(tx.m) ?? tx.m;
  }
  const dismissed = new Set(
    db
      .select({ key: dismissals.key })
      .from(dismissals)
      .all()
      .map((r) => r.key),
  );
  const conds = categoryRuleConditions(db);
  const out: RuleSuggestion[] = [];
  for (const c of candidates(db, groups, onlyMerchant)) {
    if (out.length >= MAX_SUGGESTIONS) break;
    const key = suggestionKey(c.merchantId, c.categoryId);
    if (dismissed.has(key)) continue;
    const cat = db
      .select({ name: categories.name, deletedAt: categories.deletedAt })
      .from(categories)
      .where(eq(categories.id, c.categoryId))
      .get();
    const groupName = groups.name.get(c.merchantId);
    const merchant = groupName ? { name: groupName } : undefined;
    const ids = [...groups.rep].filter(([, r]) => r === c.merchantId).map(([id]) => id);
    if (!cat || cat.deletedAt || !merchant?.name) continue;
    const condition: Condition = { field: 'merchant', op: 'equals', value: merchant.name };
    const txs = loadTxs(
      db,
      db
        .select({ id: t.id })
        .from(t)
        .where(and(inArray(t.merchantId, ids), isNull(t.deletedAt)))
        .all()
        .map((r) => r.id),
    );
    // Já há regra de categoria cobrindo o estabelecimento: nada a sugerir.
    if (txs.some((l) => conds.some((cond) => matches(l.facts, cond)))) continue;
    const label = merchant.name.length > 60 ? `${merchant.name.slice(0, 59)}…` : merchant.name;
    const rule: RuleInput = {
      name: `Categoria de "${label}"`,
      priority: PRIORITY,
      enabled: true,
      conditions: condition,
      actions: [{ type: 'set_category', categoryId: c.categoryId }],
      applyMode: 'retroactive',
      justification: `Sugerida pelo app: você escolheu esta categoria ${c.corrections} vezes para o estabelecimento.`,
    };
    // Nome longo demais ou valor fora do contrato: a sugestão não serviria para POST /api/rules.
    if (!ruleInput.safeParse(rule).success) continue;
    const preview = previewRule(db, { rule });
    out.push({
      key,
      merchantId: c.merchantId,
      merchantName: merchant.name,
      categoryId: c.categoryId,
      categoryName: cat.name,
      corrections: c.corrections,
      matched: txs.filter((l) => matches(l.facts, condition)).length,
      changed: preview.changed,
      totalCents: preview.totalCents,
      rule,
    });
  }
  return out;
}

export function dismissSuggestion(db: Db, key: string): void {
  if (!KEY_RE.test(key)) throw new HttpError(400, 'sugestão inválida');
  withActor(db, 'user', (tx) => tx.insert(dismissals).values({ key }).onConflictDoNothing().run());
}

const listQuery = z.object({ transactionId: z.string().min(1).max(40).optional() });

export function registerRuleSuggestions(
  app: FastifyInstance,
  getDb: () => Db,
  auth: preHandlerHookHandler,
): void {
  const opts = { preHandler: auth };
  app.get('/api/rule-suggestions', opts, async (req) => ruleSuggestions(getDb(), listQuery.parse(req.query)));
  app.post<{ Params: { key: string } }>('/api/rule-suggestions/:key/dismiss', opts, async (req) => {
    dismissSuggestion(getDb(), req.params.key);
    return { ok: true };
  });
}
