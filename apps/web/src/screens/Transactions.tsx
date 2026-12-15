import { TREATMENT_LABELS, TX_BULK_MAX, TX_SORTS, type TxItem, type TxSort } from '@ped/shared';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { loadScreen, saveScreen } from '@/lib/screen-memory';
import { Button } from '@/components/ui/button';
import { FormError, Segmented } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import { t, tn } from '@/lib/i18n';
import { brl, dayMonth } from '@/lib/format';
import { addMonths, currentMonth, monthShort } from '@/lib/months';
import { useAccounts, useCards, useCategories, usePeople, useTags, useTransactions } from '@/lib/queries';
import { BulkSheet } from './TxForms';
import { BulkChangesSheet, BulkUndoNotice } from './BulkChanges';
import { TxSheet } from './TxSheet';
import {
  categoryLabel,
  CategoryPicker,
  Chips,
  cutsAtToday,
  emptyFilters,
  extraFilterCount,
  filtersQuery,
  StatusBadges,
  TreatmentBadge,
  type TxFilters,
} from './tx-common';

const ROW_ESTIMATE = 76;

/**
 * Filtros e busca da aba guardados: sair para outra aba, ou para outro app, e voltar mantém tudo (ver
 * `screen-memory`: sobrevive à página recarregada pelo Android). Se a categoria vinda do Início mudou nesse
 * meio tempo, só a categoria é trocada. Some ao bloquear o app.
 */
type TxMemory = { f: TxFilters; search: string; homeKey: string; homeMonth?: string };
let memory: TxMemory | null = loadScreen<TxMemory>('tx') ?? null;
export const resetTxFiltersMemory = () => {
  memory = null;
};

/**
 * Aba Transações (1.4): busca, filtros, lista virtualizada, detalhe editável, manual e lote. Abre já com o
 * filtro de categoria do Início (`homeCategoryIds`), indicado numa faixa que permite removê-lo.
 */
const spendingOnly = (ts: string[]) =>
  ts.length > 0 && ts.every((x) => x === 'personal' || x === 'dependent');

export function Transactions({
  homeCategoryIds = [],
  onClearHomeCategories,
  homeMonth,
  onMonth,
  preset,
  onPresetUsed,
  onBackToGoals,
}: {
  homeCategoryIds?: string[];
  /** Mês do Início: a aba segue quando ele muda, e trocar o mês aqui leva o Início junto. */
  homeMonth?: string;
  onMonth?: (month: string) => void;
  onClearHomeCategories?: () => void;
  /** Filtros vindos de outra tela (ex.: card de Receitas): substituem os guardados. */
  preset?: Partial<TxFilters> | null;
  onPresetUsed?: () => void;
  /** Veio do atalho das Metas: botão para voltar a elas. */
  onBackToGoals?: () => void;
} = {}) {
  const homeKey = [...homeCategoryIds].sort().join(',');
  const [f, setF] = useState<TxFilters>(() => {
    const start = homeMonth ?? currentMonth();
    // Vindo do Início (atalho ou categoria), mostra o mês inteiro, como os totais de lá.
    if (preset) return { ...emptyFilters(start), future: true, ...preset };
    if (!memory)
      return { ...emptyFilters(start), categoryIds: homeCategoryIds, future: homeCategoryIds.length > 0 };
    const kept = memory.homeKey === homeKey ? memory.f : { ...memory.f, categoryIds: homeCategoryIds };
    // O mês do Início mudou enquanto a aba estava fechada: segue o Início.
    return homeMonth && memory.homeMonth !== homeMonth ? { ...kept, month: homeMonth } : kept;
  });
  const cats = useCategories();
  const fromHome =
    homeCategoryIds.length > 0 &&
    f.categoryIds.length === homeCategoryIds.length &&
    homeCategoryIds.every((id) => f.categoryIds.includes(id));
  const [search, setSearch] = useState(() => (preset ? (preset.q ?? '') : (memory?.search ?? '')));
  useEffect(() => {
    if (preset) onPresetUsed?.();
    // Só na montagem: o preset vale uma vez.
  }, []);
  useEffect(() => {
    memory = { f, search, homeKey, homeMonth };
    saveScreen('tx', memory);
  }, [f, search, homeKey, homeMonth]);
  // Mês escolhido aqui vale também para o Início ("Tudo" não mexe no Início).
  useEffect(() => {
    if (f.month && homeMonth && f.month !== homeMonth) onMonth?.(f.month);
  }, [f.month]);
  const [sheet, setSheet] = useState<'filters' | 'categories' | 'bulk' | 'undo' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  // Mexer no mês sai do período especial (ciclo das Metas).
  const set = (patch: Partial<TxFilters>) =>
    setF((old) => ({ ...old, ...('month' in patch ? { range: null } : {}), ...patch }));

  // Busca com atraso curto para não consultar a cada tecla.
  useEffect(() => {
    const timer = setTimeout(() => setF((old) => (old.q === search ? old : { ...old, q: search })), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const qs = filtersQuery(f);
  const query = useTransactions(qs);
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const summary = query.data?.pages[0]?.summary;

  const toggle = (id: string) =>
    setSelected((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else if (next.size < TX_BULK_MAX) next.add(id);
      return next;
    });

  return (
    <div className="relative -mx-4 -my-3.5 flex h-[calc(100%+28px)] flex-col">
      <div className="flex flex-col gap-1.5 border-b border-line bg-panel px-3 py-1.5 shadow-[0_2px_8px_rgba(0,0,0,0.05)]">
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
          />
          <Input
            type="search"
            aria-label={t('Buscar lançamentos')}
            placeholder={t('Buscar descrição, estabelecimento, observação ou valor')}
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <FilterRow f={f} set={set} onSheet={setSheet} />
        <div className="flex gap-1.5">
          <div className="min-w-0 flex-1">
            <Segmented
              label={t('Tipo')}
              value={f.direction ?? 'all'}
              options={[
                ['all', t('Tudo')],
                ['debit', t('Despesas')],
                ['credit', t('Receitas')],
              ]}
              onChange={(v) => set({ direction: v === 'all' ? null : v })}
            />
          </div>
          <SortSelect f={f} set={set} />
        </div>
        <ActiveChips f={f} set={set} />
      </div>
      {f.range && (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-brand/10 px-4 py-1 text-xs">
          {onBackToGoals && (
            <button className="min-h-9 shrink-0 px-1 font-semibold text-brand" onClick={onBackToGoals}>
              ‹ {t('Metas')}
            </button>
          )}
          <span className="flex-1">
            <b>{f.range.label}</b> · {dayMonth(f.range.from)}–{dayMonth(f.range.to)}
          </span>
          <button className="min-h-9 px-1 font-semibold text-brand" onClick={() => set({ range: null })}>
            {t('Remover')}
          </button>
        </div>
      )}
      {fromHome && (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-brand/10 px-4 py-1 text-xs">
          <span>
            {t('Categoria do Início:')} <b>{categoryLabel(f.categoryIds, cats.data ?? [])}</b>
          </span>
          <button
            className="min-h-9 px-1 font-semibold text-brand"
            onClick={() => {
              set({ categoryIds: [] });
              onClearHomeCategories?.();
            }}
          >
            {t('Remover')}
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-4 py-2 text-xs text-muted">
        <span aria-live="polite">
          {summary &&
            [
              cutsAtToday(f) ? t('até hoje') : '',
              tn(summary.count, '{n} lançamento', '{n} lançamentos'),
              t('saídas {v}', { v: brl(summary.debitCents) }),
              summary.creditCents ? t('entradas {v}', { v: brl(summary.creditCents) }) : '',
              // Compondo uma despesa (como no Início): estornos abatem, o líquido é o valor do gráfico.
              summary.creditCents && !f.direction && spendingOnly(f.treatments)
                ? t('líquido {v}', { v: brl(summary.debitCents - summary.creditCents) })
                : '',
            ]
              .filter(Boolean)
              .join(' · ')}
        </span>
        <span className="flex shrink-0 items-center">
          {(cutsAtToday(f) || cutsAtToday({ ...f, future: false })) && (
            <button
              className="min-h-9 px-1 font-semibold text-brand"
              aria-pressed={!!f.future}
              onClick={() => set({ future: !f.future })}
            >
              {f.future ? t('Esconder futuros') : t('Mostrar futuros')}
            </button>
          )}
          <button
            className="min-h-9 px-1 font-semibold text-brand"
            onClick={() => setSelected(selected ? null : new Set())}
          >
            {selected ? t('Cancelar') : t('Selecionar')}
          </button>
        </span>
      </div>

      <BulkUndoNotice onOpen={() => setSheet('undo')} />
      <FormError message={query.error?.message} />
      <TxList
        items={items}
        loading={query.isLoading}
        hasMore={!!query.hasNextPage}
        fetchMore={() => !query.isFetchingNextPage && void query.fetchNextPage()}
        selected={selected}
        onRow={(tx) => (selected ? toggle(tx.id) : setOpenId(tx.id))}
      />

      {selected ? (
        <div className="flex items-center justify-between gap-2 border-t border-line bg-panel px-4 py-2">
          <button
            className="min-h-11 text-[13px] font-semibold text-brand"
            onClick={() =>
              setSelected(
                new Set(
                  items
                    .filter((i) => !i.deleted)
                    .slice(0, TX_BULK_MAX)
                    .map((i) => i.id),
                ),
              )
            }
          >
            {t('Selecionar carregadas')}
          </button>
          <button className="min-h-11 text-[13px] font-semibold text-brand" onClick={() => setSheet('undo')}>
            {t('Desfazer…')}
          </button>
          <Button variant="primary" disabled={!selected.size} onClick={() => setSheet('bulk')}>
            {t('Alterar {n}', { n: selected.size })}
          </Button>
        </div>
      ) : null}

      {sheet === 'filters' && <FiltersSheet f={f} set={set} onClose={() => setSheet(null)} />}
      {sheet === 'undo' && <BulkChangesSheet onClose={() => setSheet(null)} />}
      {sheet === 'categories' && <CategoriesSheet f={f} set={set} onClose={() => setSheet(null)} />}
      {sheet === 'bulk' && selected && (
        <BulkSheet
          ids={[...selected]}
          onClose={(done) => {
            setSheet(null);
            if (done) setSelected(null);
          }}
        />
      )}
      {openId && <TxSheet id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function FilterRow({
  f,
  set,
  onSheet,
}: {
  f: TxFilters;
  set: (p: Partial<TxFilters>) => void;
  onSheet: (s: 'filters' | 'categories') => void;
}) {
  const cats = useCategories();
  const extra = extraFilterCount(f);
  const box = (on: boolean) =>
    cn(
      'flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-xl border px-2.5 text-left',
      on ? 'border-brand bg-brand-bg' : 'border-line bg-panel',
    );
  return (
    <div className="flex gap-1.5">
      <div className="flex shrink-0 items-center rounded-xl bg-chip">
        <button
          aria-label={t('Mês anterior')}
          className="min-h-11 px-2"
          onClick={() => set({ month: addMonths(f.month ?? currentMonth(), -1) })}
        >
          ‹
        </button>
        <button
          aria-label={f.month ? t('Mês: {m}', { m: monthShort(f.month) }) : t('Todo o período')}
          className="min-w-[54px] text-center font-display text-[13px] font-bold"
          onClick={() => set({ month: f.month ? null : currentMonth() })}
        >
          {f.month ? monthShort(f.month) : t('Tudo')}
        </button>
        <button
          aria-label={t('Próximo mês')}
          className="min-h-11 px-2"
          onClick={() => set({ month: addMonths(f.month ?? currentMonth(), 1) })}
        >
          ›
        </button>
      </div>
      <button
        className={box(f.categoryIds.length > 0)}
        aria-label={t('Categorias: {c}', { c: categoryLabel(f.categoryIds, cats.data ?? []) })}
        onClick={() => onSheet('categories')}
      >
        <span className="text-[10px] text-muted">{t('Categorias')}</span>
        <span className="max-w-full truncate text-[13px] font-semibold">
          {categoryLabel(f.categoryIds, cats.data ?? [])} ▾
        </span>
      </button>
      <button
        className={cn(
          'relative flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl border',
          extra ? 'border-brand bg-brand-bg' : 'border-line bg-panel',
        )}
        aria-label={extra ? t('Mais filtros ({n} ativos)', { n: extra }) : t('Mais filtros')}
        onClick={() => onSheet('filters')}
      >
        <SlidersHorizontal size={18} />
        {extra > 0 && (
          <span className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-gold text-[11px] font-bold text-black">
            {extra}
          </span>
        )}
      </button>
    </div>
  );
}

/** Em português; traduzidos na hora de exibir. */
const SORT_LABELS: Record<TxSort, string> = {
  date: 'Data',
  amount_desc: 'Maior valor',
  amount_asc: 'Menor valor',
};

/** Ordem da lista: data (padrão) ou valor, do maior ou do menor. */
function SortSelect({ f, set }: { f: TxFilters; set: (p: Partial<TxFilters>) => void }) {
  return (
    <select
      aria-label={t('Ordenar por')}
      className={cn(
        'min-h-11 shrink-0 rounded-xl border px-2 text-[13px]',
        f.sort === 'date' ? 'border-line bg-panel' : 'border-brand bg-brand-bg font-semibold',
      )}
      value={f.sort}
      onChange={(e) => set({ sort: e.target.value as TxSort })}
    >
      {TX_SORTS.map((k) => (
        <option key={k} value={k}>
          {t(SORT_LABELS[k])}
        </option>
      ))}
    </select>
  );
}

/** Filtros ativos como chips brandBg com × (DESIGN.md). */
function ActiveChips({ f, set }: { f: TxFilters; set: (p: Partial<TxFilters>) => void }) {
  const people = usePeople();
  const cards = useCards();
  const accounts = useAccounts();
  const tags = useTags();
  const name = (list: { id: string; name: string }[] | undefined, id: string) =>
    list?.find((x) => x.id === id)?.name ?? '…';
  const chips: [string, () => void][] = [
    ...f.personIds.map(
      (id) =>
        [name(people.data, id), () => set({ personIds: f.personIds.filter((x) => x !== id) })] as [
          string,
          () => void,
        ],
    ),
    ...f.cardIds.map(
      (id) =>
        [name(cards.data, id), () => set({ cardIds: f.cardIds.filter((x) => x !== id) })] as [
          string,
          () => void,
        ],
    ),
    ...f.accountIds.map(
      (id) =>
        [name(accounts.data, id), () => set({ accountIds: f.accountIds.filter((x) => x !== id) })] as [
          string,
          () => void,
        ],
    ),
    ...f.treatments.map(
      (k) =>
        [TREATMENT_LABELS[k] ?? k, () => set({ treatments: f.treatments.filter((x) => x !== k) })] as [
          string,
          () => void,
        ],
    ),
    ...f.tagIds.map(
      (id) =>
        [`#${name(tags.data, id)}`, () => set({ tagIds: f.tagIds.filter((x) => x !== id) })] as [
          string,
          () => void,
        ],
    ),
  ];
  if (f.origin) chips.push([t(ORIGIN_LABELS[f.origin]), () => set({ origin: null })]);
  if (f.status) chips.push([t(STATUS_LABELS[f.status]), () => set({ status: null })]);
  if (f.deleted) chips.push([t('Excluídas'), () => set({ deleted: false })]);
  if (f.others) chips.push([t('Com terceiros'), () => set({ others: false })]);
  if (!chips.length) return null;
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-0.5">
      {chips.map(([label, remove], i) => (
        <button
          key={i}
          onClick={remove}
          aria-label={t('Remover filtro {f}', { f: label })}
          className="flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-brand-bg px-2.5 text-[12px] font-semibold text-brand"
        >
          {label} <X size={12} />
        </button>
      ))}
    </div>
  );
}

/** Rótulos em português (traduzidos na hora de exibir, como os de status). */
const ORIGIN_LABELS = { import: 'Importadas', capture: 'Capturadas', manual: 'Manuais' } as const;
const STATUS_LABELS = {
  pending_review: 'A revisar',
  uncategorized: 'Sem categoria',
  suggested: 'Categoria sugerida',
} as const;

function TxList({
  items,
  loading,
  hasMore,
  fetchMore,
  selected,
  onRow,
}: {
  items: TxItem[];
  loading: boolean;
  hasMore: boolean;
  fetchMore: () => void;
  selected: Set<string> | null;
  onRow: (tx: TxItem) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 8,
  });
  const virtual = v.getVirtualItems();
  const last = virtual.at(-1)?.index ?? -1;
  useEffect(() => {
    if (hasMore && last >= items.length - 15) fetchMore();
  }, [hasMore, last, items.length, fetchMore]);

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label={t('Lançamentos')}>
      {!loading && items.length === 0 && (
        <p className="px-4 py-6 text-center text-sm text-muted">
          {t('Nenhum lançamento com estes filtros.')}
        </p>
      )}
      <div className="relative w-full" style={{ height: v.getTotalSize() }}>
        {virtual.map((row) => {
          const tx = items[row.index]!;
          return (
            <div
              key={tx.id}
              data-index={row.index}
              ref={v.measureElement}
              role="listitem"
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${row.start}px)` }}
            >
              <TxRow
                tx={tx}
                selected={selected?.has(tx.id)}
                selecting={!!selected}
                onClick={() => onRow(tx)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Linha de transação (DESIGN.md): descrição, data · origem, selo de tratamento + categoria, valor à direita. */
function TxRow({
  tx,
  selected,
  selecting,
  onClick,
}: {
  tx: TxItem;
  selected?: boolean;
  selecting: boolean;
  onClick: () => void;
}) {
  const where = tx.cardName
    ? `${tx.cardName}${tx.plasticLast4 ? ` ·${tx.plasticLast4}` : ''}`
    : tx.accountName;
  return (
    <button
      onClick={onClick}
      aria-pressed={selecting ? !!selected : undefined}
      className={cn(
        'flex w-full items-start gap-3 border-b border-line px-4 py-2.5 text-left',
        selected && 'bg-brand-bg',
        tx.deleted && 'opacity-60',
      )}
    >
      {selecting && (
        <span
          aria-hidden
          className={cn(
            'mt-1 flex size-5 shrink-0 items-center justify-center rounded-md border',
            selected ? 'border-brand bg-brand text-on-brand' : 'border-line',
          )}
        >
          {selected && '✓'}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('truncate text-[15px]', tx.deleted && 'line-through')}>{tx.description}</span>
        <span className="truncate text-xs text-muted">
          {dayMonth(tx.date)}
          {tx.installment && ` · ${tx.installment}`}
          {where && ` · ${where}`}
          {tx.personName && ` · ${tx.personName}`}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          <TreatmentBadge treatment={tx.treatment} />
          <StatusBadges tx={tx} />
          <span className="truncate text-xs text-muted">{tx.categoryName ?? t('Sem categoria')}</span>
        </span>
      </span>
      <span
        className={cn(
          'shrink-0 text-[15px] font-semibold tabular-nums',
          tx.direction === 'credit' && 'text-rec',
        )}
      >
        {tx.direction === 'credit' ? '+ ' : ''}
        {brl(tx.amountCents)}
      </span>
    </button>
  );
}

function FiltersSheet({
  f,
  set,
  onClose,
}: {
  f: TxFilters;
  set: (p: Partial<TxFilters>) => void;
  onClose: () => void;
}) {
  const people = usePeople();
  const cards = useCards();
  const accounts = useAccounts();
  const tags = useTags();
  const opts = (list?: { id: string; name: string }[]) => (list ?? []).map((x) => [x.id, x.name] as const);
  return (
    <Sheet title={t('Filtros')} onClose={onClose}>
      <Segmented
        label={t('Período')}
        value={f.month ? 'month' : 'all'}
        options={[
          ['month', f.month ? t('Mês ({m})', { m: monthShort(f.month) }) : t('Mês')],
          ['all', t('Todo o período')],
        ]}
        onChange={(v) => set({ month: v === 'month' ? (f.month ?? currentMonth()) : null })}
      />
      <Chips
        label={t('Pessoa')}
        options={opts(people.data)}
        value={f.personIds}
        onChange={(personIds) => set({ personIds })}
      />
      <Chips
        label={t('Cartão')}
        options={opts(cards.data)}
        value={f.cardIds}
        onChange={(cardIds) => set({ cardIds })}
      />
      <Chips
        label={t('Conta')}
        options={opts(accounts.data)}
        value={f.accountIds}
        onChange={(accountIds) => set({ accountIds })}
      />
      <Chips
        label={t('Tratamento')}
        options={Object.entries(TREATMENT_LABELS)}
        value={f.treatments}
        onChange={(treatments) => set({ treatments })}
      />
      <Chips
        label={t('Tags')}
        options={opts(tags.data)}
        value={f.tagIds}
        onChange={(tagIds) => set({ tagIds })}
      />
      <Chips
        label={t('Origem')}
        single
        options={Object.entries(ORIGIN_LABELS).map(([k, v]) => [k, t(v)] as const)}
        value={f.origin ? [f.origin] : []}
        onChange={([o]) => set({ origin: (o as TxFilters['origin']) ?? null })}
      />
      <Chips
        label={t('Status')}
        single
        options={Object.entries(STATUS_LABELS).map(([k, v]) => [k, t(v)] as const)}
        value={f.status ? [f.status] : []}
        onChange={([s]) => set({ status: (s as TxFilters['status']) ?? null })}
      />
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={f.deleted} onChange={(e) => set({ deleted: e.target.checked })} />
        {t('Mostrar só as excluídas (para restaurar)')}
      </label>
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={f.others} onChange={(e) => set({ others: e.target.checked })} />
        {t('Incluir o que é de terceiros e reembolsável')}
      </label>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => set({ ...emptyFilters(f.month), q: f.q })}>
          {t('Limpar')}
        </Button>
        <Button className="flex-1" variant="primary" onClick={onClose}>
          {t('Pronto')}
        </Button>
      </div>
    </Sheet>
  );
}

function CategoriesSheet({
  f,
  set,
  onClose,
}: {
  f: TxFilters;
  set: (p: Partial<TxFilters>) => void;
  onClose: () => void;
}) {
  const cats = useCategories();
  return (
    <Sheet title={t('Categorias')} onClose={onClose}>
      <p className="text-xs text-muted">
        {t('Escolha uma ou mais. A categoria-mãe inclui as subcategorias.')}
      </p>
      <CategoryPicker
        tree={cats.data ?? []}
        value={f.categoryIds}
        onChange={(categoryIds) => set({ categoryIds })}
      />
      <div className="flex gap-2">
        <Button className="flex-1" onClick={() => set({ categoryIds: [] })}>
          {t('Todas')}
        </Button>
        <Button className="flex-1" variant="primary" onClick={onClose}>
          {t('Pronto')}
        </Button>
      </div>
    </Sheet>
  );
}
