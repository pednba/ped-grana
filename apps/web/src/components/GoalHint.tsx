/**
 * Indicador discreto de meta nos cards do Início: seta do ritmo (▲ acima, ▼ abaixo do alvo projetado),
 * quanto do alvo já foi e a cor da situação (laranja no crítico). Tocar abre a aba Metas.
 */
import type { GoalItem, GoalsOverview } from '@ped/shared';
import { cn } from '@/lib/cn';
import { brl } from '@/lib/format';
import { t } from '@/lib/i18n';
import { currentMonth } from '@/lib/months';
import { stateOf } from '@/screens/Goals';

/** As metas valem para o ciclo vigente do titular: só aparecem no Início olhando esse mês. */
export function goalsForHome(
  d: GoalsOverview | undefined,
  f: { month: string; span: number; person: string },
): GoalItem[] {
  if (!d?.cycle || !Array.isArray(d.goals) || f.span !== 1 || f.person !== 'holder') return [];
  if (f.month !== d.cycle.month && f.month !== currentMonth()) return [];
  return d.goals;
}

export function GoalHint({
  g,
  onOpen,
  compact,
}: {
  g: GoalItem;
  onOpen?: () => void;
  /** Só a seta e a porcentagem (linhas de categoria). */
  compact?: boolean;
}) {
  const st = stateOf(g);
  const p = g.targetCents > 0 ? Math.round((g.actualCents / g.targetCents) * 100) : 0;
  const income = g.kind === 'income';
  // Despesa: ▲ se a projeção passa do alvo; receita: ▲ se já bateu ou vai bater.
  const up = g.projectedCents > g.targetCents;
  const arrow = up ? '▲' : '▼';
  const label = t('Meta {name}: {p}% de {target} ({state})', {
    name: g.name,
    p,
    target: brl(g.targetCents),
    state: t(st.label),
  });
  const body = compact ? (
    <span className={cn('num text-[11px] font-semibold', st.text)}>
      {arrow} {p}%
    </span>
  ) : (
    <span className="flex items-center gap-1.5 text-xs">
      <span className={cn('num font-semibold', st.text)}>
        {arrow} {p}%
      </span>
      <span className="text-muted">
        {income
          ? t('da meta de receita ({value})', { value: brl(g.targetCents) })
          : t('da meta ({value}) · {state}', { value: brl(g.targetCents), state: t(st.label) })}
      </span>
    </span>
  );
  return onOpen ? (
    <span
      role="link"
      tabIndex={0}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.stopPropagation();
          onOpen();
        }
      }}
      className="cursor-pointer"
    >
      {body}
    </span>
  ) : (
    <span aria-label={label} title={label}>
      {body}
    </span>
  );
}
