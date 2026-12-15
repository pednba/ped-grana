import { TX_PAGE_MAX, type TxDetail } from '@ped/shared';
import { Button } from '@/components/ui/button';
import { t, tn } from '@/lib/i18n';
import { brl, dayMonth } from '@/lib/format';
import { monthShort } from '@/lib/months';
import { useTransactions } from '@/lib/queries';
import { TxLine } from './AccountStatement';

/** No pagamento de fatura: as compras da fatura que ele pagou, cada uma abrindo o lançamento. */
export function PaidStatement({ tx, onOpen }: { tx: TxDetail; onOpen: (id: string) => void }) {
  if (tx.paidStatement) return <Purchases statement={tx.paidStatement} onOpen={onOpen} />;
  return (
    <p className="rounded-xl bg-chip p-2.5 text-[13px] text-muted">
      {t('A fatura deste pagamento não foi importada. Importe a fatura em Faturas para ver as compras aqui.')}
    </p>
  );
}

function Purchases({
  statement: s,
  onOpen,
}: {
  statement: NonNullable<TxDetail['paidStatement']>;
  onOpen: (id: string) => void;
}) {
  const q = useTransactions(`statementId=${encodeURIComponent(s.id)}&limit=${TX_PAGE_MAX}`);
  // Os pagamentos que aparecem nesta fatura são da anterior: não são compras.
  const items = (q.data?.pages.flatMap((p) => p.items) ?? []).filter((x) => x.kind !== 'card_payment');
  return (
    <section aria-label={t('Compras da fatura paga')} className="flex flex-col">
      <span className="font-display font-bold">{t('Compras da fatura paga')}</span>
      <span className="text-xs text-muted">
        {[
          monthShort(s.referenceMonth),
          s.dueDate && t('vence {d}', { d: dayMonth(s.dueDate) }),
          s.totalCents != null && brl(s.totalCents),
          !q.isPending && !q.hasNextPage && tn(items.length, '{n} lançamento', '{n} lançamentos'),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {q.isPending ? (
        <p className="text-sm text-muted">{t('Carregando lançamentos…')}</p>
      ) : (
        <ul className="flex flex-col pt-1">
          {items.map((x) => (
            <TxLine key={x.id} tx={x} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <Button variant="ghost" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
          {t('Carregar mais')}
        </Button>
      )}
    </section>
  );
}
