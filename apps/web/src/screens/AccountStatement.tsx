/** Aba Contas (documento interno 2.9): extrato de uma conta, resumido no cartão aberto e completo numa folha. */
import type { DashboardBalance, TxItem } from '@ped/shared';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import { brl, dayMonth, moneyText, parseMoney } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useTransactions } from '@/lib/queries';
import { useSave } from '@/lib/save';

/** Hoje no fuso do aparelho (AAAA-MM-DD). */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Complemento do "em dd/mm" que diz de onde vem o saldo. */
export function balanceSourceHint(b: Pick<DashboardBalance, 'source' | 'adjustment'>): string {
  if (b.source === 'movements') return ` · ${t('pelos lançamentos')}`;
  if (b.source === 'adjustment' && b.adjustment)
    return ` · ${t('acertado em {d}', { d: dayMonth(b.adjustment.date) })}`;
  return '';
}

/**
 * Acertar o saldo: a partir do fim do dia escolhido o saldo passa a ser o valor informado (zerar = 0) e
 * segue somando os lançamentos seguintes. Nenhum lançamento é alterado; o acerto pode ser desfeito.
 */
export function BalanceAdjustSheet({
  account,
  balance,
  onClose,
}: {
  account: { id: string; name: string };
  balance: DashboardBalance | undefined;
  onClose: () => void;
}) {
  const [date, setDate] = useState(today());
  const [value, setValue] = useState('0,00');
  const [local, setLocal] = useState<string | null>(null);
  const save = useSave([K.dashboard], onClose);
  const submit = () => {
    const cents = parseMoney(value);
    if (cents === undefined) return setLocal(t('valor inválido'));
    if (date > today()) return setLocal(t('a data não pode ser futura'));
    setLocal(null);
    save.run('POST', `/api/accounts/${account.id}/balance`, { date, balanceCents: cents ?? 0 });
  };
  const adj = balance?.adjustment;
  return (
    <Sheet title={t('Acertar saldo · {name}', { name: account.name })} onClose={onClose}>
      <p className="text-sm text-muted">
        {t('Saldo atual')}{' '}
        <strong className="num text-fg">
          {balance?.balanceCents == null ? '—' : brl(balance.balanceCents)}
        </strong>
        {balance ? balanceSourceHint(balance) : ''}.{' '}
        {t(
          'O acerto não altera nenhum lançamento: a partir do fim do dia escolhido o saldo passa a ser o valor abaixo e segue com os lançamentos seguintes.',
        )}
      </p>
      <Field label={t('Data do acerto')}>
        {(id) => <DateInput id={id} max={today()} value={date} onChange={setDate} />}
      </Field>
      <Field label={t('Saldo nessa data')} hint={t('0,00 = zerar para acertar contas')}>
        {(id) => (
          <Input id={id} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
        )}
      </Field>
      <FormError message={local ?? save.error} />
      <Button disabled={save.pending} onClick={submit}>
        {parseMoney(value) === 0 || parseMoney(value) === null
          ? t('Zerar saldo')
          : t('Acertar em {v}', { v: moneyText(parseMoney(value) ?? 0) })}
      </Button>
      {adj && (
        <Button
          variant="ghost"
          disabled={save.pending}
          onClick={() => save.run('DELETE', `/api/accounts/${account.id}/balance/${adj.id}`)}
        >
          {t('Desfazer acerto de {d}', { d: dayMonth(adj.date) })}
        </Button>
      )}
    </Sheet>
  );
}

/** Quantos lançamentos aparecem no cartão aberto. */
export const RECENT = 8;

/** Linha de lançamento que abre a edição (extrato da conta e lançamentos da fatura). */
export function TxLine({ tx, onOpen }: { tx: TxItem; onOpen: (id: string) => void }) {
  const credit = tx.direction === 'credit';
  return (
    <li>
      <button
        onClick={() => onOpen(tx.id)}
        className="flex min-h-12 w-full items-center justify-between gap-2 border-t border-line py-1.5 text-left"
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm">{tx.counterparty ?? tx.description}</span>
          <span className="truncate text-xs text-muted">
            {dayMonth(tx.postingDate ?? tx.date)}
            {tx.categoryName ? ` · ${tx.categoryName}` : ''}
          </span>
        </span>
        <span className={cn('num text-sm whitespace-nowrap', credit && 'text-rec')}>
          {credit ? '+ ' : '− '}
          {brl(tx.amountCents)}
        </span>
      </button>
    </li>
  );
}

export function RecentStatement({
  accountId,
  onOpenTx,
  onFull,
}: {
  accountId: string;
  onOpenTx: (id: string) => void;
  onFull: () => void;
}) {
  const q = useTransactions(`accountIds=${accountId}&limit=${RECENT}`);
  const page = q.data?.pages[0];
  if (q.isPending) return <p className="text-sm text-muted">{t('Carregando extrato…')}</p>;
  if (!page?.items.length)
    return (
      <p className="text-sm text-muted">
        {t('Sem lançamentos. Importe o extrato OFX em Faturas › Importar.')}
      </p>
    );
  return (
    <div className="flex flex-col">
      <span className="text-[13px] font-semibold">{t('Últimos lançamentos')}</span>
      <ul className="mt-1 flex flex-col">
        {page.items.map((tx) => (
          <TxLine key={tx.id} tx={tx} onOpen={onOpenTx} />
        ))}
      </ul>
      {page.nextCursor && (
        <Button variant="ghost" onClick={onFull}>
          {t('Ver extrato completo')}
        </Button>
      )}
    </div>
  );
}

export function StatementSheet({
  accountId,
  name,
  onOpenTx,
  onClose,
}: {
  accountId: string;
  name: string;
  onOpenTx: (id: string) => void;
  onClose: () => void;
}) {
  const q = useTransactions(`accountIds=${accountId}&limit=100`);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const summary = q.data?.pages[0]?.summary;
  return (
    <Sheet title={t('Extrato · {name}', { name })} onClose={onClose}>
      {summary && (
        <p className="text-xs text-muted">
          {tn(summary.count, '{n} lançamento', '{n} lançamentos')} · {t('entradas')}{' '}
          <span className="num text-rec">{brl(summary.creditCents)}</span> · {t('saídas')}{' '}
          <span className="num">{brl(summary.debitCents)}</span>
        </p>
      )}
      <ul className="flex flex-col">
        {items.map((tx) => (
          <TxLine key={tx.id} tx={tx} onOpen={onOpenTx} />
        ))}
      </ul>
      {q.hasNextPage && (
        <Button variant="secondary" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? t('Carregando…') : t('Carregar mais')}
        </Button>
      )}
    </Sheet>
  );
}
