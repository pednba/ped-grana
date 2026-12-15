import {
  NO_CATEGORY,
  TREATMENT_LABELS,
  type CategoryTree,
  type TX_ORIGINS,
  type TX_STATUS_FILTERS,
  type TxItem,
  type TxSort,
} from '@ped/shared';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';

export interface TxFilters {
  /** Mês de competência; null = todo o período. */
  month: string | null;
  q: string;
  categoryIds: string[];
  personIds: string[];
  cardIds: string[];
  accountIds: string[];
  treatments: string[];
  tagIds: string[];
  origin: (typeof TX_ORIGINS)[number] | null;
  /** Saídas (despesas) ou entradas (receitas). */
  direction: 'debit' | 'credit' | null;
  status: (typeof TX_STATUS_FILTERS)[number] | null;
  deleted: boolean;
  /** Inclui o que é de terceiros e reembolsável (por padrão a lista mostra só o que é seu). */
  others: boolean;
  /** Ordem da lista: data (padrão) ou valor. */
  sort: TxSort;
  /** Mostra o que vence depois de hoje (parcelas e compras na fatura); por padrão a lista para em hoje. */
  future?: boolean;
  /** Período fora do mês do calendário (ex.: ciclo das Metas); vale no lugar de `month` enquanto existir. */
  range?: { from: string; to: string; label: string } | null;
}

export const emptyFilters = (month: string | null): TxFilters => ({
  month,
  q: '',
  categoryIds: [],
  personIds: [],
  cardIds: [],
  accountIds: [],
  treatments: [],
  tagIds: [],
  origin: null,
  direction: null,
  status: null,
  deleted: false,
  others: false,
  sort: 'date',
  future: false,
});

const lastDay = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0');
};

/** Filtros → query string da API (sem cursor), em ordem estável para servir de chave de cache. */
/** Data local de hoje, AAAA-MM-DD. */
export const localToday = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/**
 * A lista para em hoje? Só quando o período escolhido inclui hoje (todo o período ou o mês atual): num mês
 * passado não há futuro, e num mês futuro escolhido de propósito esconder tudo não faria sentido.
 */
export function cutsAtToday(f: TxFilters, today = localToday()): boolean {
  if (f.future) return false;
  if (f.range) return f.range.from <= today && today <= f.range.to;
  return !f.month || (`${f.month}-01` <= today && today <= `${f.month}-${lastDay(f.month)}`);
}

export function filtersQuery(f: TxFilters, today = localToday()): string {
  const p = new URLSearchParams();
  if (f.range) {
    p.set('from', f.range.from);
    p.set('to', f.range.to);
  } else if (f.month) {
    p.set('from', `${f.month}-01`);
    p.set('to', `${f.month}-${lastDay(f.month)}`);
  }
  if (cutsAtToday(f, today)) p.set('to', today);
  if (f.q.trim()) p.set('q', f.q.trim());
  for (const k of ['categoryIds', 'personIds', 'cardIds', 'accountIds', 'treatments', 'tagIds'] as const) {
    if (f[k].length) p.set(k, f[k].join(','));
  }
  if (f.origin) p.set('origin', f.origin);
  if (f.direction) p.set('direction', f.direction);
  if (f.status) p.set('status', f.status);
  if (f.deleted) p.set('deleted', '1');
  if (f.others) p.set('others', '1');
  if (f.sort !== 'date') p.set('sort', f.sort);
  return p.toString();
}

/** Quantos filtros além de mês e busca estão ativos (contador do botão de filtros). */
export const extraFilterCount = (f: TxFilters) =>
  f.personIds.length +
  f.cardIds.length +
  f.accountIds.length +
  f.treatments.length +
  f.tagIds.length +
  (f.origin ? 1 : 0) +
  (f.status ? 1 : 0) +
  (f.others ? 1 : 0) +
  (f.deleted ? 1 : 0);

/** Árvore → opções de <select>: mãe e depois "Mãe › Filha". */
export function categoryOptions(tree: CategoryTree[]): [string, string][] {
  return tree.flatMap((c) => [
    [c.id, c.name] as [string, string],
    ...c.children.map((ch) => [ch.id, `${c.name} › ${ch.name}`] as [string, string]),
  ]);
}

export function categoryLabel(ids: string[], tree: CategoryTree[]): string {
  if (!ids.length) return t('Todas');
  if (ids.length > 1) return t('{n} selecionadas', { n: ids.length });
  if (ids[0] === NO_CATEGORY) return t('Sem categoria');
  return categoryOptions(tree).find(([id]) => id === ids[0])?.[1] ?? t('1 selecionada');
}

/**
 * Categorias agrupadas: cada mãe é um título tocável (inclui as subcategorias) e as subcategorias vêm em
 * chips logo abaixo, recuadas.
 */
export function CategoryPicker({
  tree,
  value,
  onChange,
}: {
  tree: CategoryTree[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const chip = (id: string, name: string, main = false) => {
    const on = value.includes(id);
    return (
      <button
        key={id}
        type="button"
        aria-pressed={on}
        onClick={() => toggle(id)}
        className={cn(
          'rounded-full px-3 text-[13px]',
          main ? 'min-h-9 font-semibold' : 'min-h-8',
          on ? 'bg-brand text-on-brand' : main ? 'border border-line bg-panel' : 'bg-chip',
        )}
      >
        {name}
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-3">
      <div>{chip(NO_CATEGORY, t('Sem categoria'), true)}</div>
      {tree.map((c) => (
        <section key={c.id} className="flex flex-col gap-1.5" aria-label={c.name}>
          <div className="flex items-center gap-2">
            {chip(c.id, c.name, true)}
            {c.children.length > 0 && (
              <span className="text-[11px] text-muted">{t('todas as subcategorias')}</span>
            )}
          </div>
          {c.children.length > 0 && (
            <div className="ml-3 flex flex-wrap gap-1.5 border-l-2 border-line pl-3">
              {c.children.map((ch) => chip(ch.id, ch.name))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

const TREATMENT_TONE: Record<string, 'pers' | 'dep' | 'exc' | 'rec' | 'brand'> = {
  personal: 'pers',
  dependent: 'dep',
  third_party: 'exc',
  reimbursable: 'exc',
  transfer: 'exc',
  excluded: 'exc',
  investment: 'brand',
  income: 'rec',
};
export function TreatmentBadge({ treatment }: { treatment: string }) {
  return <Badge tone={TREATMENT_TONE[treatment] ?? 'exc'}>{TREATMENT_LABELS[treatment] ?? treatment}</Badge>;
}

/** Selos de origem e status ao lado do tratamento. Cor nunca sozinha: sempre com texto. */
export function StatusBadges({ tx }: { tx: TxItem }) {
  return (
    <>
      {tx.deleted && <Badge tone="exc">{t('excluída')}</Badge>}
      {tx.origin === 'manual' && <Badge tone="brand">{t('manual')}</Badge>}
      {tx.origin === 'capture' && <Badge tone="brand">{t('capturada')}</Badge>}
      {tx.recurrenceId && <Badge tone="brand">{t('recorrente')}</Badge>}
      {tx.reviewStatus === 'pending' && <Badge tone="warn">{t('revisar')}</Badge>}
      {tx.categoryStatus === 'suggested' && <Badge tone="ai">{t('sugerida')}</Badge>}
    </>
  );
}

/** Grupo de chips de seleção múltipla (selecionado = fundo brand). */
export function Chips({
  label,
  options,
  value,
  onChange,
  single,
}: {
  label: string;
  options: readonly (readonly [string, string])[];
  value: string[];
  onChange: (v: string[]) => void;
  single?: boolean;
}) {
  if (!options.length) return null;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-[13px] font-semibold">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([id, name]) => {
          const on = value.includes(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(single ? (on ? [] : [id]) : on ? value.filter((v) => v !== id) : [...value, id])
              }
              className={cn(
                'min-h-9 rounded-full px-3 text-[13px]',
                on ? 'bg-brand text-on-brand' : 'bg-chip',
              )}
            >
              {name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** "user" → "Você", "import:…" → "Importação" etc. */
export function actorLabel(actor: string): string {
  if (actor === 'user' || actor.startsWith('user:')) return t('Você');
  if (actor === 'history') return t('Histórico');
  if (actor.startsWith('import')) return t('Importação');
  if (actor.startsWith('rule')) return t('Regra');
  if (actor.startsWith('ai')) return t('IA');
  if (actor.startsWith('mcp')) return 'Claude';
  return t('Sistema');
}

/** Rótulos em português; exibir com `fieldLabel` (traduz na hora). */
export const FIELD_LABELS: Record<string, string> = {
  category_id: 'Categoria',
  category_status: 'Status da categoria',
  category_source: 'Origem da categoria',
  treatment: 'Tratamento',
  treatment_source: 'Origem do tratamento',
  treatment_locked: 'Tratamento travado',
  person_id: 'Pessoa',
  notes: 'Observação',
  review_status: 'Revisão',
  description_raw: 'Descrição',
  amount_cents: 'Valor',
  direction: 'Sentido',
  competence_date: 'Data',
  purchase_date: 'Data da compra',
  posting_date: 'Data de lançamento',
  deleted_at: 'Exclusão',
  deleted_by: 'Excluída por',
  tag: 'Tag',
};

/** Nome do campo alterado, no idioma ativo. */
export const fieldLabel = (field: string): string => t(FIELD_LABELS[field] ?? field);
