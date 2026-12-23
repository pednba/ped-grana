/**
 * Histórico de rentabilidade do Itaú (#25): filtros de período e de índice, resumo acumulado, gráficos mensais
 * (carteira × índice, quanto rendeu, saldo), tabela, conferência do fechamento de cada mês (estimativa do app ×
 * número oficial) e a importação por texto colado.
 */
import type { InvestmentReturnMonth, InvestmentReturns, InvestmentReturnsImport } from '@ped/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormError, Segmented } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl } from '@/lib/format';
import { t } from '@/lib/i18n';
import { monthShort } from '@/lib/months';

export const INVESTMENT_RETURNS_KEY = ['investments', 'returns'];

export const useInvestmentReturns = () =>
  useQuery({
    queryKey: INVESTMENT_RETURNS_KEY,
    queryFn: () => api<InvestmentReturns>('/api/investments/returns'),
    select: (r) => (r && Array.isArray(r.months) ? r.months : []),
  });

const SPANS = ['6', '12', 'year', 'all'] as const;
type Span = (typeof SPANS)[number];
const spanLabel = (s: Span) =>
  s === '6' ? t('6 meses') : s === '12' ? t('12 meses') : s === 'year' ? t('Este ano') : t('Tudo');

const INDEXES = ['cdi', 'inflation', 'savings', 'dollar', 'ibovespa'] as const;
type IndexKey = (typeof INDEXES)[number];
const INDEX_LABEL: Record<IndexKey, () => string> = {
  cdi: () => 'CDI',
  inflation: () => t('Inflação'),
  savings: () => t('Poupança'),
  dollar: () => t('Dólar'),
  ibovespa: () => 'Ibovespa',
};
const indexValue = (m: InvestmentReturnMonth, k: IndexKey) =>
  k === 'cdi'
    ? m.cdiPct
    : k === 'inflation'
      ? m.inflationPct
      : k === 'savings'
        ? m.savingsPct
        : k === 'dollar'
          ? m.dollarPct
          : m.ibovespaPct;

const fmt = (v: number | null, signed = true) =>
  v === null
    ? '–'
    : `${signed && v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('pt-BR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}%`;
const tone = (v: number | null) => (v === null || v === 0 ? 'text-muted' : v > 0 ? 'text-rec' : 'text-desp');
const signedBrl = (c: number | null) =>
  c === null ? '–' : `${c > 0 ? '+' : c < 0 ? '−' : ''}${brl(Math.abs(c))}`;
const fullDate = (d: string) => d.split('-').reverse().join('/');

/** Rentabilidade composta dos meses, em %. Só entram os meses em que os dois valores existem. */
export function compound(values: (number | null)[]): number {
  return (values.reduce<number>((acc, v) => acc * (1 + (v ?? 0) / 100), 1) - 1) * 100;
}

/** Recorta os meses pelo período escolhido (o último é o mais recente). */
export function windowOf(months: InvestmentReturnMonth[], span: Span): InvestmentReturnMonth[] {
  if (span === 'all') return months;
  if (span === 'year') {
    const year = months.at(-1)?.month.slice(0, 4);
    return months.filter((m) => m.month.startsWith(year ?? ''));
  }
  return months.slice(-Number(span));
}

export function ReturnsSection() {
  const q = useInvestmentReturns();
  const [span, setSpan] = useState<Span>('12');
  const [index, setIndex] = useState<IndexKey>('cdi');
  const [net, setNet] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const all = q.data ?? [];
  const win = windowOf(all, span);
  const sel = win.find((m) => m.month === picked) ?? win.at(-1);

  // Só meses com a rentabilidade da carteira e o índice entram na comparação acumulada.
  const both = win.filter((m) => m.effectivePct !== null && indexValue(m, index) !== null);
  const accPortfolio = compound(both.map((m) => m.effectivePct));
  const accIndex = compound(both.map((m) => indexValue(m, index)));
  const yieldSum = win.reduce((s, m) => s + (m.yieldCents ?? 0), 0);
  const last = win.at(-1);

  return (
    <section className="flex flex-col gap-3" aria-label={t('Histórico de rentabilidade')}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted uppercase">{t('Histórico de rentabilidade')}</span>
        <Button variant="ghost" onClick={() => setImporting(true)}>
          {t('Importar histórico')}
        </Button>
      </div>
      {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
      <FormError message={q.error?.message} />
      {!q.isLoading && !all.length && (
        <p className="text-sm text-muted">
          {t(
            'Ainda não há histórico. Cole as tabelas da página de rentabilidade do Itaú em "Importar histórico" para ver a carteira contra CDI, inflação e outros índices.',
          )}
        </p>
      )}
      {all.length > 0 && (
        <>
          <Segmented
            label={t('Período do histórico')}
            value={span}
            options={SPANS.map((s) => [s, spanLabel(s)] as const)}
            onChange={(s) => {
              setSpan(s);
              setPicked(null);
            }}
          />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Comparar com')}>
            {INDEXES.map((k) => (
              <button
                key={k}
                aria-pressed={index === k}
                onClick={() => setIndex(k)}
                className={cn(
                  'min-h-9 rounded-full border px-3 text-xs',
                  index === k ? 'border-brand bg-brand-bg font-semibold text-brand' : 'border-line',
                )}
              >
                {INDEX_LABEL[k]()}
              </button>
            ))}
          </div>

          <Card className="gap-1">
            <span className="text-xs text-muted">
              {t('Acumulado no período · {n} meses', { n: String(both.length) })}
            </span>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs text-muted">{t('Carteira')}</span>
              <span
                className={cn(
                  'num font-display text-[28px] leading-tight font-extrabold',
                  tone(accPortfolio),
                )}
              >
                {fmt(accPortfolio)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-muted">{INDEX_LABEL[index]()}</span>
              <span className="num font-semibold">{fmt(accIndex)}</span>
            </div>
            {index === 'cdi' && accIndex > 0 && (
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="text-muted">{t('% do CDI')}</span>
                <span className="num font-semibold">
                  {((accPortfolio / accIndex) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%
                </span>
              </div>
            )}
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="text-muted">{t('Rendeu no período')}</span>
              <span className={cn('num font-semibold', tone(yieldSum))}>{signedBrl(yieldSum)}</span>
            </div>
            {last?.partialUntil && (
              <span className="text-[11px] text-muted">
                {t('O mês mais recente está parcial, até {d}.', { d: fullDate(last.partialUntil) })}
              </span>
            )}
          </Card>

          <Card className="gap-2">
            <span className="text-xs font-semibold text-muted uppercase">{t('Rentabilidade por mês')}</span>
            <PairBars
              months={win}
              a={(m) => m.effectivePct}
              b={(m) => indexValue(m, index)}
              picked={sel?.month}
              onPick={setPicked}
              label={t('Rentabilidade mensal da carteira contra o índice')}
            />
            <div className="flex gap-3 text-[11px] text-muted">
              <Legend className="bg-brand" text={t('Carteira')} />
              <Legend className="bg-muted/50" text={INDEX_LABEL[index]()} />
            </div>
            {sel && <MonthDetail m={sel} index={index} />}
          </Card>

          <Card className="gap-2">
            <span className="text-xs font-semibold text-muted uppercase">{t('Quanto rendeu por mês')}</span>
            <Bars
              months={win}
              value={(m) => m.yieldCents}
              picked={sel?.month}
              onPick={setPicked}
              label={t('Rendimento mensal em reais')}
            />
          </Card>

          <Card className="gap-2">
            <span className="text-xs font-semibold text-muted uppercase">{t('Saldo no fim do mês')}</span>
            <div>
              <Segmented
                label={t('Saldo')}
                value={net ? 'net' : 'gross'}
                options={[
                  ['gross', t('Bruto')],
                  ['net', t('Líquido')],
                ]}
                onChange={(v) => setNet(v === 'net')}
              />
            </div>
            <Bars
              months={win}
              value={(m) => (net ? m.netCents : m.grossCents)}
              picked={sel?.month}
              onPick={setPicked}
              label={t('Saldo mensal')}
              plain
            />
            {sel && (
              <span className="text-[11px] text-muted">
                {t('Líquido é o saldo já descontado do imposto que incidiria no resgate.')}
              </span>
            )}
          </Card>

          <MonthTable months={win} index={index} />
          <CheckList months={all} />
        </>
      )}
      {importing && <ImportReturnsSheet onClose={() => setImporting(false)} />}
    </section>
  );
}

function Legend({ className, text }: { className: string; text: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={cn('inline-block size-2', className)} />
      {text}
    </span>
  );
}

function MonthDetail({ m, index }: { m: InvestmentReturnMonth; index: IndexKey }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
      <span className="font-semibold">{monthShort(m.month)}</span>
      <span>
        {t('Carteira')} <b className={cn('num', tone(m.effectivePct))}>{fmt(m.effectivePct)}</b>
      </span>
      <span>
        {INDEX_LABEL[index]()} <b className="num">{fmt(indexValue(m, index))}</b>
      </span>
      {m.pctOfCdi !== null && (
        <span>
          {t('% do CDI')} <b className="num">{Math.round(m.pctOfCdi)}%</b>
        </span>
      )}
    </div>
  );
}

const CHART_H = 120;

/** Duas barras por mês (carteira × índice), com negativos abaixo da linha do zero. */
function PairBars({
  months,
  a,
  b,
  picked,
  onPick,
  label,
}: {
  months: InvestmentReturnMonth[];
  a: (m: InvestmentReturnMonth) => number | null;
  b: (m: InvestmentReturnMonth) => number | null;
  picked?: string;
  onPick: (month: string) => void;
  label: string;
}) {
  const vals = months.flatMap((m) => [a(m), b(m)]).filter((v): v is number => v !== null);
  const maxPos = Math.max(0, ...vals);
  const maxNeg = Math.max(0, ...vals.map((v) => -v));
  const range = maxPos + maxNeg || 1;
  const zero = (maxNeg / range) * 100;
  const bar = (v: number | null, cls: string) =>
    v === null ? (
      <span className="flex-1" />
    ) : (
      <span className="relative flex-1">
        <span
          className={cn('absolute inset-x-0', cls)}
          style={{
            height: `${(Math.abs(v) / range) * 100}%`,
            bottom: `${v >= 0 ? zero : zero - (Math.abs(v) / range) * 100}%`,
          }}
        />
      </span>
    );
  return (
    <div role="img" aria-label={label}>
      <div className="flex gap-1" style={{ height: CHART_H }}>
        {months.map((m) => (
          <button
            key={m.month}
            onClick={() => onPick(m.month)}
            aria-label={monthShort(m.month)}
            aria-pressed={picked === m.month}
            className={cn('relative flex flex-1 gap-px rounded-sm', picked === m.month && 'bg-chip')}
          >
            {bar(a(m), 'bg-brand')}
            {bar(b(m), 'bg-muted/50')}
          </button>
        ))}
      </div>
      <MonthLabels months={months} picked={picked} />
    </div>
  );
}

/** Uma barra por mês. `plain` = só o valor (saldo); senão rendimento, com negativo abaixo do zero. */
function Bars({
  months,
  value,
  picked,
  onPick,
  label,
  plain = false,
}: {
  months: InvestmentReturnMonth[];
  value: (m: InvestmentReturnMonth) => number | null;
  picked?: string;
  onPick: (month: string) => void;
  label: string;
  plain?: boolean;
}) {
  const vals = months.map(value).filter((v): v is number => v !== null);
  const maxPos = Math.max(0, ...vals);
  const maxNeg = plain ? 0 : Math.max(0, ...vals.map((v) => -v));
  const range = maxPos + maxNeg || 1;
  const zero = (maxNeg / range) * 100;
  return (
    <div role="img" aria-label={label}>
      <div className="flex gap-1" style={{ height: CHART_H }}>
        {months.map((m) => {
          const v = value(m);
          return (
            <button
              key={m.month}
              onClick={() => onPick(m.month)}
              aria-label={monthShort(m.month)}
              aria-pressed={picked === m.month}
              className={cn('relative flex-1 rounded-sm', picked === m.month && 'bg-chip')}
            >
              {v !== null && (
                <span
                  className={cn(
                    'absolute inset-x-0',
                    v >= 0 ? (plain ? 'bg-brand/60' : 'bg-rec') : 'bg-desp',
                  )}
                  style={{
                    height: `${(Math.abs(v) / range) * 100}%`,
                    bottom: `${v >= 0 ? zero : zero - (Math.abs(v) / range) * 100}%`,
                  }}
                />
              )}
            </button>
          );
        })}
      </div>
      <MonthLabels months={months} picked={picked} />
      {(() => {
        const m = months.find((x) => x.month === picked) ?? months.at(-1);
        const v = m ? value(m) : null;
        return m && v !== null ? (
          <div className="mt-1 flex items-baseline justify-between text-xs">
            <span className="font-semibold">{monthShort(m.month)}</span>
            <span className={cn('num font-semibold', plain ? '' : tone(v))}>
              {plain ? brl(v) : signedBrl(v)}
            </span>
          </div>
        ) : null;
      })()}
    </div>
  );
}

function MonthLabels({ months, picked }: { months: InvestmentReturnMonth[]; picked?: string }) {
  return (
    <div className="mt-1 flex gap-1 text-[10px] text-muted">
      {months.map((m) => (
        <span key={m.month} className={cn('flex-1 text-center', picked === m.month && 'font-bold text-fg')}>
          {monthShort(m.month).slice(0, 3)}
        </span>
      ))}
    </div>
  );
}

function MonthTable({ months, index }: { months: InvestmentReturnMonth[]; index: IndexKey }) {
  const cell = 'px-2 py-1.5 text-right whitespace-nowrap tabular-nums';
  const rows = [...months].reverse();
  return (
    <section className="flex flex-col gap-1" aria-label={t('Tabela mensal')}>
      <span className="text-xs font-semibold text-muted uppercase">{t('Tabela mensal')}</span>
      <div className="overflow-x-auto rounded-2xl border border-line bg-panel" tabIndex={0}>
        <table className="w-max min-w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-line text-muted">
              <th className="sticky left-0 bg-panel px-2 py-1.5 text-left font-semibold">{t('Mês')}</th>
              <th className={cell}>{t('Carteira')}</th>
              <th className={cell}>{INDEX_LABEL[index]()}</th>
              <th className={cell}>{t('% do CDI')}</th>
              <th className={cell}>{t('Rendeu')}</th>
              <th className={cell}>{t('Saldo líquido')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.month} className="border-b border-line last:border-b-0">
                <th className="sticky left-0 bg-panel px-2 py-1.5 text-left font-semibold whitespace-nowrap">
                  {monthShort(m.month)}
                  {m.partialUntil && (
                    <span className="ml-1 text-[10px] font-normal text-muted">{t('parcial')}</span>
                  )}
                </th>
                <td className={cn(cell, tone(m.effectivePct))}>{fmt(m.effectivePct)}</td>
                <td className={cell}>{fmt(indexValue(m, index))}</td>
                <td className={cell}>{m.pctOfCdi === null ? '–' : `${Math.round(m.pctOfCdi)}%`}</td>
                <td className={cell}>{m.yieldCents === null ? '–' : brl(m.yieldCents)}</td>
                <td className={cell}>{m.netCents === null ? '–' : brl(m.netCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const CHECK_TEXT: Record<InvestmentReturnMonth['check'], () => string> = {
  ok: () => t('bate'),
  diff: () => t('difere'),
  none: () => t('sem leitura'),
  partial: () => t('parcial'),
};

/** Fechamento de cada mês: o que o app estimou pela leitura diária × o que o banco fechou. */
function CheckList({ months }: { months: InvestmentReturnMonth[] }) {
  const closed = months.filter((m) => m.check !== 'partial').reverse();
  if (!closed.length) return null;
  const ok = closed.filter((m) => m.check === 'ok').length;
  const checked = closed.filter((m) => m.check !== 'none').length;
  return (
    <section className="flex flex-col gap-1" aria-label={t('Conferência dos fechamentos')}>
      <span className="text-xs font-semibold text-muted uppercase">{t('Conferência dos fechamentos')}</span>
      <Card className="gap-0 p-0">
        {closed.map((m) => (
          <div
            key={m.month}
            className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 last:border-b-0"
          >
            <span className="text-sm">{monthShort(m.month)}</span>
            <span className="flex flex-col items-end text-xs">
              <span className="num">
                {t('banco')} {m.yieldCents === null ? '–' : brl(m.yieldCents)}
                {m.estimatedYieldCents !== null && (
                  <>
                    {' · '}
                    {t('app')} {brl(m.estimatedYieldCents)}
                  </>
                )}
              </span>
              <span
                className={cn(
                  'font-semibold',
                  m.check === 'ok' ? 'text-rec' : m.check === 'diff' ? 'text-desp' : 'text-muted',
                )}
              >
                {CHECK_TEXT[m.check]()}
                {m.check === 'diff' && m.diffCents !== null && ` (${signedBrl(m.diffCents)})`}
              </span>
            </span>
          </div>
        ))}
      </Card>
      <p className="text-[11px] leading-snug text-muted">
        {checked
          ? t('{ok} de {n} meses conferidos batem com o banco.', { ok: String(ok), n: String(checked) })
          : t('Sem leituras diárias cobrindo esses meses, não há o que conferir ainda.')}{' '}
        {t(
          'O app estima o rendimento pela leitura diária do robô (variação do valor menos aportes e resgates) e compara com o que o banco fechou. Uma diferença pequena vem de dias sem leitura e do horário em que o banco calcula.',
        )}
      </p>
    </section>
  );
}

function ImportReturnsSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api<InvestmentReturnsImport>('/api/investments/returns/import', { method: 'POST', body: { text } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['investments'] }),
  });
  const r = m.data;
  return (
    <Sheet title={t('Importar histórico')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          {t(
            'Na página de rentabilidade do Itaú, copie as tabelas (ou a planilha onde você as colou) e cole aqui. Importar de novo atualiza os meses já existentes; o mês corrente é guardado como parcial.',
          )}
        </p>
        <textarea
          aria-label={t('Texto do histórico')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={10}
          className="min-h-40 w-full rounded-xl border border-line bg-panel p-2 font-mono text-xs"
        />
        <FormError message={m.error?.message} />
        {r && (
          <p className="text-sm text-rec">
            {t('{n} meses lidos: {c} novos, {u} atualizados.', {
              n: String(r.months),
              c: String(r.created),
              u: String(r.updated),
            })}
            {r.partialUntil && ` ${t('Mês corrente parcial até {d}.', { d: fullDate(r.partialUntil) })}`}
          </p>
        )}
        <Button disabled={!text.trim() || m.isPending} onClick={() => m.mutate()}>
          {m.isPending ? t('Importando…') : t('Importar')}
        </Button>
      </div>
    </Sheet>
  );
}
