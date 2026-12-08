/**
 * Mais › Acerto com terceiros: quanto cada pessoa cadastrada como Terceiro gastou nas suas faturas, quanto
 * mandou de volta e o saldo, mês a mês. Os Pix recebidos que parecem dela (mesmo nome ou valor igual à parte
 * dela numa fatura perto do vencimento) aparecem em cima, para confirmar com um toque.
 */
import type { ThirdPartyInfo, ThirdPartyItem, ThirdPartySuggestion } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormError } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl, dayMonth } from '@/lib/format';
import { t } from '@/lib/i18n';
import { monthShort } from '@/lib/months';
import { K, useThirdParties } from '@/lib/queries';
import { useSave } from '@/lib/save';

const KEYS = [K.thirdParties, K.reviews, K.transactions, K.rules, K.dashboard];

/** "Rosângela te deve R$ 150,00" / "Quitado" / "Você deve R$ 40,00 a ela" */
export function balanceText(name: string, cents: number): string {
  if (cents > 0) return t('{name} te deve {v}', { name, v: brl(cents) });
  if (cents < 0) return t('Você deve {v} a {name}', { name, v: brl(-cents) });
  return t('Quitado');
}

export function ThirdPartiesSheet({ onClose }: { onClose: () => void }) {
  const q = useThirdParties();
  const s = q.data;
  return (
    <Sheet title={t('Acerto com terceiros')} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        <FormError message={q.error?.message} />
        {s && !s.people.length && (
          <p className="text-sm text-muted">
            {t(
              'Ninguém cadastrado como Terceiro. Em Mais › Pessoas, cadastre quem usa seu cartão e te paga depois (por exemplo, um adicional da sua mãe) com o papel “Terceiro”. As compras dela passam a entrar aqui, e os Pix que ela mandar abatem o saldo.',
            )}
          </p>
        )}
        {!!s?.suggestions.length && (
          <section className="flex flex-col gap-2" aria-label={t('Pix que parecem de terceiros')}>
            <span className="text-xs font-semibold text-muted uppercase">{t('Pix para confirmar')}</span>
            {s.suggestions.map((x) => (
              <Suggestion key={x.reviewId} s={x} />
            ))}
          </section>
        )}
        {s?.people.map((p) => (
          <PersonCard key={p.personId} p={p} />
        ))}
      </div>
    </Sheet>
  );
}

function Suggestion({ s }: { s: ThirdPartySuggestion }) {
  const [rule, setRule] = useState(true);
  const save = useSave(KEYS);
  return (
    <Card className="gap-2" role="group" aria-label={`Pix ${s.description}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{s.description}</span>
          <span className="text-xs text-muted">
            {dayMonth(s.date)} · {s.why}
          </span>
        </div>
        <span className="font-display font-bold whitespace-nowrap text-rec tabular-nums">
          {brl(s.amountCents)}
        </span>
      </div>
      {s.counterparty && (
        <label className="flex min-h-9 items-center gap-1.5 text-[13px]">
          <input
            type="checkbox"
            className="size-4 accent-brand"
            checked={rule}
            onChange={(e) => setRule(e.target.checked)}
          />
          {t('Sempre que vier de “{name}”', { name: s.counterparty })}
        </label>
      )}
      <div>
        <Button
          variant="primary"
          disabled={save.pending}
          onClick={() =>
            save.run('POST', `/api/reviews/${s.reviewId}/incoming-pix`, {
              version: s.reviewVersion,
              choice: 'third_party',
              personId: s.personId,
              rule: rule && !!s.counterparty,
            })
          }
        >
          {t('É de {name}', { name: s.personName })}
        </Button>
      </div>
      <FormError message={save.error} />
    </Card>
  );
}

function PersonCard({ p }: { p: ThirdPartyInfo }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card className="gap-2 p-0" role="group" aria-label={p.name}>
      <div className="flex flex-col gap-0.5 px-3.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-display font-bold">{p.name}</span>
          <Badge tone={p.balanceCents > 0 ? 'warn' : p.balanceCents < 0 ? 'desp' : 'rec'}>
            {p.balanceCents ? (p.balanceCents > 0 ? t('Em aberto') : t('Pagou a mais')) : t('Quitado')}
          </Badge>
        </div>
        <span className="text-sm">{balanceText(p.name, p.balanceCents)}</span>
        <span className="text-xs text-muted">
          {p.lastPayment
            ? t('Último pagamento: {v} em {d}', {
                v: brl(p.lastPayment.amountCents),
                d: dayMonth(p.lastPayment.date),
              })
            : t('Nenhum pagamento registrado ainda.')}
        </span>
        {p.notThirdPartyCount > 0 && (
          <span className="text-xs text-warn">
            {p.notThirdPartyCount === 1
              ? t('1 lançamento dela não está como Terceiro e ficou fora da conta.')
              : t('{n} lançamentos dela não estão como Terceiro e ficaram fora da conta.', {
                  n: p.notThirdPartyCount,
                })}
          </span>
        )}
      </div>
      {p.months.length ? (
        <ul className="flex flex-col pb-1">
          {p.months.map((m) => (
            <li key={m.month} className="border-t border-line">
              <button
                aria-expanded={open === m.month}
                onClick={() => setOpen(open === m.month ? null : m.month)}
                className="flex min-h-11 w-full items-center gap-2 px-3.5 text-left text-sm"
              >
                {open === m.month ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                <span className="w-14 font-semibold">{monthShort(m.month)}</span>
                <span className="flex-1 text-xs text-muted tabular-nums">
                  {t('gastou {spent} · pagou {paid}', { spent: brl(m.spentCents), paid: brl(m.paidCents) })}
                </span>
                <span className="font-bold tabular-nums">{brl(m.balanceCents)}</span>
              </button>
              {open === m.month && <MonthItems personId={p.personId} month={m.month} />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-3.5 pb-3 text-xs text-muted">{t('Nada lançado para ela ainda.')}</p>
      )}
    </Card>
  );
}

const TYPE_LABEL: Record<ThirdPartyItem['type'], string> = {
  purchase: 'compra',
  refund: 'estorno',
  payment: 'pagamento',
};

function MonthItems({ personId, month }: { personId: string; month: string }) {
  const q = useQuery({
    queryKey: [...K.thirdParties, personId, month],
    queryFn: () => api<ThirdPartyItem[]>(`/api/third-parties/${personId}/items?month=${month}`),
  });
  if (q.isLoading) return <p className="px-3.5 pb-2 text-xs text-muted">{t('Carregando…')}</p>;
  return (
    <ul
      className="flex flex-col gap-1 px-3.5 pb-2"
      aria-label={t('Lançamentos de {month}', { month: monthShort(month) })}
    >
      {q.data?.map((i) => (
        <li key={i.id} className="flex justify-between gap-2 text-xs">
          <span className="min-w-0 truncate">
            {dayMonth(i.date)} · {i.description}
            <span className="text-muted">
              {' '}
              · {t(TYPE_LABEL[i.type])}
              {i.where ? ` · ${i.where}` : ''}
            </span>
          </span>
          <span className={`whitespace-nowrap tabular-nums ${i.type === 'purchase' ? '' : 'text-rec'}`}>
            {i.type === 'purchase' ? '' : '−'}
            {brl(i.amountCents)}
          </span>
        </li>
      ))}
      <FormError message={q.error?.message} />
    </ul>
  );
}
