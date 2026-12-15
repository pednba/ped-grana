/**
 * Metas: limite de despesa (total ou de categorias) e alvo de receita por ciclo, alinhado ao fechamento das
 * faturas. Alerta de tendência crítica (laranja), um ajuste por ciclo, histórico de batimento e sugestões do
 * fechamento para aceitar ou recusar.
 */
import {
  GOAL_KIND_LABELS,
  type CategoryTree,
  type GoalCycle,
  type GoalItem,
  type GoalKind,
  type GoalRecentCycle,
  type GoalState,
  type GoalsOverview,
  type GoalSuggestion,
} from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, ChevronDown, ChevronRight, List, Plus, Settings2, X } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FormError, Segmented } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl, dayMonth, moneyText, parseMoney } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { monthShort } from '@/lib/months';
import { K, useCategories } from '@/lib/queries';
import { useSave } from '@/lib/save';
import type { TxFilters } from './tx-common';

export const GOALS_KEY = ['goals'];
const KEYS = [GOALS_KEY, K.notifications];
export const useGoals = () =>
  useQuery({ queryKey: GOALS_KEY, queryFn: () => api<GoalsOverview>('/api/goals') });

export const STATE: Record<
  GoalState,
  { label: string; tone: 'brand' | 'warn' | 'crit' | 'desp' | 'rec'; bar: string; text: string }
> = {
  ok: { label: 'No ritmo', tone: 'brand', bar: 'bg-brand', text: 'text-brand' },
  attention: { label: 'Atenção', tone: 'warn', bar: 'bg-warn', text: 'text-warn' },
  critical: { label: 'Crítico', tone: 'crit', bar: 'bg-crit', text: 'text-crit' },
  over: { label: 'Estourou', tone: 'desp', bar: 'bg-desp', text: 'text-desp' },
  met: { label: 'Atingida', tone: 'rec', bar: 'bg-rec', text: 'text-rec' },
};
const incomeState = (g: GoalItem) => (g.state === 'met' ? STATE.met : { ...STATE.ok, label: 'Em andamento' });
export const stateOf = (g: GoalItem) => (g.kind === 'income' ? incomeState(g) : STATE[g.state]);

/**
 * Sinaleira do ícone de Metas na barra de baixo: a cor do pior estado entre as metas de gasto (estourou,
 * crítico ou atenção) e quantas estão assim; nada quando todas estão no ritmo.
 */
export function GoalsSignal() {
  // Fica sempre na tela: confere de minuto em minuto (e ao abrir Metas, que divide a mesma consulta).
  const q = useQuery({
    queryKey: GOALS_KEY,
    queryFn: () => api<GoalsOverview>('/api/goals'),
    refetchInterval: 60_000,
  });
  const goals = q.data?.goals ?? [];
  const spend = goals.filter((g) => g.kind !== 'income');
  const worst = (['over', 'critical', 'attention'] as const).find((s) => spend.some((g) => g.state === s));
  if (!worst) return null;
  const n = spend.filter(
    (g) => g.state === 'over' || g.state === 'critical' || g.state === 'attention',
  ).length;
  const over = spend.filter((g) => g.state === 'over').length;
  const label = [
    over && tn(over, '{n} meta estourou', '{n} metas estouraram'),
    n - over && tn(n - over, '{n} meta em atenção', '{n} metas em atenção'),
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        'absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-panel ring-2 ring-panel',
        STATE[worst].bar,
      )}
    >
      {n}
    </span>
  );
}

/**
 * Lançamentos do ciclo (o mesmo período e o mesmo recorte do realizado das metas: titular, despesas pessoais
 * com estornos abatendo, ou as receitas); com uma meta, só o que ela soma.
 */
export function cyclePreset(cycle: GoalCycle, g?: GoalItem): Partial<TxFilters> {
  const range = {
    from: cycle.from,
    to: cycle.to,
    label: g
      ? t('{name} · ciclo de {m}', { name: g.name, m: monthShort(cycle.month) })
      : t('Ciclo de {m}', { m: monthShort(cycle.month) }),
  };
  const base = { month: cycle.month, range, future: true, categoryIds: [] as string[], q: '' };
  if (g?.kind === 'income') return { ...base, direction: 'credit', treatments: ['income'] };
  return {
    ...base,
    treatments: ['personal'],
    ...(g ? { sort: 'amount_desc' as const } : {}),
    ...(g?.kind === 'category' ? { categoryIds: g.categoryIds } : {}),
  };
}

export function Goals({
  onOpenTransactions,
  initialOpen = null,
}: {
  /** `goalId`: a meta aberta, para reabri-la ao voltar dos lançamentos. */
  onOpenTransactions?: (p: Partial<TxFilters>, goalId?: string) => void;
  initialOpen?: string | null;
} = {}) {
  const q = useGoals();
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [settings, setSettings] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const d = q.data;
  if (q.isLoading) return <p className="text-sm text-muted">{t('Carregando…')}</p>;
  if (!d) return <FormError message={q.error?.message} />;
  const left = d.cycle.days - d.cycle.elapsed;
  const alerts = d.goals.filter((g) => g.state === 'critical' || g.state === 'over');
  const count = (s: GoalState) => d.goals.filter((g) => g.kind !== 'income' && g.state === s).length;
  const current = d.goals.find((g) => g.id === open);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col">
          <h1 className="font-display text-xl font-extrabold">{t('Metas')}</h1>
          <span className="text-xs text-muted">
            {t('Ciclo de {m}: {a} a {b}', {
              m: monthShort(d.cycle.month),
              a: dayMonth(d.cycle.from),
              b: dayMonth(d.cycle.to),
            })}
            {' · '}
            {left ? tn(left, 'fecha em {n} dia', 'fecha em {n} dias') : t('fecha hoje')}
          </span>
        </div>
        <div className="flex items-center">
          {onOpenTransactions && (
            <button
              aria-label={t('Ver lançamentos do ciclo')}
              title={t('Ver lançamentos do ciclo')}
              onClick={() => onOpenTransactions(cyclePreset(d.cycle))}
              className="flex min-h-11 w-11 items-center justify-center text-muted"
            >
              <List size={20} />
            </button>
          )}
          <button
            aria-label={t('Dia de fechamento')}
            title={t('Dia de fechamento')}
            onClick={() => setSettings(true)}
            className="flex min-h-11 w-11 items-center justify-center text-muted"
          >
            <Settings2 size={20} />
          </button>
        </div>
      </div>

      {!!alerts.length && (
        <Card className="flex-row items-start gap-2 border-crit">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-crit" />
          <div className="flex flex-col text-sm">
            <span className="font-semibold text-crit">
              {tn(alerts.length, '{n} meta em tendência crítica', '{n} metas em tendência crítica')}
            </span>
            <span className="text-xs text-muted">
              {alerts
                .map((g) =>
                  g.state === 'over'
                    ? t('{name} já passou do limite', { name: g.name })
                    : t('{name}: {p}% usado com {d}% do ciclo', {
                        name: g.name,
                        p: Math.round((g.actualCents / g.targetCents) * 100),
                        d: Math.round((d.cycle.elapsed / d.cycle.days) * 100),
                      }),
                )
                .join(' · ')}
            </span>
          </div>
        </Card>
      )}

      {!!d.goals.length && (
        <div className="grid grid-cols-4 gap-1.5 text-center">
          {(['ok', 'attention', 'critical', 'over'] as const).map((s) => (
            <div key={s} className="flex flex-col rounded-xl bg-chip py-1.5">
              <span className={cn('font-display text-lg font-extrabold tabular-nums', STATE[s].text)}>
                {count(s)}
              </span>
              <span className="text-[11px] text-muted">{t(STATE[s].label)}</span>
            </div>
          ))}
        </div>
      )}

      {!!d.suggestions.length && <Suggestions items={d.suggestions} />}

      {!d.goals.length && (
        <Card>
          <p className="text-sm text-muted">
            {t(
              'Defina um limite de despesa (total ou por categoria) ou um alvo de receita para cada ciclo. O ciclo acompanha o fechamento das faturas, e você é avisado quando o gasto anda rápido demais.',
            )}
          </p>
        </Card>
      )}

      {d.goals.map((g) => (
        <GoalCard key={g.id} g={g} elapsed={d.cycle.elapsed / d.cycle.days} onOpen={() => setOpen(g.id)} />
      ))}

      <Button variant="primary" onClick={() => setCreating(true)}>
        <Plus size={18} /> {t('Nova meta')}
      </Button>

      {d.lastClosed && (
        <Card className="gap-0.5">
          <span className="text-xs text-muted">
            {t('Fechamento de {m}', { m: monthShort(d.lastClosed.month) })}
          </span>
          <span className="text-sm font-semibold">
            {t('{a} de {b} metas batidas', { a: d.lastClosed.met, b: d.lastClosed.total })}
          </span>
        </Card>
      )}

      {!!d.archived.length && (
        <section className="flex flex-col gap-2">
          <button
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
            className="flex min-h-11 items-center gap-1 text-left text-xs font-semibold text-muted uppercase"
          >
            {showArchived ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            {t('Arquivadas ({n})', { n: d.archived.length })}
          </button>
          {showArchived && (
            <Card className="gap-0 p-0">
              {d.archived.map((a) => (
                <ArchivedRow key={a.id} id={a.id} name={a.name} version={a.version} />
              ))}
            </Card>
          )}
        </section>
      )}

      {creating && <NewGoalSheet recent={d.recent} onClose={() => setCreating(false)} />}
      {current && (
        <GoalSheet
          g={current}
          onClose={() => setOpen(null)}
          onTransactions={
            onOpenTransactions && (() => onOpenTransactions(cyclePreset(d.cycle, current), current.id))
          }
        />
      )}
      {settings && <SettingsSheet d={d} onClose={() => setSettings(false)} />}
    </div>
  );
}

function Bar({ g, elapsed }: { g: GoalItem; elapsed: number }) {
  const pct = Math.min(100, (g.actualCents / Math.max(g.targetCents, 1)) * 100);
  return (
    <div className="relative h-2 rounded-full bg-chip">
      <div className={cn('h-2 rounded-full', stateOf(g).bar)} style={{ width: `${pct}%` }} />
      {g.kind !== 'income' && (
        <div
          className="absolute -top-1 h-4 w-0.5 rounded bg-fg/60"
          style={{ left: `${Math.min(100, elapsed * 100)}%` }}
          title={t('Ritmo ideal')}
        />
      )}
    </div>
  );
}

function GoalCard({ g, elapsed, onOpen }: { g: GoalItem; elapsed: number; onOpen: () => void }) {
  const s = stateOf(g);
  const income = g.kind === 'income';
  const rest = g.targetCents - g.actualCents;
  return (
    <button onClick={onOpen} className="text-left">
      <Card className={cn(g.state === 'critical' && 'border-crit', g.state === 'over' && 'border-desp')}>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold">{g.name}</span>
          <Badge tone={s.tone}>{t(s.label)}</Badge>
        </div>
        <div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
          <span className="font-semibold">{brl(g.actualCents)}</span>
          <span className="text-xs text-muted">
            {t('de {v}', { v: brl(g.targetCents) })}
            {g.adjusted && ` · ${t('ajustada')}`}
          </span>
        </div>
        <Bar g={g} elapsed={elapsed} />
        <span className="text-xs text-muted">
          {income
            ? rest > 0
              ? t('Faltam {v} para o alvo', { v: brl(rest) })
              : t('Alvo atingido')
            : rest >= 0
              ? t('Restam {v} · no ritmo atual, fecha em {p}', { v: brl(rest), p: brl(g.projectedCents) })
              : t('Passou {v} do limite', { v: brl(-rest) })}
        </span>
      </Card>
    </button>
  );
}

function Suggestions({ items }: { items: GoalSuggestion[] }) {
  const save = useSave(KEYS);
  return (
    <section className="flex flex-col gap-2" aria-label={t('Sugestões')}>
      <span className="text-xs font-semibold text-muted uppercase">
        {t('Sugestões do fechamento de {m}', { m: monthShort(items[0]!.month) })}
      </span>
      {items.map((s) => (
        <Card key={s.id} className="gap-1.5">
          <div className="flex items-start justify-between gap-2">
            <span className="text-sm font-semibold">{s.title}</span>
            {s.source === 'ai' && <Badge tone="ai">{t('IA')}</Badge>}
          </div>
          {s.detail && <span className="text-xs text-muted">{s.detail}</span>}
          <div className="flex gap-2">
            <Button
              variant="primary"
              className="flex-1"
              disabled={save.pending}
              onClick={() => save.run('POST', `/api/goals/suggestions/${s.id}`, { action: 'accept' })}
            >
              <Check size={16} /> {t('Aceitar')}
            </Button>
            <Button
              className="flex-1"
              disabled={save.pending}
              onClick={() => save.run('POST', `/api/goals/suggestions/${s.id}`, { action: 'reject' })}
            >
              <X size={16} /> {t('Agora não')}
            </Button>
          </div>
        </Card>
      ))}
      <FormError message={save.error} />
    </section>
  );
}

function ArchivedRow({ id, name, version }: { id: string; name: string; version: number }) {
  const save = useSave(KEYS);
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2 last:border-0">
      <span className="text-sm text-muted">{name}</span>
      <Button
        disabled={save.pending}
        onClick={() => save.run('PATCH', `/api/goals/${id}`, { version, action: 'restore' })}
      >
        {t('Reativar')}
      </Button>
    </div>
  );
}

/** Soma do realizado de uma meta num ciclo fechado (referência da meta nova). */
function refOf(kind: GoalKind, cats: Set<string>, c: GoalRecentCycle): number {
  if (kind === 'income') return c.incomeCents;
  if (kind === 'spending_total') return c.spendingCents;
  return Object.entries(c.byCategory).reduce((a, [k, v]) => a + (cats.has(k) ? v : 0), 0);
}

function expand(tree: CategoryTree[], ids: string[]): Set<string> {
  const set = new Set(ids);
  for (const p of tree) if (set.has(p.id)) for (const c of p.children) set.add(c.id);
  return set;
}

export function NewGoalSheet({ recent, onClose }: { recent: GoalRecentCycle[]; onClose: () => void }) {
  const cats = useCategories();
  const [kind, setKind] = useState<GoalKind>('category');
  const [picked, setPicked] = useState<string[]>([]);
  const [openParent, setOpenParent] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [name, setName] = useState('');
  const save = useSave(KEYS, onClose);
  const tree = cats.data ?? [];
  const last3 = recent.slice(-3);
  const set = expand(tree, picked);
  const refs = last3.map((c) => ({ month: c.month, v: refOf(kind, set, c) }));
  const avg = refs.length ? Math.round(refs.reduce((a, r) => a + r.v, 0) / refs.length) : 0;
  const cents = parseMoney(amount);
  /** Categoria inteira: liga ou desliga, e as subcategorias soltas dela saem (a categoria já as inclui). */
  const toggleParent = (parent: CategoryTree) =>
    setPicked((p) => {
      const kids = new Set(parent.children.map((c) => c.id));
      const rest = p.filter((x) => !kids.has(x));
      return rest.includes(parent.id) ? rest.filter((x) => x !== parent.id) : [...rest, parent.id];
    });
  /**
   * Subcategoria: com a categoria inteira marcada, tirar uma deixa as outras marcadas; marcar todas volta a
   * ser a categoria inteira.
   */
  const toggleChild = (parent: CategoryTree, id: string) =>
    setPicked((p) => {
      const kids = parent.children.map((c) => c.id);
      const on = new Set(p.includes(parent.id) ? kids : kids.filter((k) => p.includes(k)));
      if (on.has(id)) on.delete(id);
      else on.add(id);
      const rest = p.filter((x) => x !== parent.id && !kids.includes(x));
      return on.size === kids.length ? [...rest, parent.id] : [...rest, ...kids.filter((k) => on.has(k))];
    });
  const ready = !!cents && cents > 0 && (kind !== 'category' || picked.length > 0);
  return (
    <Sheet title={t('Nova meta')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <Segmented
          label={t('Tipo de meta')}
          value={kind}
          onChange={setKind}
          options={[
            ['category', t(GOAL_KIND_LABELS.category)],
            ['spending_total', t(GOAL_KIND_LABELS.spending_total)],
            ['income', t(GOAL_KIND_LABELS.income)],
          ]}
        />
        {kind === 'category' && (
          <div className="flex flex-col gap-2">
            <span className="text-xs text-muted">
              {t(
                'Escolha uma ou mais categorias (a categoria inclui as subcategorias); os valores se somam.',
              )}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {tree.map((p) => {
                const sel = picked.includes(p.id);
                const some = p.children.some((c) => picked.includes(c.id));
                return (
                  <button
                    key={p.id}
                    aria-pressed={sel}
                    onClick={() => {
                      toggleParent(p);
                      setOpenParent(p.children.length ? p.id : null);
                    }}
                    className={cn(
                      'min-h-9 rounded-full border px-3 text-[13px]',
                      sel ? 'border-brand bg-brand-bg font-semibold text-brand' : 'border-line',
                      !sel && some && 'border-brand',
                    )}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
            {openParent && (
              <div className="flex flex-col gap-1.5 rounded-xl bg-chip p-2">
                <span className="text-xs text-muted">
                  {t('Ou só algumas subcategorias de {c}:', {
                    c: tree.find((p) => p.id === openParent)?.name ?? '',
                  })}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {tree
                    .filter((p) => p.id === openParent)
                    .flatMap((parent) => parent.children.map((c) => ({ parent, c })))
                    .map(({ parent, c }) => {
                      const sel = picked.includes(c.id) || picked.includes(parent.id);
                      return (
                        <button
                          key={c.id}
                          aria-pressed={sel}
                          onClick={() => toggleChild(parent, c.id)}
                          className={cn(
                            'min-h-9 rounded-full border px-3 text-[13px]',
                            sel ? 'border-brand bg-panel font-semibold text-brand' : 'border-line bg-panel',
                          )}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        )}
        <Field label={kind === 'income' ? t('Alvo por ciclo (R$)') : t('Limite por ciclo (R$)')}>
          {(id) => (
            <Input
              id={id}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0,00"
            />
          )}
        </Field>
        {(kind !== 'category' || picked.length > 0) && !!refs.length && (
          <div className="flex flex-col gap-1 rounded-xl bg-chip p-2.5 text-xs">
            <span className="text-muted">{t('Referência dos últimos ciclos')}</span>
            <div className="flex justify-between tabular-nums">
              {refs.map((r) => (
                <span key={r.month}>
                  {monthShort(r.month)}: <b>{brl(r.v)}</b>
                </span>
              ))}
            </div>
            <button className="self-start text-brand underline" onClick={() => setAmount(moneyText(avg))}>
              {t('Usar a média ({v})', { v: brl(avg) })}
            </button>
          </div>
        )}
        <Field label={t('Nome (opcional)')}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}
        </Field>
        <span className="text-xs text-muted">
          {t('Vale para este ciclo e se repete nos próximos. Dá para ajustar o valor uma vez por ciclo.')}
        </span>
        <FormError message={cents === undefined ? t('Valor inválido') : save.error} />
        <Button
          variant="primary"
          disabled={!ready || save.pending}
          onClick={() =>
            save.run('POST', '/api/goals', {
              kind,
              categoryIds: kind === 'category' ? picked : undefined,
              amountCents: cents,
              name: name.trim() || undefined,
            })
          }
        >
          {t('Criar meta')}
        </Button>
      </div>
    </Sheet>
  );
}

function GoalSheet({
  g,
  onClose,
  onTransactions,
}: {
  g: GoalItem;
  onClose: () => void;
  onTransactions?: () => void;
}) {
  const [mode, setMode] = useState<'view' | 'adjust' | 'base'>('view');
  const [amount, setAmount] = useState('');
  const save = useSave(KEYS, () => setMode('view'));
  const archive = useSave(KEYS, onClose);
  const cents = parseMoney(amount);
  const max = Math.max(
    1,
    ...g.history.map((h) => Math.max(h.actualCents, h.targetCents ?? 0)),
    g.targetCents,
  );
  const s = stateOf(g);
  return (
    <Sheet title={g.name} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted">{t(GOAL_KIND_LABELS[g.kind])}</span>
          <Badge tone={s.tone}>{t(s.label)}</Badge>
        </div>
        <Card className="gap-1">
          <span className="font-display text-2xl font-extrabold tabular-nums">{brl(g.actualCents)}</span>
          <span className="text-xs text-muted">
            {t('de {v} neste ciclo', { v: brl(g.targetCents) })}
            {g.adjusted &&
              g.originalCents !== null &&
              ` · ${t('ajustada de {a}', { a: brl(g.originalCents) })}`}
          </span>
          {g.kind !== 'income' && (
            <span className="text-xs text-muted">
              {t('No ritmo atual, fecha o ciclo em {v}', { v: brl(g.projectedCents) })}
            </span>
          )}
        </Card>
        {onTransactions && (
          <Button onClick={onTransactions}>
            <List size={18} /> {t('Ver lançamentos')}
          </Button>
        )}

        <section className="flex flex-col gap-1.5" aria-label={t('Histórico')}>
          <span className="text-xs font-semibold text-muted uppercase">{t('Histórico')}</span>
          {g.history.map((h) => (
            <div key={h.month} className="flex items-center gap-2 text-xs tabular-nums">
              <span className="w-12 text-muted">{monthShort(h.month)}</span>
              <div className="relative h-2 flex-1 rounded-full bg-chip">
                <div
                  className={cn(
                    'h-2 rounded-full',
                    h.met === null ? 'bg-acct' : h.met ? 'bg-rec' : 'bg-desp',
                  )}
                  style={{ width: `${(h.actualCents / max) * 100}%` }}
                />
                {h.targetCents !== null && (
                  <div
                    className="absolute -top-1 h-4 w-0.5 bg-fg/60"
                    style={{ left: `${Math.min(100, (h.targetCents / max) * 100)}%` }}
                  />
                )}
              </div>
              <span className="w-24 text-right">{brl(h.actualCents)}</span>
              <span className="w-4">{h.met === null ? '' : h.met ? '✓' : '✗'}</span>
            </div>
          ))}
          <span className="text-[11px] text-muted">
            {t('A marca é o alvo de cada ciclo; em cinza, antes da meta existir.')}
          </span>
        </section>

        {mode === 'view' ? (
          <div className="flex flex-col gap-2">
            <Button
              disabled={g.adjusted}
              onClick={() => {
                setAmount(moneyText(g.targetCents));
                setMode('adjust');
              }}
            >
              {g.adjusted ? t('Já ajustada neste ciclo') : t('Ajustar este ciclo (1 vez)')}
            </Button>
            <Button
              onClick={() => {
                setAmount(moneyText(g.amountCents));
                setMode('base');
              }}
            >
              {t('Mudar o valor dos próximos ciclos')}
            </Button>
            <Button
              variant="ghost"
              disabled={archive.pending}
              onClick={() =>
                archive.run('PATCH', `/api/goals/${g.id}`, { version: g.version, action: 'archive' })
              }
            >
              {t('Arquivar meta')}
            </Button>
            <FormError message={archive.error} />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Field
              label={
                mode === 'adjust' ? t('Novo alvo deste ciclo (R$)') : t('Valor dos próximos ciclos (R$)')
              }
            >
              {(id) => (
                <Input
                  id={id}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  autoFocus
                />
              )}
            </Field>
            <span className="text-xs text-muted">
              {mode === 'adjust'
                ? t('Só um ajuste por ciclo. O valor dos próximos ciclos não muda.')
                : t('Vale a partir do próximo ciclo; o ciclo atual continua com {v}.', {
                    v: brl(g.targetCents),
                  })}
            </span>
            <FormError message={cents === undefined ? t('Valor inválido') : save.error} />
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => setMode('view')}>
                {t('Cancelar')}
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                disabled={!cents || save.pending}
                onClick={() =>
                  save.run('PATCH', `/api/goals/${g.id}`, {
                    version: g.version,
                    amountCents: cents,
                    ...(mode === 'adjust' ? { action: 'adjust' } : {}),
                  })
                }
              >
                {t('Salvar')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}

function SettingsSheet({ d, onClose }: { d: GoalsOverview; onClose: () => void }) {
  const [day, setDay] = useState(String(d.closingDay));
  const save = useSave(KEYS, onClose);
  const n = Number(day);
  const ok = Number.isInteger(n) && n >= 1 && n <= 31;
  return (
    <Sheet title={t('Dia de fechamento')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <span className="text-sm text-muted">
          {t(
            'O ciclo das metas vai do dia seguinte ao fechamento até o dia de fechamento do mês, para bater com as faturas. Acima do último dia do mês, vale o último.',
          )}
        </span>
        <Field label={t('Dia (1 a 31)')}>
          {(id) => (
            <Input
              id={id}
              inputMode="numeric"
              value={day}
              onChange={(e) => setDay(e.target.value.replace(/\D/g, ''))}
            />
          )}
        </Field>
        <span className="text-xs text-muted">
          {t('Sugerido pelos cartões: dia {d}', { d: d.closingDaySuggested })}
        </span>
        <FormError message={save.error} />
        <div className="flex gap-2">
          {d.closingDayCustom && (
            <Button
              className="flex-1"
              disabled={save.pending}
              onClick={() => save.run('POST', '/api/goals/settings', { closingDay: null })}
            >
              {t('Usar o sugerido')}
            </Button>
          )}
          <Button
            variant="primary"
            className="flex-1"
            disabled={!ok || save.pending}
            onClick={() => save.run('POST', '/api/goals/settings', { closingDay: n })}
          >
            {t('Salvar')}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
