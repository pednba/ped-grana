import { DASHBOARD_PERSON_LABELS, NO_CATEGORY, type CategoryTree } from '@ped/shared';
import { SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/field';
import { DateInput } from '@/components/ui/date-input';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';
import { extraHomeFilterCount, initialHomeFilters, periodFrom, type HomeFilters } from '@/lib/home-filters';
import { addMonths, currentMonth, monthShort, monthSpan } from '@/lib/months';

/** Último mês que o Início mostra: 12 meses depois do atual, com valores previstos. */
export const lastForecastMonth = () => addMonths(currentMonth(), 12);
import { useAccounts, useCards, useCategories } from '@/lib/queries';

type Section = 'all' | 'origins' | 'categories';
interface Origin {
  kind: 'account' | 'card';
  id: string;
  name: string;
}

function useOrigins(): Origin[] {
  const accounts = useAccounts().data ?? [];
  const cards = useCards().data ?? [];
  return [
    ...accounts.filter((a) => a.active).map((a) => ({ kind: 'account' as const, id: a.id, name: a.name })),
    ...cards
      .filter((c) => c.status !== 'cancelled')
      .map((c) => ({ kind: 'card' as const, id: c.id, name: `${c.name} •${c.last4Main}` })),
  ];
}

const pick = (f: HomeFilters, o: Origin) => (o.kind === 'account' ? f.accountIds : f.cardIds);
function toggleOrigin(f: HomeFilters, o: Origin): HomeFilters {
  const list = pick(f, o);
  const next = list.includes(o.id) ? list.filter((x) => x !== o.id) : [...list, o.id];
  return o.kind === 'account' ? { ...f, accountIds: next } : { ...f, cardIds: next };
}
function categoryName(id: string, tree: CategoryTree[]): string {
  if (id === NO_CATEGORY) return t('Sem categoria');
  for (const c of tree) {
    if (c.id === id) return c.name;
    const sub = c.children.find((s) => s.id === id);
    if (sub) return sub.name;
  }
  return t('Categoria');
}
const countLabel = (names: string[]) =>
  names.length === 0
    ? t('Todas')
    : names.length === 1
      ? names[0]!
      : t('{n} selecionadas', { n: names.length });
const periodLabel = (f: HomeFilters) =>
  f.span === 1 ? monthShort(f.month) : `${monthShort(periodFrom(f))}–${monthShort(f.month)}`;

/**
 * Barra de filtros do Início (aprovada em 04/12/2026), fixa abaixo do cabeçalho: período, Contas,
 * Categorias e o ícone da folha de filtros. Filtros ativos viram chips removíveis numa segunda linha.
 */
export function FilterBar({
  filters: f,
  onChange,
}: {
  filters: HomeFilters;
  onChange: (f: HomeFilters) => void;
}) {
  const origins = useOrigins();
  const tree = useCategories().data ?? [];
  const [open, setOpen] = useState<Section | null>(null);

  const chosenOrigins = origins.filter((o) => pick(f, o).includes(o.id));
  const cats = Object.keys(f.categories);
  const extra = extraHomeFilterCount(f);
  const box = (on: boolean) =>
    cn(
      'flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-xl border px-2.5',
      on ? 'border-brand bg-brand-bg' : 'border-line bg-panel',
    );

  const chips: { key: string; label: string; remove: () => void }[] = [
    ...(f.span !== 1
      ? [{ key: 'span', label: periodLabel(f), remove: () => onChange({ ...f, span: 1 }) }]
      : []),
    ...chosenOrigins.map((o) => ({
      key: `${o.kind}:${o.id}`,
      label: o.name,
      remove: () => onChange(toggleOrigin(f, o)),
    })),
    ...cats.map((c) => {
      const subs = f.categories[c]!;
      return {
        key: `cat:${c}`,
        label: subs.length
          ? `${categoryName(c, tree)}: ${subs.map((s) => categoryName(s, tree)).join(', ')}`
          : categoryName(c, tree),
        remove: () => {
          const next = { ...f.categories };
          delete next[c];
          onChange({ ...f, categories: next });
        },
      };
    }),
    ...(f.person !== 'holder'
      ? [
          {
            key: 'person',
            label: DASHBOARD_PERSON_LABELS[f.person],
            remove: () => onChange({ ...f, person: 'holder' }),
          },
        ]
      : []),
    ...(f.view !== 'competence'
      ? [{ key: 'view', label: t('Por fatura'), remove: () => onChange({ ...f, view: 'competence' }) }]
      : []),
  ];

  return (
    <div
      role="region"
      aria-label={t('Filtros do Início')}
      className="z-10 flex flex-col gap-1.5 border-b border-line bg-panel px-3 py-1.5 shadow-[0_2px_8px_rgba(0,0,0,0.05)]"
    >
      <div className="flex gap-1.5">
        <div className="flex shrink-0 items-center rounded-xl bg-chip">
          <button
            aria-label={t('Período anterior')}
            className="min-h-11 px-2"
            onClick={() => onChange({ ...f, month: addMonths(f.month, -f.span) })}
          >
            ‹
          </button>
          <span
            className={cn(
              'min-w-[54px] text-center font-display font-bold',
              f.span === 1 ? 'text-[13px]' : 'text-[11px]',
            )}
          >
            {periodLabel(f)}
          </span>
          <button
            aria-label={t('Próximo período')}
            className="min-h-11 px-2 disabled:opacity-30"
            disabled={f.month >= lastForecastMonth()}
            onClick={() => {
              const next = addMonths(f.month, f.span);
              onChange({ ...f, month: next > lastForecastMonth() ? lastForecastMonth() : next });
            }}
          >
            ›
          </button>
        </div>
        <button
          className={box(chosenOrigins.length > 0)}
          onClick={() => setOpen('origins')}
          aria-label={t('Contas: {value}', { value: countLabel(chosenOrigins.map((o) => o.name)) })}
        >
          <span className="text-[10px] text-muted">{t('Contas')}</span>
          <span className="w-full truncate text-left text-[13px] font-semibold">
            {countLabel(chosenOrigins.map((o) => o.name))} ▾
          </span>
        </button>
        <button
          className={box(cats.length > 0)}
          onClick={() => setOpen('categories')}
          aria-label={t('Categorias: {value}', { value: countLabel(cats.map((c) => categoryName(c, tree))) })}
        >
          <span className="text-[10px] text-muted">{t('Categorias')}</span>
          <span className="w-full truncate text-left text-[13px] font-semibold">
            {countLabel(cats.map((c) => categoryName(c, tree)))} ▾
          </span>
        </button>
        <button
          className={cn(
            'relative flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl border',
            extra ? 'border-brand bg-brand-bg' : 'border-line bg-panel',
          )}
          onClick={() => setOpen('all')}
          aria-label={extra ? t('Mais filtros ({n} ativos)', { n: extra }) : t('Mais filtros')}
        >
          <SlidersHorizontal size={18} />
          {extra > 0 && (
            <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand px-1 text-[11px] font-semibold text-on-brand">
              {extra}
            </span>
          )}
        </button>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label={t('Filtros ativos')}>
          {chips.map((c) => (
            <button
              key={c.key}
              onClick={c.remove}
              aria-label={t('Remover filtro {name}', { name: c.label })}
              className="flex min-h-8 max-w-full items-center gap-1 rounded-full bg-brand-bg px-2.5 text-[12px] text-brand"
            >
              <span className="truncate">{c.label}</span>
              <X size={13} />
            </button>
          ))}
          <button
            className="min-h-8 px-1.5 text-[12px] font-semibold text-brand"
            onClick={() => onChange(initialHomeFilters(f.month))}
          >
            {t('Limpar')}
          </button>
        </div>
      )}
      {open && (
        <FiltersSheet
          filters={f}
          onChange={onChange}
          section={open}
          origins={origins}
          tree={tree}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

type Preset = 'this' | 'prev' | '3' | '6' | '12' | 'custom';
const PRESETS: [Preset, string][] = [
  ['this', 'Este mês'],
  ['prev', 'Mês anterior'],
  ['3', '3 meses'],
  ['6', '6 meses'],
  ['12', '12 meses'],
  ['custom', 'Personalizado'],
];
function presetOf(f: HomeFilters, now: string): Preset {
  if (f.month === now && f.span === 1) return 'this';
  if (f.month === addMonths(now, -1) && f.span === 1) return 'prev';
  if (f.month === now && [3, 6, 12].includes(f.span)) return String(f.span) as Preset;
  return 'custom';
}

/** Folha de Filtros: período, pessoa, visão, contas e cartões, categorias e subcategorias. Aplica na hora. */
function FiltersSheet({
  filters: f,
  onChange,
  section,
  origins,
  tree,
  onClose,
}: {
  filters: HomeFilters;
  onChange: (f: HomeFilters) => void;
  section: Section;
  origins: Origin[];
  tree: CategoryTree[];
  onClose: () => void;
}) {
  const now = currentMonth();
  const [custom, setCustom] = useState(presetOf(f, now) === 'custom');
  const preset = custom ? 'custom' : presetOf(f, now);
  const originsRef = useRef<HTMLFieldSetElement>(null);
  const catsRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const el = section === 'origins' ? originsRef.current : section === 'categories' ? catsRef.current : null;
    el?.scrollIntoView?.({ block: 'start' });
  }, [section]);

  const setPreset = (p: Preset) => {
    setCustom(p === 'custom');
    if (p === 'this') onChange({ ...f, month: now, span: 1 });
    else if (p === 'prev') onChange({ ...f, month: addMonths(now, -1), span: 1 });
    else if (p !== 'custom') onChange({ ...f, month: now, span: Number(p) });
  };
  const setRange = (from: string, to: string) => {
    if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return;
    const span = monthSpan(from, to);
    if (span >= 1 && span <= 36) onChange({ ...f, month: to, span });
  };
  const toggleCat = (id: string) => {
    const next = { ...f.categories };
    if (id in next) delete next[id];
    else next[id] = [];
    onChange({ ...f, categories: next });
  };
  const toggleSub = (cat: string, sub: string) => {
    const subs = f.categories[cat] ?? [];
    onChange({
      ...f,
      categories: {
        ...f.categories,
        [cat]: subs.includes(sub) ? subs.filter((s) => s !== sub) : [...subs, sub],
      },
    });
  };
  const legend = 'mb-1.5 text-[13px] font-semibold';
  const chip = (on: boolean) =>
    cn('min-h-9 rounded-full px-3 text-[13px]', on ? 'bg-brand text-on-brand' : 'bg-chip');
  const subChip = (on: boolean) =>
    cn('min-h-8 rounded-full border px-2.5 text-[12px]', on ? 'border-brand bg-brand-bg' : 'border-line');

  return (
    <Sheet title={t('Filtros')} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-1.5">
          <legend className={legend}>{t('Período')}</legend>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('Período')}>
            {PRESETS.map(([p, label]) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={preset === p}
                onClick={() => setPreset(p)}
                className={chip(preset === p)}
              >
                {t(label)}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="mt-1 grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1 text-[12px] text-muted">
                <span aria-hidden="true">{t('De')}</span>
                <DateInput
                  month
                  aria-label={t('De')}
                  value={periodFrom(f)}
                  max={f.month}
                  onChange={(v) => v && setRange(v, f.month)}
                />
              </div>
              <div className="flex flex-col gap-1 text-[12px] text-muted">
                <span aria-hidden="true">{t('Até')}</span>
                <DateInput
                  month
                  aria-label={t('Até')}
                  value={f.month}
                  min={periodFrom(f)}
                  max={lastForecastMonth()}
                  onChange={(v) => v && setRange(periodFrom(f), v)}
                />
              </div>
            </div>
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-1.5">
          <legend className={legend}>{t('Pessoa')}</legend>
          <Segmented
            label={t('Pessoa')}
            value={f.person}
            options={[
              ['holder', t('Titular')],
              ['all', t('Todos')],
              ['dependent', t('Dependente')],
            ]}
            onChange={(person) => onChange({ ...f, person })}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-1.5">
          <legend className={legend}>{t('Visão')}</legend>
          <Segmented
            label={t('Visão')}
            value={f.view}
            options={[
              ['competence', t('Por mês de compra')],
              ['statement', t('Por fatura')],
            ]}
            onChange={(view) => onChange({ ...f, view })}
          />
        </fieldset>

        <fieldset ref={originsRef} className="flex flex-col gap-1.5">
          <legend className={legend}>{t('Contas e cartões')}</legend>
          {origins.length === 0 && (
            <p className="text-sm text-muted">{t('Nenhuma conta ou cartão cadastrado.')}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={!f.accountIds.length && !f.cardIds.length}
              onClick={() => onChange({ ...f, accountIds: [], cardIds: [] })}
              className={chip(!f.accountIds.length && !f.cardIds.length)}
            >
              {t('Todas')}
            </button>
            {origins.map((o) => {
              const on = pick(f, o).includes(o.id);
              return (
                <button
                  key={`${o.kind}:${o.id}`}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange(toggleOrigin(f, o))}
                  className={chip(on)}
                >
                  {o.name}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset ref={catsRef} className="flex flex-col gap-1.5">
          <legend className={legend}>{t('Categorias')}</legend>
          <p className="text-[12px] text-muted">
            {t('Sem subcategoria marcada, vale a categoria inteira. Receitas e saldo não usam categoria.')}
          </p>
          <div className="flex flex-col gap-1">
            {[...tree, { id: NO_CATEGORY, name: t('Sem categoria'), children: [] }].map((c) => {
              const on = c.id in f.categories;
              return (
                <div key={c.id} className="flex flex-col gap-1.5 border-b border-line py-1.5 last:border-0">
                  <label className="flex min-h-9 items-center gap-2.5 text-[15px]">
                    <input
                      type="checkbox"
                      className="size-[18px] accent-[var(--brand)]"
                      checked={on}
                      onChange={() => toggleCat(c.id)}
                    />
                    {c.name}
                  </label>
                  {on && c.children.length > 0 && (
                    <div
                      className="flex flex-wrap gap-1.5 pl-7"
                      role="group"
                      aria-label={t('Subcategorias de {name}', { name: c.name })}
                    >
                      {c.children.map((s) => {
                        const sOn = f.categories[c.id]!.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            aria-pressed={sOn}
                            onClick={() => toggleSub(c.id, s.id)}
                            className={subChip(sOn)}
                          >
                            {s.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>
      </div>
      <div className="sticky bottom-0 -mx-4 -mb-4 flex gap-2 border-t border-line bg-panel px-4 py-2.5">
        <Button variant="secondary" className="flex-1" onClick={() => onChange(initialHomeFilters(f.month))}>
          {t('Limpar')}
        </Button>
        <Button variant="primary" className="flex-1" onClick={onClose}>
          {t('Ver resultado')}
        </Button>
      </div>
    </Sheet>
  );
}
