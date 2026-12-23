/**
 * Aba Relatórios (marco 4.4): despesa por categoria × mês (até 12), maiores estabelecimentos, por
 * tratamento e por pessoa, média mensal e desvio do mês atual. Mesmos critérios do Início (pessoal +
 * dependente; terceiros à parte). "Exportar CSV" monta o arquivo no navegador.
 */
import { TREATMENT_LABELS, type DashboardView, type Report } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormError, Segmented } from '@/components/ui/field';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl } from '@/lib/format';
import { getLang, t, tn, type Lang } from '@/lib/i18n';
import { addMonths, currentMonth, monthShort } from '@/lib/months';
import { usePeople } from '@/lib/queries';
import { InvestmentsView } from './Investments';

const SPANS = ['1', '3', '6', '12'] as const;
type Span = (typeof SPANS)[number];
const spanLabel = (s: Span) =>
  s === '1' ? t('1 mês') : s === '3' ? t('3 meses') : s === '6' ? t('6 meses') : t('12 meses');

export const useReport = (qs: string) =>
  useQuery({ queryKey: ['reports', qs], queryFn: () => api<Report>(`/api/reports?${qs}`) });

const pct = (p: number) => `${p > 0 ? '+' : ''}${Math.round(p * 100)}%`;
const catName = (n: string | null) => n ?? t('Sem categoria');
const treatmentName = (k: string) =>
  k === 'others' ? t('Terceiros e reembolsáveis') : (TREATMENT_LABELS[k] ?? k);

/** Relatórios: despesas (padrão) ou investimentos, a mesma tela de Mais › Gestão › Investimentos. */
export function Reports() {
  const [tab, setTab] = useState<'expenses' | 'investments'>('expenses');
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label={t('Relatório')}
        value={tab}
        options={[
          ['expenses', t('Despesas')],
          ['investments', t('Investimentos')],
        ]}
        onChange={setTab}
      />
      {tab === 'expenses' ? <ExpenseReports /> : <InvestmentsView />}
    </div>
  );
}

function ExpenseReports() {
  const [to, setTo] = useState(currentMonth());
  const [span, setSpan] = useState<Span>('6');
  const [personId, setPersonId] = useState('');
  const [view, setView] = useState<DashboardView>('competence');
  const people = usePeople().data ?? [];
  const from = addMonths(to, -(Number(span) - 1));
  const qs = new URLSearchParams({ from, to, view, ...(personId ? { personId } : {}) }).toString();
  const q = useReport(qs);
  const r = q.data;
  const label = span === '1' ? monthShort(to) : `${monthShort(from)}–${monthShort(to)}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5">
        <div className="flex shrink-0 items-center rounded-xl bg-chip">
          <button
            aria-label={t('Período anterior')}
            className="min-h-11 px-2.5"
            onClick={() => setTo(addMonths(to, -Number(span)))}
          >
            ‹
          </button>
          <span className="min-w-[70px] text-center font-display text-[13px] font-bold">{label}</span>
          <button
            aria-label={t('Próximo período')}
            className="min-h-11 px-2.5 disabled:opacity-30"
            disabled={to >= currentMonth()}
            onClick={() => {
              const next = addMonths(to, Number(span));
              setTo(next > currentMonth() ? currentMonth() : next);
            }}
          >
            ›
          </button>
        </div>
        <select
          aria-label={t('Pessoa')}
          value={personId}
          onChange={(e) => setPersonId(e.target.value)}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-panel px-2 text-sm"
        >
          <option value="">{t('Todas as pessoas')}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <Segmented
        label={t('Período')}
        value={span}
        options={SPANS.map((s) => [s, spanLabel(s)] as const)}
        onChange={setSpan}
      />
      <Segmented
        label={t('Visão')}
        value={view}
        options={[
          ['competence', t('Por mês de compra')],
          ['statement', t('Por fatura')],
        ]}
        onChange={setView}
      />

      {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
      <FormError message={q.error?.message} />
      {r && <ReportBody r={r} />}
    </div>
  );
}

function ReportBody({ r }: { r: Report }) {
  const current = r.months.at(-1)!;
  const dev = r.currentCents - r.averageCents;
  return (
    <>
      <Card className="gap-1">
        <span className="text-xs text-muted">{t('Despesa no período')}</span>
        <span className="font-display text-[32px] leading-tight font-extrabold text-desp tabular-nums">
          {brl(r.totalCents)}
        </span>
        {r.baseMonths.length ? (
          <span className="text-xs text-muted">
            {t('{m}: {v} · média de {n} meses: {avg}', {
              m: monthShort(current),
              v: brl(r.currentCents),
              n: r.baseMonths.length,
              avg: brl(r.averageCents),
            })}
            {r.averageCents > 0 && (
              <b className={cn('ml-1', dev > 0 ? 'text-desp' : 'text-rec')}>{pct(dev / r.averageCents)}</b>
            )}
          </span>
        ) : (
          <span className="text-xs text-muted">{t('Sem meses anteriores com gasto para comparar.')}</span>
        )}
        <Button className="mt-1 self-start" onClick={() => downloadCsv(r)}>
          <Download size={16} /> {t('Exportar CSV')}
        </Button>
      </Card>

      {r.categories.length ? (
        <CategoryTable r={r} />
      ) : (
        <p className="text-sm text-muted">{t('Nenhuma despesa no período.')}</p>
      )}

      {!!r.categories.length && r.baseMonths.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t('Mês atual × média')}>
          <span className="text-xs font-semibold text-muted uppercase">
            {t('{m} × média', { m: monthShort(current) })}
          </span>
          <Card className="gap-0 p-0">
            {[...r.categories]
              .filter((c) => c.averageCents || c.currentCents)
              .sort((a, b) => Math.abs(b.deviationCents) - Math.abs(a.deviationCents))
              .map((c) => (
                <Row
                  key={String(c.categoryId)}
                  title={catName(c.name)}
                  sub={t('média {v}', { v: brl(c.averageCents) })}
                  value={brl(c.currentCents)}
                  extra={
                    c.deviationPct !== null ? (
                      <span
                        className={cn('text-xs font-bold', c.deviationCents > 0 ? 'text-desp' : 'text-rec')}
                      >
                        {pct(c.deviationPct)}
                      </span>
                    ) : (
                      <span className="text-xs text-muted">{t('novo')}</span>
                    )
                  }
                />
              ))}
          </Card>
        </section>
      )}

      {!!r.merchants.length && (
        <section className="flex flex-col gap-2" aria-label={t('Maiores estabelecimentos')}>
          <span className="text-xs font-semibold text-muted uppercase">{t('Maiores estabelecimentos')}</span>
          <Card className="gap-0 p-0">
            {r.merchants.map((m, i) => (
              <Row
                key={m.key}
                title={`${i + 1}. ${m.name}`}
                sub={tn(m.count, '{n} compra', '{n} compras')}
                value={brl(m.totalCents)}
              />
            ))}
          </Card>
        </section>
      )}

      <section className="flex flex-col gap-2" aria-label={t('Por tratamento')}>
        <span className="text-xs font-semibold text-muted uppercase">{t('Por tratamento')}</span>
        <Card className="gap-0 p-0">
          {r.byTreatment.map((b) => (
            <Row
              key={b.treatment}
              title={treatmentName(b.treatment)}
              sub={tn(b.count, '{n} lançamento', '{n} lançamentos')}
              value={brl(b.totalCents)}
            />
          ))}
        </Card>
        {r.byTreatment.some((b) => b.treatment === 'others' && b.totalCents) && (
          <span className="text-xs text-muted">{t('Terceiros e reembolsáveis não entram na despesa.')}</span>
        )}
      </section>

      {!!r.byPerson.length && (
        <section className="flex flex-col gap-2" aria-label={t('Por pessoa')}>
          <span className="text-xs font-semibold text-muted uppercase">{t('Por pessoa')}</span>
          <Card className="gap-0 p-0">
            {r.byPerson.map((p) => (
              <Row
                key={String(p.personId)}
                title={p.name ?? t('Sem pessoa')}
                sub={[
                  p.personalCents && `${TREATMENT_LABELS.personal} ${brl(p.personalCents)}`,
                  p.dependentCents && `${TREATMENT_LABELS.dependent} ${brl(p.dependentCents)}`,
                  p.othersCents && `${t('Terceiros e reembolsáveis')} ${brl(p.othersCents)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                value={brl(p.personalCents + p.dependentCents + p.othersCents)}
              />
            ))}
          </Card>
        </section>
      )}
    </>
  );
}

function Row({ title, sub, value, extra }: { title: string; sub: string; value: string; extra?: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-2 px-3.5 py-2 [&+&]:border-t [&+&]:border-line">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{title}</span>
        <span className="text-xs text-muted">{sub}</span>
      </span>
      <span className="flex flex-col items-end">
        <span className="text-sm font-bold whitespace-nowrap tabular-nums">{value}</span>
        {extra}
      </span>
    </div>
  );
}

/** Tabela categoria × mês, rolável na horizontal com a coluna de categoria fixa (cabe em 360 px). */
function CategoryTable({ r }: { r: Report }) {
  const cell = 'px-2 py-1.5 text-right whitespace-nowrap tabular-nums';
  const first = 'sticky left-0 z-[1] max-w-[120px] truncate bg-panel px-2 py-1.5 text-left';
  return (
    <section className="flex flex-col gap-2" aria-label={t('Categoria × mês')}>
      <span className="text-xs font-semibold text-muted uppercase">{t('Categoria × mês')}</span>
      <div className="overflow-x-auto rounded-2xl border border-line bg-panel" tabIndex={0}>
        <table className="w-max min-w-full border-collapse text-[12px]">
          <thead>
            <tr className="border-b border-line text-muted">
              <th scope="col" className={first}>
                {t('Categoria')}
              </th>
              {r.months.map((m) => (
                <th scope="col" key={m} className={cell}>
                  {monthShort(m)}
                </th>
              ))}
              <th scope="col" className={cell}>
                {t('Total')}
              </th>
              <th scope="col" className={cell}>
                {t('Média')}
              </th>
            </tr>
          </thead>
          <tbody>
            {r.categories.map((c) => (
              <tr key={String(c.categoryId)} className="border-b border-line last:border-0">
                <th scope="row" className={cn(first, 'font-normal')} title={catName(c.name)}>
                  {catName(c.name)}
                </th>
                {c.months.map((v, i) => (
                  <td key={r.months[i]} className={cn(cell, !v && 'text-muted')}>
                    {v ? brl(v) : '–'}
                  </td>
                ))}
                <td className={cn(cell, 'font-bold')}>{brl(c.totalCents)}</td>
                <td className={cell}>{r.baseMonths.length ? brl(c.averageCents) : '–'}</td>
              </tr>
            ))}
            <tr className="border-t border-line font-bold">
              <th scope="row" className={first}>
                {t('Total')}
              </th>
              {r.monthTotals.map((v, i) => (
                <td key={r.months[i]} className={cell}>
                  {brl(v)}
                </td>
              ))}
              <td className={cell}>{brl(r.totalCents)}</td>
              <td className={cell}>{r.baseMonths.length ? brl(r.averageCents) : '–'}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * CSV do relatório no formato da planilha do idioma: pt usa `;` e vírgula decimal; en usa `,` e ponto.
 * Valores em reais sem símbolo; textos começando com = + - @ ganham um apóstrofo (fórmula no Excel).
 */
export function reportCsv(r: Report, lang: Lang = getLang()): string {
  const sep = lang === 'pt' ? ';' : ',';
  const num = (cents: number) => {
    const s = (cents / 100).toFixed(2);
    return lang === 'pt' ? s.replace('.', ',') : s;
  };
  const text = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /["\n\r]/.test(safe) || safe.includes(sep) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const line = (cells: (string | number)[]) =>
    cells.map((c) => (typeof c === 'number' ? num(c) : text(c))).join(sep);
  const rows: string[] = [
    line([t('Categoria'), ...r.months, t('Total'), t('Média'), t('Desvio do mês atual')]),
    ...r.categories.map((c) =>
      line([catName(c.name), ...c.months, c.totalCents, c.averageCents, c.deviationCents]),
    ),
    line([t('Total'), ...r.monthTotals, r.totalCents, r.averageCents, r.currentCents - r.averageCents]),
    '',
    line([t('Estabelecimento'), t('Compras'), t('Total')]),
    ...r.merchants.map((m) => [text(m.name), String(m.count), num(m.totalCents)].join(sep)),
    '',
    line([t('Tratamento'), t('Lançamentos'), t('Total')]),
    ...r.byTreatment.map((b) =>
      [text(treatmentName(b.treatment)), String(b.count), num(b.totalCents)].join(sep),
    ),
    '',
    line([
      t('Pessoa'),
      TREATMENT_LABELS.personal ?? '',
      TREATMENT_LABELS.dependent ?? '',
      t('Terceiros e reembolsáveis'),
    ]),
    ...r.byPerson.map((p) =>
      line([p.name ?? t('Sem pessoa'), p.personalCents, p.dependentCents, p.othersCents]),
    ),
  ];
  return rows.join('\r\n') + '\r\n';
}

function downloadCsv(r: Report) {
  // BOM para o Excel abrir os acentos certos.
  const blob = new Blob(['﻿', reportCsv(r)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${t('relatorio')}-${r.from}-${r.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
