/**
 * Investimentos (#22): valor atual e rendimento. O robô lê a posição do Itaú todo dia; aqui aparece quanto o
 * total rendeu no mês, em 12 meses e desde o início da leitura (variação do valor menos aportes e resgates), a
 * variação de cada aplicação e a evolução do patrimônio separando o que foi colocado do que rendeu.
 */
import type { InvestmentItemChange, InvestmentPeriod, InvestmentYield } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { FormError } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl } from '@/lib/format';
import { t } from '@/lib/i18n';
import { monthShort } from '@/lib/months';
import { ReturnsSection } from './InvestmentReturns';

export const INVESTMENT_YIELD_KEY = ['investments', 'yield'];

/** Resposta válida só com leitura; a lista vazia de um servidor sem a rota não conta. */
export const useInvestmentYield = () =>
  useQuery({
    queryKey: INVESTMENT_YIELD_KEY,
    queryFn: () => api<InvestmentYield>('/api/investments/yield'),
    select: (y) => (y && typeof y === 'object' && 'asOfDate' in y && y.asOfDate ? y : null),
  });

const PERIODS = [
  { key: 'month', label: 'No mês' },
  { key: 'year', label: '12 meses' },
  { key: 'since', label: 'Desde o início' },
] as const;
type PeriodKey = (typeof PERIODS)[number]['key'];

/** 2026-12-04 → 04/12 */
const dayMonth = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const sign = (c: number) => (c > 0 ? '+' : c < 0 ? '−' : '');
const signedBrl = (c: number) => `${sign(c)}${brl(Math.abs(c))}`;
const pct = (v: number | null) =>
  v === null ? '' : `${sign(v)}${Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
const tone = (c: number) => (c > 0 ? 'text-rec' : c < 0 ? 'text-desp' : 'text-muted');

/** Linha do Início: "Rendeu +R$ 1.234 no mês". */
export function investmentYieldLine(y: InvestmentYield | null | undefined): string | null {
  if (!y?.month) return null;
  return t('{v} no mês', { v: signedBrl(y.month.yieldCents) });
}

export function InvestmentsSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title={t('Investimentos')} onClose={onClose}>
      <InvestmentsView />
    </Sheet>
  );
}

/** Corpo da tela: serve à folha de Mais › Gestão e à aba Investimentos de Relatórios. */
export function InvestmentsView() {
  const q = useInvestmentYield();
  const y = q.data;
  const [key, setKey] = useState<PeriodKey>('month');
  const [group, setGroup] = useState('');
  const p: InvestmentPeriod | null | undefined = y?.[key];
  return (
    <>
      <div className="flex flex-col gap-3">
        {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        <FormError message={q.error?.message} />
        {q.data === null && (
          <p className="text-sm text-muted">
            {t(
              'Ainda não há leitura dos investimentos. O robô do computador lê a posição do Itaú todo dia; quando a primeira chegar, o rendimento aparece aqui.',
            )}
          </p>
        )}
        {y && p && (
          <>
            <Card className="gap-1">
              <span className="text-xs text-muted">
                {t('Total investido · leitura de {d}', { d: dayMonth(y.asOfDate!) })}
              </span>
              <span className="num font-display text-[32px] leading-tight font-extrabold">
                {brl(y.totalCents)}
              </span>
              <div role="tablist" className="mt-1 flex gap-1" aria-label={t('Período')}>
                {PERIODS.map((o) => (
                  <button
                    key={o.key}
                    role="tab"
                    aria-selected={key === o.key}
                    onClick={() => setKey(o.key)}
                    className={cn(
                      'min-h-9 flex-1 rounded-full border px-2 text-xs',
                      key === o.key ? 'border-brand bg-brand-bg font-semibold text-brand' : 'border-line',
                    )}
                  >
                    {t(o.label)}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted">{t('Rendimento')}</span>
                <span className={cn('num text-lg font-bold', tone(p.yieldCents))}>
                  {signedBrl(p.yieldCents)}
                  {p.yieldPct !== null && (
                    <span className="ml-1 text-xs font-semibold">{pct(p.yieldPct)}</span>
                  )}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-xs text-muted">
                <span>{t('Aportes menos resgates')}</span>
                <span className="num">{signedBrl(p.flowCents)}</span>
              </div>
              <span className="text-[11px] text-muted">
                {p.shortHistory || key === 'since'
                  ? t('Desde {d}, quando a leitura começou.', { d: fullDate(p.fromDate) })
                  : t('Desde a leitura de {d}.', { d: fullDate(p.fromDate) })}
              </span>
            </Card>
            <ReturnsSection />
            <Evolution y={y} />
            <Applications y={y} periodKey={key} group={group} setGroup={setGroup} />
            <p className="text-[11px] leading-snug text-muted">
              {t(
                'Rendimento é a variação do valor menos o que você aportou e resgatou. Por aplicação aparece só a variação do valor, que inclui aportes e resgates dela. COE, CDB prefixado, Tesouro e previdência oscilam com o preço de mercado: uma queda não é necessariamente prejuízo. A leitura é diária, então os números podem ter até um dia de atraso.',
              )}
            </p>
          </>
        )}
      </div>
    </>
  );
}

function Applications({
  y,
  periodKey,
  group,
  setGroup,
}: {
  y: InvestmentYield;
  periodKey: PeriodKey;
  group: string;
  setGroup: (g: string) => void;
}) {
  const key = periodKey;
  const shown = group ? y.groups.filter((g) => g.group === group) : y.groups;
  return (
    <>
      <span className="text-xs font-semibold text-muted uppercase">{t('Aplicações')}</span>
      {y.groups.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Grupo')}>
          {['', ...y.groups.map((g) => g.group)].map((g) => (
            <button
              key={g || 'all'}
              aria-pressed={group === g}
              onClick={() => setGroup(g)}
              className={cn(
                'min-h-9 rounded-full border px-3 text-xs',
                group === g ? 'border-brand bg-brand-bg font-semibold text-brand' : 'border-line',
              )}
            >
              {g || t('Todos')}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-3">
        {shown.map((g) => (
          <section key={g.group} className="flex flex-col gap-1" aria-label={g.group}>
            <div className="flex items-center justify-between text-xs font-semibold text-muted uppercase">
              <span>{g.group}</span>
              <span className="num">{brl(g.totalCents)}</span>
            </div>
            <Card className="gap-0 p-0">
              {g.items.map((i) => (
                <div
                  key={i.product}
                  className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 last:border-b-0"
                >
                  <span className="min-w-0 flex-1 truncate text-sm">{i.product}</span>
                  <span className="flex flex-col items-end">
                    <span className="num text-sm font-semibold">{brl(i.cents)}</span>
                    <Change c={i[key]} />
                  </span>
                </div>
              ))}
            </Card>
          </section>
        ))}
      </div>
    </>
  );
}

const fullDate = (d: string) => d.split('-').reverse().join('/');

function Change({ c }: { c: InvestmentItemChange }) {
  if (c.startCents === null) return <span className="text-[11px] text-muted">{t('nova no período')}</span>;
  return (
    <span className={cn('num text-[11px]', tone(c.changeCents))}>
      {signedBrl(c.changeCents)} {pct(c.changePct)}
    </span>
  );
}

/** Barras empilhadas por mês: o que foi colocado (aportes e valor inicial) e o rendimento acumulado. */
function Evolution({ y }: { y: InvestmentYield }) {
  const pts = y.series;
  if (pts.length < 2) return null;
  const max = Math.max(...pts.map((p) => Math.max(p.totalCents, p.contributedCents)), 1);
  return (
    <Card className="gap-2">
      <span className="text-xs font-semibold text-muted uppercase">{t('Evolução')}</span>
      <div className="flex h-32 items-end gap-1" role="img" aria-label={t('Evolução do patrimônio por mês')}>
        {pts.map((p) => {
          const pos = Math.max(p.yieldCents, 0);
          const base = p.totalCents - pos;
          return (
            <div key={p.month} className="flex h-full flex-1 flex-col justify-end" title={brl(p.totalCents)}>
              {pos > 0 && <div className="bg-rec" style={{ height: `${(pos / max) * 100}%` }} />}
              <div className="bg-brand/60" style={{ height: `${(Math.max(base, 0) / max) * 100}%` }} />
            </div>
          );
        })}
      </div>
      <div className="flex gap-1 text-[10px] text-muted">
        {pts.map((p) => (
          <span key={p.month} className="flex-1 text-center">
            {monthShort(p.month).slice(0, 3)}
          </span>
        ))}
      </div>
      <div className="flex gap-3 text-[11px] text-muted">
        <span className="flex items-center gap-1">
          <span className="inline-block size-2 bg-brand/60" />
          {t('Colocado')}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block size-2 bg-rec" />
          {t('Rendimento acumulado')}
        </span>
      </div>
      {pts[pts.length - 1]!.yieldCents < 0 && (
        <span className="text-[11px] text-muted">
          {t('O rendimento acumulado está negativo nesta janela (marcação a mercado).')}
        </span>
      )}
    </Card>
  );
}
