/**
 * Mais › Recorrentes (marco 4.2): assinaturas e contas fixas detectadas no histórico ou marcadas por você.
 * Sugestões para confirmar ou ignorar; ativas com a próxima data e o valor típico; avisos de cobrança que
 * não veio ou mudou de valor; total mensal estimado das ativas.
 */
import {
  RECURRENCE_CADENCE_LABELS,
  type RecurrenceCadence,
  type RecurrenceItem,
  type RecurrenceList,
} from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Repeat } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K } from '@/lib/queries';
import { useSave } from '@/lib/save';

export const RECURRENCES_KEY = ['recurrences'];
const KEYS = [RECURRENCES_KEY, K.transactions];

export const useRecurrences = () =>
  useQuery({ queryKey: RECURRENCES_KEY, queryFn: () => api<RecurrenceList>('/api/recurrences') });

/** 2026-12-04 → 04/12/2026 */
const fullDate = (d: string) => d.split('-').reverse().join('/');

/** Dica da entrada em Mais. */
export function recurrencesHint(list: RecurrenceList | undefined): string {
  if (!list) return t('assinaturas e contas fixas');
  const suggested = list.items.filter((i) => i.status === 'suggested').length;
  const alerts = list.items.filter((i) => i.status === 'active' && i.alerts.length).length;
  const parts = [
    suggested && tn(suggested, '{n} sugestão', '{n} sugestões'),
    alerts && tn(alerts, '{n} aviso', '{n} avisos'),
  ].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return list.monthlyActiveCents
    ? t('{v} por mês', { v: brl(list.monthlyActiveCents) })
    : t('assinaturas e contas fixas');
}

export function RecurrencesSheet({ onClose }: { onClose: () => void }) {
  const q = useRecurrences();
  const items = q.data?.items ?? [];
  const suggested = items.filter((i) => i.status === 'suggested');
  const active = items.filter((i) => i.status === 'active');
  const off = items.filter((i) => i.status === 'ended' || i.status === 'ignored');
  const [showOff, setShowOff] = useState(false);
  return (
    <Sheet title={t('Recorrentes')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        <FormError message={q.error?.message} />
        {q.data && (
          <Card className="gap-0.5">
            <span className="text-xs text-muted">{t('Total mensal estimado')}</span>
            <span className="font-display text-[32px] leading-tight font-extrabold text-desp tabular-nums">
              {brl(q.data.monthlyActiveCents)}
            </span>
            <span className="text-xs text-muted">
              {tn(active.length, '{n} recorrente ativa', '{n} recorrentes ativas')}
              {' · '}
              {t('semanais × 52/12, anuais ÷ 12')}
            </span>
          </Card>
        )}
        {q.data && !items.length && (
          <p className="text-sm text-muted">
            {t(
              'Nenhuma cobrança recorrente encontrada ainda. Com 3 cobranças do mesmo estabelecimento, de valor parecido e intervalo semanal, mensal ou anual (2, se anual), ela aparece aqui para você confirmar.',
            )}
          </p>
        )}
        {!!suggested.length && (
          <section className="flex flex-col gap-2" aria-label={t('Sugestões')}>
            <span className="text-xs font-semibold text-muted uppercase">{t('Sugestões')}</span>
            {suggested.map((r) => (
              <Suggestion key={r.id} r={r} />
            ))}
          </section>
        )}
        {!!active.length && (
          <section className="flex flex-col gap-2" aria-label={t('Ativas')}>
            <span className="text-xs font-semibold text-muted uppercase">{t('Ativas')}</span>
            <Card className="gap-0 p-0">
              {active.map((r) => (
                <ActiveRow key={r.id} r={r} />
              ))}
            </Card>
          </section>
        )}
        {!!off.length && (
          <section className="flex flex-col gap-2">
            <button
              aria-expanded={showOff}
              onClick={() => setShowOff(!showOff)}
              className="flex min-h-11 items-center gap-1 text-left text-xs font-semibold text-muted uppercase"
            >
              {showOff ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              {t('Encerradas e ignoradas ({n})', { n: off.length })}
            </button>
            {showOff && (
              <Card className="gap-0 p-0">
                {off.map((r) => (
                  <OffRow key={r.id} r={r} />
                ))}
              </Card>
            )}
          </section>
        )}
      </div>
    </Sheet>
  );
}

/** "Mensal · Cartão X · 3 cobranças" */
function meta(r: RecurrenceItem): string {
  return [RECURRENCE_CADENCE_LABELS[r.cadence], r.where, tn(r.occurrences, '{n} cobrança', '{n} cobranças')]
    .filter(Boolean)
    .join(' · ');
}

function AlertBadges({ r }: { r: RecurrenceItem }) {
  return (
    <>
      {r.alerts.includes('late') && <Badge tone="warn">{t('não veio')}</Badge>}
      {r.alerts.includes('changed') && <Badge tone="warn">{t('valor mudou')}</Badge>}
    </>
  );
}

function AlertText({ r }: { r: RecurrenceItem }) {
  if (!r.alerts.length) return null;
  return (
    <span className="text-xs text-warn">
      {[
        r.alerts.includes('late') &&
          r.nextDate &&
          t('Esperada em {d} e ainda não chegou.', { d: fullDate(r.nextDate) }),
        r.alerts.includes('changed') &&
          r.lastAmountCents !== null &&
          t('A última veio {v}; o valor típico é {typ}.', {
            v: brl(r.lastAmountCents),
            typ: brl(r.amountCents),
          }),
      ]
        .filter(Boolean)
        .join(' ')}
    </span>
  );
}

function Suggestion({ r }: { r: RecurrenceItem }) {
  const save = useSave(KEYS);
  return (
    <Card className="gap-2" role="group" aria-label={r.name}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{r.name}</span>
          <span className="text-xs text-muted">{meta(r)}</span>
          {r.nextDate && (
            <span className="text-xs text-muted">{t('Próxima: {d}', { d: fullDate(r.nextDate) })}</span>
          )}
        </div>
        <span className="font-display font-bold whitespace-nowrap tabular-nums">{brl(r.amountCents)}</span>
      </div>
      <AlertText r={r} />
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={save.pending}
          onClick={() =>
            save.run('PATCH', `/api/recurrences/${r.id}`, { version: r.version, action: 'confirm' })
          }
        >
          {t('É recorrente')}
        </Button>
        <Button
          disabled={save.pending}
          onClick={() =>
            save.run('PATCH', `/api/recurrences/${r.id}`, { version: r.version, action: 'ignore' })
          }
        >
          {t('Ignorar')}
        </Button>
      </div>
      <FormError message={save.error} />
    </Card>
  );
}

function ActiveRow({ r }: { r: RecurrenceItem }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const save = useSave(KEYS, () => setName(null));
  const patch = (body: object) =>
    save.run('PATCH', `/api/recurrences/${r.id}`, { version: r.version, ...body });
  return (
    <div className={cn('border-line [&+&]:border-t', r.alerts.length && 'border-l-4 border-l-warn')}>
      <button
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-2 px-3.5 py-2 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-center gap-1">
            <span className="truncate text-sm font-semibold">{r.name}</span>
            <AlertBadges r={r} />
          </span>
          <span className="text-xs text-muted">
            {r.nextDate ? t('Próxima: {d}', { d: fullDate(r.nextDate) }) : meta(r)}
            {' · '}
            {RECURRENCE_CADENCE_LABELS[r.cadence]}
          </span>
        </span>
        <span className="font-bold whitespace-nowrap tabular-nums">{brl(r.amountCents)}</span>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      {open && (
        <div className="flex flex-col gap-2 px-3.5 pb-3">
          <span className="text-xs text-muted">{meta(r)}</span>
          {r.lastDate && (
            <span className="text-xs text-muted">
              {t('Última: {d}', { d: fullDate(r.lastDate) })}
              {r.lastAmountCents !== null && ` · ${brl(r.lastAmountCents)}`}
            </span>
          )}
          <AlertText r={r} />
          {name !== null ? (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                patch({ name });
              }}
            >
              <Input
                aria-label={t('Nome')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="flex-1"
              />
              <Button variant="primary" type="submit" disabled={save.pending || !name.trim()}>
                {t('Salvar')}
              </Button>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setName(r.name)}>{t('Renomear')}</Button>
              <Button disabled={save.pending} onClick={() => patch({ action: 'end' })}>
                {t('Encerrar')}
              </Button>
            </div>
          )}
          <FormError message={save.error} />
        </div>
      )}
    </div>
  );
}

function OffRow({ r }: { r: RecurrenceItem }) {
  const save = useSave(KEYS);
  return (
    <div className="flex min-h-14 items-center gap-2 px-3.5 py-2 [&+&]:border-t [&+&]:border-line">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm">{r.name}</span>
        <span className="text-xs text-muted">
          {r.status === 'ended' ? t('Encerrada') : t('Ignorada')} · {brl(r.amountCents)}
        </span>
        <FormError message={save.error} />
      </span>
      <Button
        variant="ghost"
        disabled={save.pending}
        onClick={() =>
          save.run('PATCH', `/api/recurrences/${r.id}`, { version: r.version, action: 'reactivate' })
        }
      >
        {t('Reativar')}
      </Button>
    </div>
  );
}

/**
 * Botão "Marcar como recorrente" para a folha do lançamento (débitos): cria a recorrência a partir dele,
 * com as cobranças anteriores parecidas do mesmo estabelecimento.
 */
export function MarkRecurringButton({
  transactionId,
  cadence = 'monthly',
}: {
  transactionId: string;
  cadence?: RecurrenceCadence;
}) {
  const save = useSave(KEYS);
  return (
    <>
      <Button
        disabled={save.pending}
        onClick={() => save.run('POST', '/api/recurrences', { transactionId, cadence })}
      >
        <Repeat size={16} /> {t('Marcar como recorrente')}
      </Button>
      <FormError message={save.error} />
    </>
  );
}
