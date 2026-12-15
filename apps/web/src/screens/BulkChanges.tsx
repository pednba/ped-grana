import type { BulkChange, BulkChangeField } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { FormError } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { t, tn } from '@/lib/i18n';
import { brl, dateTime } from '@/lib/format';
import { K } from '@/lib/queries';
import { useSave } from '@/lib/save';

const FIELDS: Record<BulkChangeField, string> = {
  category: 'Categoria',
  treatment: 'Tratamento',
  person: 'Pessoa',
  review: 'Revisão',
  tags: 'Tags',
};

const useBulkChanges = () =>
  useQuery({
    queryKey: [...K.transactions, 'changes'],
    queryFn: () => api<BulkChange[]>('/api/transactions/changes'),
  });

/** Linha no alto da lista, no dia em que você altera vários de uma vez: o caminho de volta fica à vista. */
export function BulkUndoNotice({ onOpen }: { onOpen: () => void }) {
  const latest = useBulkChanges().data?.[0];
  if (!latest || Date.now() - Date.parse(latest.at) > 86_400_000) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line bg-chip px-4 py-1.5 text-[13px]">
      <span>
        {tn(latest.total, '{n} lançamento alterado de uma vez', '{n} lançamentos alterados de uma vez')}
      </span>
      <button className="min-h-9 shrink-0 font-semibold text-brand" onClick={onOpen}>
        {t('Ver e desfazer')}
      </button>
    </div>
  );
}

export function BulkChangesSheet({ onClose }: { onClose: () => void }) {
  const q = useBulkChanges();
  const undo = useSave([K.transactions, K.statements, K.reviews, K.dashboard]);
  return (
    <Sheet title={t('Desfazer alterações em lote')} onClose={onClose}>
      <p className="text-[13px] text-muted">
        {t(
          'Alterações feitas em vários lançamentos de uma vez nos últimos 7 dias. O que você mudou depois, um a um, fica como está.',
        )}
      </p>
      <FormError message={q.error?.message ?? undo.error} />
      {q.data?.length === 0 && <p className="text-sm">{t('Nada para desfazer.')}</p>}
      {q.data?.map((c) => (
        <section key={c.id} className="flex flex-col gap-1.5 rounded-xl border border-line p-2.5">
          <span className="font-display font-bold">
            {dateTime(c.at)} · {tn(c.total, '{n} lançamento', '{n} lançamentos')}
          </span>
          <span className="text-xs text-muted">
            {(Object.keys(FIELDS) as BulkChangeField[])
              .filter((f) => c.counts[f])
              .map((f) => `${t(FIELDS[f])}: ${c.counts[f]}`)
              .join(' · ')}
          </span>
          <ul className="flex flex-col gap-1">
            {c.examples.map((e, i) => (
              <li key={i} className="text-xs">
                <span className="break-words">
                  {e.description} · {brl(e.amountCents)}
                </span>
                {e.changes.map((x, j) => (
                  <span key={j} className="block text-muted">
                    {t(FIELDS[x.field])}: {t(x.before) || '—'} → {t(x.after) || '—'}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {c.total > c.examples.length && (
            <span className="text-xs text-muted">{t('e mais {n}', { n: c.total - c.examples.length })}</span>
          )}
          <ConfirmButton
            disabled={undo.pending}
            label={t('Desfazer ({n})', { n: c.total })}
            confirm={t('Confirmar')}
            onConfirm={() => undo.run('POST', `/api/transactions/changes/${c.id}/undo`, {})}
          />
        </section>
      ))}
    </Sheet>
  );
}
