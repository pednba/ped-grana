import { REVIEW_REASON_LABELS, type AiReviewDetail, type ReviewItem } from '@ped/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useReviews } from '@/lib/queries';
import { useSave } from '@/lib/save';
import { Chips } from './tx-common';
import { IncomingPixActions, OwnTransferActions } from './Transfers';
import { TxSheet } from './TxSheet';

const reasonLabel = (r: string) => REVIEW_REASON_LABELS[r] ?? r;
/** Tipos de plástico (em português; t() na hora de exibir). */
const PLASTIC_LABELS: Record<string, string> = {
  physical: 'cartão físico',
  additional: 'cartão adicional',
  virtual_recurring: 'cartão virtual',
  virtual_temporary: 'cartão virtual temporário',
};

/** Título e linha de apoio de um item sem lançamento (hoje: final de cartão novo). */
function noTxText(item: ReviewItem): { title: string; sub: string | null } {
  const d = item.detail ?? {};
  if (item.reason === 'unknown_plastic' && typeof d.last4 === 'string') {
    const kind = t(PLASTIC_LABELS[String(d.kind)] ?? 'cartão');
    const who = typeof d.person === 'string' && d.person ? d.person : t('sem pessoa definida');
    return {
      title: `${t('Final {last4}', { last4: d.last4 })}${item.card ? ` · ${item.card.name}` : ''}`,
      sub: t('Novo {kind}, cadastrado sozinho na importação ({who}). Confira em Cartões e resolva.', {
        kind,
        who,
      }),
    };
  }
  return { title: t('Sem lançamento'), sub: null };
}

/** Fila de revisão (sino do cabeçalho e Mais): resolver, descartar ou abrir o lançamento. */
export function ReviewSheet({
  onClose,
  initialReason = '',
}: {
  onClose: () => void;
  initialReason?: string;
}) {
  const [reason, setReason] = useState(initialReason);
  const [openTx, setOpenTx] = useState<string | null>(null);
  const all = useReviews();
  const q = useReviews(reason);
  const save = useSave([K.reviews, K.transactions]);

  // Com o lançamento aberto, a folha dele fica no lugar desta; ao fechar, volta para a fila.
  if (openTx) return <TxSheet id={openTx} onClose={() => setOpenTx(null)} />;

  const reasons = [...new Set((all.data?.items ?? []).map((i) => i.reason))].sort((a, b) =>
    reasonLabel(a).localeCompare(reasonLabel(b)),
  );
  const items = q.data?.items ?? [];
  const act = (item: ReviewItem, what: 'resolve' | 'dismiss') =>
    save.run('POST', `/api/reviews/${item.id}/${what}`, { version: item.version });
  const pix = items.filter((i) => i.reason === 'incoming_pix' && i.transaction);

  return (
    <Sheet title={t('Revisão')} onClose={onClose}>
      <p className="text-sm text-muted">
        {all.data
          ? all.data.open === 0
            ? t('Nada para revisar.')
            : tn(all.data.open, '{n} item aberto', '{n} itens abertos')
          : t('Carregando…')}
      </p>
      {reasons.length > 1 && (
        <Chips
          label={t('Motivo')}
          single
          options={reasons.map((r) => [r, reasonLabel(r)] as const)}
          value={reason ? [reason] : []}
          onChange={(v) => setReason(v[0] ?? '')}
        />
      )}
      <FormError message={q.error?.message ?? save.error} />
      {pix.length > 1 && <BulkIncome ids={pix.map((i) => i.id)} />}
      <ul aria-label={t('Itens de revisão')} className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-2 rounded-2xl border border-line p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[15px] font-semibold">
                  {item.transaction?.description ?? noTxText(item).title}
                </span>
                {item.transaction ? (
                  <span className="text-xs text-muted">{dayMonth(item.transaction.date)}</span>
                ) : (
                  noTxText(item).sub && <span className="text-xs text-muted">{noTxText(item).sub}</span>
                )}
              </div>
              {item.transaction && (
                <span
                  className={`font-display font-bold tabular-nums whitespace-nowrap ${item.transaction.direction === 'credit' ? 'text-rec' : ''}`}
                >
                  {item.transaction.direction === 'credit' ? '+ ' : ''}
                  {brl(item.transaction.amountCents)}
                </span>
              )}
            </div>
            <div>
              <Badge tone="warn">{reasonLabel(item.reason)}</Badge>
            </div>
            {item.reason === 'incoming_pix' && item.transaction && <IncomingPixActions item={item} />}
            {item.reason === 'possible_own_transfer' && <OwnTransferActions item={item} />}
            {item.reason === 'ai_category_suggestion' && <AiSuggestionActions item={item} />}
            <div className="flex flex-wrap gap-2">
              {item.reason !== 'ai_category_suggestion' && (
                <Button variant="primary" disabled={save.pending} onClick={() => act(item, 'resolve')}>
                  {t('Resolver')}
                </Button>
              )}
              <Button disabled={save.pending} onClick={() => act(item, 'dismiss')}>
                {t('Descartar')}
              </Button>
              {item.transaction && (
                <Button variant="ghost" onClick={() => setOpenTx(item.transaction!.id)}>
                  {t('Abrir lançamento')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** "Marcar todos como receita": fecha de uma vez os Pix recebidos da lista, com confirmação. */
function BulkIncome({ ids }: { ids: string[] }) {
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () =>
      api<{ decided: number }>('/api/reviews/incoming-pix/bulk-income', { method: 'POST', body: { ids } }),
    onSuccess: async (r) => {
      setDone(r.decided);
      setConfirm(false);
      await Promise.all(
        [K.reviews, K.transactions, K.dashboard].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
    },
  });
  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-chip p-3 text-sm">
      {done !== null && (
        <span role="status">
          {tn(done, '{n} Pix marcado como receita.', '{n} Pix marcados como receita.')}
        </span>
      )}
      {confirm ? (
        <>
          <span>
            {t(
              'Os {n} Pix recebidos da lista viram receita. Reembolsos, estornos e transferências suas decida um a um antes. Cada decisão fica no histórico.',
              { n: ids.length },
            )}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={m.isPending} onClick={() => m.mutate()}>
              {m.isPending ? t('Marcando…') : t('Confirmar ({n})', { n: ids.length })}
            </Button>
            <Button onClick={() => setConfirm(false)}>{t('Cancelar')}</Button>
          </div>
        </>
      ) : (
        <Button onClick={() => setConfirm(true)}>
          {t('Marcar os {n} Pix recebidos como receita', { n: ids.length })}
        </Button>
      )}
      <FormError message={m.error?.message ?? null} />
    </div>
  );
}

/** Sugestão da IA abaixo do limite de confiança: aceitar (vale para todos do estabelecimento) ou recusar. */
export function AiSuggestionActions({ item }: { item: ReviewItem }) {
  const save = useSave([K.reviews, K.transactions, K.dashboard, K.ai]);
  const d = item.detail as unknown as AiReviewDetail | null;
  if (!d?.categoryId) return null;
  const decide = (accept: boolean) =>
    save.run('POST', `/api/reviews/${item.id}/ai-category`, { version: item.version, accept });
  return (
    <div
      className="flex flex-col gap-2 rounded-xl bg-ai-bg p-2.5"
      role="group"
      aria-label={t('Sugestão da IA')}
    >
      <span className="text-sm">
        {t('A IA sugere')} <strong>{d.categoryName}</strong>{' '}
        <span className="text-xs text-muted">
          ({t('{p}% de confiança', { p: Math.round(d.confidence * 100) })}
          {d.count > 1 ? ` · ${t('vale para os {n} lançamentos deste estabelecimento', { n: d.count })}` : ''}
          )
        </span>
      </span>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={save.pending} onClick={() => decide(true)}>
          {t('Aceitar')}
        </Button>
        <Button disabled={save.pending} onClick={() => decide(false)}>
          {t('Não é isso')}
        </Button>
      </div>
      <FormError message={save.error} />
    </div>
  );
}
