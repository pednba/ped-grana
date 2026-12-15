/**
 * Pessoa e tratamento dos lançamentos de cartão a partir do plástico (2.4.1): o que foi comprado no
 * adicional de um terceiro é Terceiro; de um dependente, Dependente. Corrige o que entrou antes de o
 * plástico ter dono (ex.: adicional importado sem a pessoa cadastrada) e acompanha quando o usuário liga
 * o plástico a alguém ou muda o papel da pessoa. Adicional ainda sem dono conta como Terceiro.
 * Só mexe no que está como o importador deixou (origem padrão, sem trava); roda pelo ator `system`.
 */
import { schema, withActor, type Db } from '@ped/db';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

const { transactions: t, cardPlastics: cp, people: p } = schema;
const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
/** Tratamentos que vêm só da pessoa; os demais (transferência, receita…) ficam como estão. */
const BY_PERSON = ['personal', 'dependent', 'third_party'] as const;
type ByPerson = (typeof BY_PERSON)[number];

export function plasticTreatment(role: string | null | undefined, plasticKind: string): ByPerson {
  if (role === 'dependent') return 'dependent';
  if (role === 'third_party') return 'third_party';
  if (!role && plasticKind === 'additional') return 'third_party';
  return 'personal';
}

export function applyPlasticPeople(db: Db, plasticIds?: string[]): number {
  const rows = db
    .select({
      id: t.id,
      personId: t.personId,
      personSource: t.personSource,
      treatment: t.treatment,
      treatmentSource: t.treatmentSource,
      treatmentLocked: t.treatmentLocked,
      plasticPerson: cp.personId,
      plasticKind: cp.kind,
      role: p.role,
    })
    .from(t)
    .innerJoin(cp, eq(cp.id, t.plasticId))
    .leftJoin(p, eq(p.id, cp.personId))
    .where(
      and(
        isNull(t.deletedAt),
        isNotNull(t.plasticId),
        inArray(t.treatment, [...BY_PERSON]),
        plasticIds ? inArray(t.plasticId, plasticIds) : undefined,
      ),
    )
    .all();
  let changed = 0;
  withActor(db, 'system', (tx) => {
    for (const r of rows) {
      const set: { personId?: string | null; treatment?: ByPerson } = {};
      if (r.personSource === 'default' && r.plasticPerson && r.personId !== r.plasticPerson)
        set.personId = r.plasticPerson;
      const want = plasticTreatment(r.role, r.plasticKind);
      if (r.treatmentSource === 'default' && !r.treatmentLocked && r.treatment !== want) set.treatment = want;
      if (!Object.keys(set).length) continue;
      tx.update(t)
        .set({ ...set, version: sql`${t.version} + 1`, updatedAt: NOW })
        .where(eq(t.id, r.id))
        .run();
      changed++;
    }
  });
  return changed;
}

/** Plásticos de uma pessoa (para reaplicar quando o papel dela muda). */
export function plasticsOf(db: Db, personId: string): string[] {
  return db
    .select({ id: cp.id })
    .from(cp)
    .where(eq(cp.personId, personId))
    .all()
    .map((r) => r.id);
}
