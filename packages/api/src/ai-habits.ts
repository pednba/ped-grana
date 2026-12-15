/**
 * Perguntas sobre hábitos (IA, opt-in). A IA olha os gastos que continuam sem categoria, agrupados por
 * estabelecimento (quantas vezes, quanto, em quantos meses), e faz até 8 perguntas objetivas sobre a sua
 * rotina. Cada resposta:
 * - entra no "Sobre mim", que vai junto (em cache) em todo lote de categorização;
 * - se a opção escolhida tem categoria, vira uma regra sua (rastreável, em Mais › Regras) para os gastos
 *   da pergunta, aplicada também ao passado (nunca por cima do que você escolheu).
 * Vai para a Anthropic o mesmo tipo de dado do lote: descrição normalizada e valores, mais as suas
 * respostas anteriores. Nada disso vai para os logs.
 */
import { nameKey, systemTreatment, ulid, type Treatment } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  aiHabitAnswerBody,
  aiProfileNoteBody,
  type AiHabitQuestion,
  type AiHabits,
  type AiProfileEntry,
} from '@ped/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { HttpError } from './errors';
import { createRule } from './rules';

const { transactions: t, settings } = schema;
const KEY = 'ai_habits';
/** Estabelecimentos mandados para a IA pensar nas perguntas (os de maior valor). */
const MAX_GROUPS = 80;
export const MAX_QUESTIONS = 8;
const SKIP = new Set<Treatment>(['transfer', 'excluded', 'investment', 'income', 'third_party']);

export function readHabits(db: Db): AiHabits {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  const v = row ? (JSON.parse(row.valueJson) as Partial<AiHabits>) : {};
  return {
    questions: v.questions ?? [],
    profile: v.profile ?? [],
    generatingSince: v.generatingSince ?? null,
    lastError: v.lastError ?? null,
    nothingToAsk: v.nothingToAsk ?? false,
    skipped: v.skipped ?? [],
  };
}

export function writeHabits(db: Db, actor: string, patch: Partial<AiHabits>): AiHabits {
  const next = { ...readHabits(db), ...patch };
  const valueJson = JSON.stringify(next);
  withActor(db, actor, (tx) =>
    tx
      .insert(settings)
      .values({ key: KEY, valueJson })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt: new Date().toISOString() } })
      .run(),
  );
  return next;
}

/** "Sobre mim" como vai no prompt do lote (vazio se não há respostas). */
export function profileText(db: Db): string {
  const p = readHabits(db).profile;
  if (!p.length) return '';
  return [
    'Sobre a pessoa (o que ela contou e as respostas dela a perguntas sobre os hábitos; use para decidir):',
    ...p.map((e) => (e.pergunta ? `- ${e.pergunta} → ${e.resposta}` : `- ${e.resposta}`)),
  ].join('\n');
}

export interface HabitGroup {
  id: string;
  descricao: string;
  vezes: number;
  total: number;
  valor_tipico: number;
  meses: number;
  primeiro: string;
  ultimo: string;
  /** Descrições originais distintas (para a regra). */
  raws: string[];
}

/**
 * Gastos sem categoria agrupados pela descrição normalizada; os de maior valor primeiro. Fica de fora o que
 * não cabe perguntar: terceiros (pelo tratamento, pela pessoa ou pelo titular do cartão) e qualquer
 * descrição que já tem lançamento de terceiro; o que tem sugestão da IA esperando na Revisão; descrições
 * que você já decidiu em outro lançamento (o lote resolve com o exemplo); e as que já foram perguntadas
 * (respondidas ou puladas).
 */
export function habitGroups(db: Db, normalize: (raw: string) => string, limit = MAX_GROUPS): HabitGroup[] {
  const thirdPeople = new Set(
    db
      .select({ id: schema.people.id })
      .from(schema.people)
      .where(eq(schema.people.role, 'third_party'))
      .all()
      .map((p) => p.id),
  );
  const thirdCards = new Set(
    db
      .select({ id: schema.cards.id, holder: schema.cards.holderPersonId })
      .from(schema.cards)
      .all()
      .filter((c) => c.holder && thirdPeople.has(c.holder))
      .map((c) => c.id),
  );
  const pendingAi = new Set(
    db
      .select({ id: schema.categorySuggestions.transactionId })
      .from(schema.categorySuggestions)
      .where(
        and(eq(schema.categorySuggestions.source, 'ai'), eq(schema.categorySuggestions.status, 'pending')),
      )
      .all()
      .map((r) => r.id),
  );
  const h = readHabits(db);
  const done = new Set([...h.profile.flatMap((e) => e.descricoes ?? []), ...(h.skipped ?? [])]);
  const all = db
    .select({
      id: t.id,
      kind: t.kind,
      treatment: t.treatment,
      descriptionRaw: t.descriptionRaw,
      amountCents: t.amountCents,
      date: t.competenceDate,
      personId: t.personId,
      cardId: t.cardId,
      categoryId: t.categoryId,
      categorySource: t.categorySource,
    })
    .from(t)
    .where(and(isNull(t.deletedAt), eq(t.direction, 'debit')))
    .all();
  const isThird = (r: (typeof all)[number]) =>
    r.treatment === 'third_party' ||
    (r.personId != null && thirdPeople.has(r.personId)) ||
    (r.personId == null && r.cardId != null && thirdCards.has(r.cardId));
  for (const r of all) {
    if (!isThird(r) && !(r.categoryId && (r.categorySource === 'user' || r.categorySource === 'rule')))
      continue;
    const d = normalize(r.descriptionRaw);
    if (d) done.add(d);
  }
  const rows = all.filter((r) => !r.categoryId && !pendingAi.has(r.id));
  const by = new Map<string, { amounts: number[]; dates: string[]; raws: Map<string, string> }>();
  for (const r of rows) {
    const treatment = systemTreatment(r.kind) ?? (r.treatment as Treatment);
    if (SKIP.has(treatment)) continue;
    const d = normalize(r.descriptionRaw);
    if (!d || done.has(d)) continue;
    const g = by.get(d) ?? { amounts: [], dates: [], raws: new Map<string, string>() };
    g.amounts.push(r.amountCents);
    g.dates.push(r.date);
    if (g.raws.size < 50 && r.descriptionRaw.trim().length <= 200)
      g.raws.set(nameKey(r.descriptionRaw), r.descriptionRaw);
    by.set(d, g);
  }
  return (
    [...by]
      .map(([descricao, g]) => {
        const sorted = [...g.amounts].sort((a, b) => a - b);
        const dates = [...g.dates].sort();
        return {
          id: '',
          descricao,
          vezes: g.amounts.length,
          total: sorted.reduce((s, v) => s + v, 0) / 100,
          valor_tipico: sorted[Math.floor(sorted.length / 2)]! / 100,
          meses: new Set(dates.map((x) => x.slice(0, 7))).size,
          primeiro: dates[0]!.slice(0, 7),
          ultimo: dates.at(-1)!.slice(0, 7),
          raws: [...g.raws.values()],
        };
      })
      // Do mais recente para o mais antigo (você organiza de trás para frente); no mesmo mês, maior valor antes.
      .sort((a, b) => b.ultimo.localeCompare(a.ultimo) || b.total - a.total)
      .slice(0, limit)
      .map((g, i) => ({ ...g, id: `g${i + 1}` }))
  );
}

export function questionsPrompt(categoryList: string, profile: AiProfileEntry[]): string {
  return [
    'Você ajuda uma pessoa no Brasil a organizar os próprios gastos. Abaixo vêm os gastos dela que ainda estão sem categoria, agrupados pela descrição como aparece na fatura ou no extrato (sem acentos, com números longos trocados por #): quantas vezes, total e valor típico em reais, em quantos meses e de quando a quando.',
    `Faça até ${MAX_QUESTIONS} perguntas curtas e objetivas sobre a rotina e os hábitos dela que, respondidas, permitam categorizar o maior valor possível desses gastos, começando pelos mais recentes. Prefira perguntas que resolvam vários gastos ou valores altos de uma vez (ex.: Pix recorrente para a mesma pessoa, assinaturas, gastos frequentes do mesmo tipo, siglas ou nomes que não dizem o que são).`,
    'Cada pergunta traz: "pergunta" (em português, tom de conversa, sem jargão), "motivo" (uma frase dizendo o que você notou nos gastos, com números), "grupos" (os ids dos gastos que a resposta resolve) e de 2 a 5 "opcoes". Cada opção tem "texto" e, quando a resposta define a categoria desses gastos, "categoria" e "subcategoria" exatamente como na lista (subcategoria vazia se nenhuma servir); quando não define (ex.: "não sei", "varia"), categoria vazia.',
    'Os gastos vêm do mais recente para o mais antigo ("ultimo" é o mês do gasto mais recente). A pessoa organiza de trás para frente: primeiro o mês atual, depois o anterior, e assim por diante. Priorize perguntas que resolvam os gastos dos meses mais recentes; dentro do mesmo mês, os de maior valor.',
    'Não pergunte o que já foi respondido. Não peça dados pessoais (documentos, senhas, endereço) nem nomes de outras pessoas.',
    '',
    'Categorias (categoria: subcategorias):',
    categoryList,
    ...(profile.length
      ? [
          '',
          'O que a pessoa já contou ou respondeu:',
          ...profile.map((e) => (e.pergunta ? `- ${e.pergunta} → ${e.resposta}` : `- ${e.resposta}`)),
        ]
      : []),
  ].join('\n');
}

export function questionsSchema(parents: string[]) {
  return {
    type: 'object',
    properties: {
      perguntas: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            pergunta: { type: 'string' },
            motivo: { type: 'string' },
            grupos: { type: 'array', items: { type: 'string' } },
            opcoes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  texto: { type: 'string' },
                  categoria: { type: 'string', enum: ['', ...parents] },
                  subcategoria: { type: 'string' },
                },
                required: ['texto', 'categoria', 'subcategoria'],
                additionalProperties: false,
              },
            },
          },
          required: ['pergunta', 'motivo', 'grupos', 'opcoes'],
          additionalProperties: false,
        },
      },
    },
    required: ['perguntas'],
    additionalProperties: false,
  };
}

const reply = z.object({
  perguntas: z
    .array(
      z.object({
        pergunta: z.string().min(1).max(300),
        motivo: z.string().max(400),
        grupos: z.array(z.string()),
        opcoes: z
          .array(
            z.object({ texto: z.string().min(1).max(120), categoria: z.string(), subcategoria: z.string() }),
          )
          .min(2)
          .max(6),
      }),
    )
    .max(20),
});

/** Valida a resposta da IA: grupos que existem, categorias da lista; o resto é descartado. */
export function parseQuestions(
  text: string,
  groups: HabitGroup[],
  resolve: (category: string, sub: string) => { categoryId: string; name: string } | null,
): AiHabitQuestion[] {
  let v: z.infer<typeof reply>;
  try {
    v = reply.parse(JSON.parse(text));
  } catch {
    return [];
  }
  const byId = new Map(groups.map((g) => [g.id, g]));
  const out: AiHabitQuestion[] = [];
  for (const q of v.perguntas) {
    const gs = [...new Set(q.grupos)].map((id) => byId.get(id)).filter((g): g is HabitGroup => !!g);
    if (!gs.length) continue;
    const opcoes = q.opcoes.map((o) => {
      const c = o.categoria ? resolve(o.categoria, o.subcategoria) : null;
      return { texto: o.texto, categoryId: c?.categoryId ?? null, categoryName: c?.name ?? null };
    });
    out.push({
      id: ulid(),
      pergunta: q.pergunta,
      motivo: q.motivo,
      opcoes,
      descricoes: gs.map((g) => g.descricao),
      raws: [...new Set(gs.flatMap((g) => g.raws))].slice(0, 50),
      count: gs.reduce((s, g) => s + g.vezes, 0),
      totalCents: Math.round(gs.reduce((s, g) => s + g.total, 0) * 100),
      createdAt: new Date().toISOString(),
    });
    if (out.length >= MAX_QUESTIONS) break;
  }
  return out;
}

/**
 * Responde: entra no "Sobre mim"; com categoria, cria a regra (retroativa: categoriza o que estava sem e
 * nunca troca o que você escolheu). Devolve quantos lançamentos mudaram.
 */
export function answerQuestion(
  db: Db,
  id: string,
  body: unknown,
): { changed: number; ruleId: string | null } {
  const v = aiHabitAnswerBody.parse(body);
  const h = readHabits(db);
  const q = h.questions.find((x) => x.id === id);
  if (!q) throw new HttpError(404, 'pergunta não encontrada');
  const opt = v.option !== undefined ? q.opcoes[v.option] : undefined;
  if (v.option !== undefined && !opt) throw new HttpError(400, 'opção inexistente');
  const resposta = opt ? opt.texto + (opt.categoryName ? ` (${opt.categoryName})` : '') : v.text!;
  let changed = 0;
  let ruleId: string | null = null;
  if (opt?.categoryId && q.raws.length) {
    const r = createRule(db, {
      name: `Resposta à IA: ${q.pergunta}`.slice(0, 80),
      conditions: { field: 'description', op: 'in', value: q.raws },
      actions: [{ type: 'set_category', categoryId: opt.categoryId }],
      applyMode: 'retroactive',
      justification: `${q.pergunta} → ${opt.texto}`.slice(0, 300),
    });
    ruleId = r.id;
    changed = r.changed;
  }
  const entry: AiProfileEntry = {
    id: ulid(),
    pergunta: q.pergunta,
    resposta,
    at: new Date().toISOString(),
    descricoes: q.descricoes,
  };
  writeHabits(db, 'user', {
    questions: h.questions.filter((x) => x.id !== id),
    profile: [...h.profile, entry],
  });
  return { changed, ruleId };
}

export function skipQuestion(db: Db, id: string): void {
  const h = readHabits(db);
  const q = h.questions.find((x) => x.id === id);
  if (!q) throw new HttpError(404, 'pergunta não encontrada');
  // Pulada não volta nas próximas rodadas.
  writeHabits(db, 'user', {
    questions: h.questions.filter((x) => x.id !== id),
    skipped: [...new Set([...(h.skipped ?? []), ...q.descricoes])].slice(-2000),
  });
}

export function removeProfileEntry(db: Db, id: string): void {
  const h = readHabits(db);
  if (!h.profile.some((x) => x.id === id)) throw new HttpError(404, 'resposta não encontrada');
  writeHabits(db, 'user', { profile: h.profile.filter((x) => x.id !== id) });
}

/** Algo que você conta para a IA sem ela perguntar (ex.: "gastos pequenos às terças são da feira"). */
export function addProfileNote(db: Db, body: unknown): void {
  const { text } = aiProfileNoteBody.parse(body);
  const h = readHabits(db);
  const entry: AiProfileEntry = { id: ulid(), pergunta: '', resposta: text, at: new Date().toISOString() };
  writeHabits(db, 'user', { profile: [...h.profile, entry] });
}
