/**
 * Futuras faturas › Compras parceladas (documento interno 2.7): parcela n de N, valor, faltam e última fatura.
 * Tocar numa compra abre a edição da última parcela lançada; fechar a edição volta à lista.
 */
import { useState } from 'react';
import { Sheet } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import { t, tn } from '@/lib/i18n';
import { brl, dayMonth } from '@/lib/format';
import { monthShort } from '@/lib/months';
import { useCards, useInstallments } from '@/lib/queries';
import { TxSheet } from './TxSheet';

export function InstallmentsSheet({ onClose }: { onClose: () => void }) {
  const [cardId, setCardId] = useState<string | null>(null);
  const cards = useCards().data?.filter((c) => c.status !== 'cancelled') ?? [];
  const q = useInstallments(cardId ? `cardIds=${cardId}` : '');
  const items = q.data?.items ?? [];
  const [openTx, setOpenTx] = useState<string | null>(null);

  const chip = (id: string | null, label: string) => (
    <button
      key={id ?? 'all'}
      aria-pressed={cardId === id}
      onClick={() => setCardId(id)}
      className={cn(
        'min-h-9 rounded-full border px-3 text-[13px] whitespace-nowrap',
        cardId === id ? 'border-brand bg-brand-bg font-semibold text-brand' : 'border-line',
      )}
    >
      {label}
    </button>
  );

  // Frase inteira traduzida; o valor em negrito entra no lugar de {amount}.
  const [left, right] = tn(
    items.length,
    'Faltam {amount} em {n} compra',
    'Faltam {amount} em {n} compras',
  ).split('{amount}');

  return (
    <>
      {/* O lançamento abre por cima; esta folha fica montada (invisível) e volta na mesma rolagem. */}
      <Sheet title={t('Compras parceladas')} onClose={onClose} covered={!!openTx}>
        {cards.length > 1 && (
          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4" role="group" aria-label={t('Cartão')}>
            {chip(null, t('Todos'))}
            {cards.map((c) => chip(c.id, c.name))}
          </div>
        )}
        {q.data && (
          <p className="text-sm">
            {left}
            <strong className="num">{brl(q.data.totalRemainingCents)}</strong>
            {right}
          </p>
        )}
        {q.isPending && <p className="text-sm text-muted">{t('Carregando…')}</p>}
        {q.data && !items.length && (
          <p className="text-sm text-muted">{t('Nenhuma compra parcelada em curso.')}</p>
        )}
        <ul className="flex flex-col gap-2">
          {items.map((i) => (
            <li key={i.groupId}>
              <button
                className="flex w-full flex-col gap-1.5 rounded-2xl border border-line p-3 text-left hover:bg-chip"
                aria-label={t('{name}: abrir lançamento', { name: i.description })}
                onClick={() => setOpenTx(i.txId)}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold">{i.description}</span>
                    <span className="truncate text-xs text-muted">
                      {i.cardName} · {dayMonth(i.purchaseDate)}
                      {i.dependent ? ` · ${t('dependente')}` : ''}
                      {i.categoryName ? ` · ${i.categoryName}` : ''}
                    </span>
                  </span>
                  <span className="flex flex-col items-end">
                    <span className="num font-display font-bold whitespace-nowrap">
                      {brl(i.remainingCents)}
                    </span>
                    <span className="text-[11px] whitespace-nowrap text-muted">{t('a pagar')}</span>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"
                    role="progressbar"
                    aria-label={t('Parcela {n} de {total}', { n: i.lastNumber, total: i.total })}
                    aria-valuemin={0}
                    aria-valuemax={i.total}
                    aria-valuenow={i.lastNumber}
                  >
                    <div className="h-full bg-gold" style={{ width: `${(i.lastNumber / i.total) * 100}%` }} />
                  </div>
                  <span className="num text-xs text-muted">
                    {i.lastNumber}/{i.total}
                  </span>
                </div>
                <div className="flex justify-between gap-2 text-xs text-muted">
                  <span className="num">
                    {i.total}× {brl(i.installmentCents)} · {t('total')} {brl(i.totalCents)}
                  </span>
                  <span>{t('última em {month}', { month: monthShort(i.lastMonth) })}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
      {openTx && <TxSheet id={openTx} onClose={() => setOpenTx(null)} />}
    </>
  );
}
