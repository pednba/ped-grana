import { foldText, searchAmountRange } from '@ped/core';
import {
  REVIEW_REASON_LABELS,
  type AiReviewDetail,
  type ReviewBulkAction,
  type ReviewBulkResult,
  type ReviewItem,
} from '@ped/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { brl, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useReviews } from '@/lib/queries';
import { useSave } from '@/lib/save';
import { Chips } from './tx-common';
import { IncomingPixActions, OwnTransferActions } from './Transfers';
import { AiSuggestionActions } from './AiSuggestion';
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

type BankLine = { date: string; amountCents: number; memo: string };
const isLine = (v: unknown): v is BankLine =>
  !!v && typeof v === 'object' && typeof (v as BankLine).date === 'string';

/** "Lançamento mudou no banco": o que o extrato traz agora de diferente do que foi importado. */
function bankChange(item: ReviewItem): string | null {
  const d = item.detail ?? {};
  if (item.reason !== 'content_changed' || !isLine(d.now)) return null;
  const now = d.now;
  const before = isLine(d.before) ? d.before : null;
  const parts: string[] = [];
  if (!before || before.date !== now.date) parts.push(dayMonth(now.date));
  if (!before || before.amountCents !== now.amountCents)
    parts.push(`${now.amountCents > 0 ? '+ ' : ''}${brl(Math.abs(now.amountCents))}`);
  if (!before || before.memo !== now.memo) parts.push(`“${now.memo}”`);
  if (!parts.length) return null;
  return t('No banco agora: {what}', { what: parts.join(' · ') });
}

const isAi = (i: ReviewItem) => i.reason === 'ai_category_suggestion';

/**
 * Busca da fila: texto (descrição, quem enviou, cartão, motivo, categoria sugerida; sem acento) ou valor
 * ("4658,02", "R$ 4.658,02", "4658" = qualquer centavo desses reais), como a busca de Transações.
 */
export function reviewMatches(item: ReviewItem, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  const range = searchAmountRange(q);
  const amount = Math.abs(item.transaction?.amountCents ?? -1);
  if (range && amount >= range.min && amount <= range.max) return true;
  const d = item.detail ?? {};
  const hay = [
    item.transaction?.description ?? noTxText(item).title,
    item.transaction?.counterparty,
    item.card?.name,
    reasonLabel(item.reason),
    typeof d.categoryName === 'string' ? d.categoryName : null,
  ]
    .filter(Boolean)
    .join(' ');
  return foldText(hay).includes(foldText(q));
}

const suggestedName = (i: ReviewItem) =>
  typeof i.detail?.categoryName === 'string' ? i.detail.categoryName : t('Sem sugestão');

/** Agrupa e conta; os grupos maiores primeiro (empate: ordem alfabética do rótulo). */
function countBy(list: ReviewItem[], key: (i: ReviewItem) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const i of list) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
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
  const [search, setSearch] = useState('');
  // Seleção para a ação em massa (null = fora do modo de seleção).
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const all = useReviews();
  const q = useReviews(reason);
  const save = useSave([K.reviews, K.transactions]);

  // Motivos com mais itens primeiro, com a contagem no chip.
  const reasons = countBy(all.data?.items ?? [], (i) => i.reason);
  const loaded = q.data?.items;
  const found = useMemo(() => (loaded ?? []).filter((i) => reviewMatches(i, search)), [loaded, search]);
  // Sugestões da IA agrupadas pela categoria sugerida, as maiores primeiro: escolher uma e aceitar todas de uma vez.
  const suggested = countBy(found.filter(isAi), suggestedName);
  const [suggestedCat, setSuggestedCat] = useState('');
  const cat = suggested.some(([n]) => n === suggestedCat) ? suggestedCat : '';
  const items = cat ? found.filter((i) => isAi(i) && suggestedName(i) === cat) : found;
  // Só conta o que está na lista: mudar a busca ou o motivo não leva junto item escondido.
  const chosen = selected ? items.filter((i) => selected.has(i.id)) : [];
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const act = (item: ReviewItem, what: 'resolve' | 'dismiss') =>
    save.run('POST', `/api/reviews/${item.id}/${what}`, { version: item.version });
  const pix = items.filter((i) => i.reason === 'incoming_pix' && i.transaction);

  return (
    <>
      {/* O lançamento abre por cima; esta folha fica montada (invisível) e volta na mesma rolagem. */}
      <Sheet
        title={t('Revisão')}
        onClose={onClose}
        covered={!!openTx}
        header={
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-muted">
                {all.data
                  ? all.data.open === 0
                    ? t('Nada para revisar.')
                    : (search.trim() || cat) && q.data
                      ? t('{n} de {total} itens abertos', { n: items.length, total: all.data.open })
                      : tn(all.data.open, '{n} item aberto', '{n} itens abertos')
                  : t('Carregando…')}
              </p>
              {!!all.data?.open && (
                <button
                  className="min-h-9 px-1 text-sm font-semibold text-brand"
                  onClick={() => setSelected(selected ? null : new Set())}
                >
                  {selected ? t('Cancelar') : t('Selecionar')}
                </button>
              )}
            </div>
            {!!all.data?.open && (
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                />
                <Input
                  type="search"
                  aria-label={t('Buscar na revisão')}
                  placeholder={t('Buscar descrição, pessoa, categoria ou valor')}
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            )}
          </>
        }
        footer={
          selected && (
            <BulkBar
              items={items}
              chosen={chosen}
              onSelectAll={(all) => setSelected(new Set(all ? items.map((i) => i.id) : []))}
              onDone={() => setSelected(new Set())}
            />
          )
        }
      >
        {reasons.length > 1 && (
          <Chips
            label={t('Motivo')}
            single
            options={reasons.map(([r, n]) => [r, `${reasonLabel(r)} (${n})`] as const)}
            value={reason ? [reason] : []}
            onChange={(v) => setReason(v[0] ?? '')}
          />
        )}
        {suggested.length > 1 && (
          <Chips
            label={t('Categoria sugerida pela IA')}
            single
            options={suggested.slice(0, 12).map(([c, n]) => [c, `${c} (${n})`] as const)}
            value={cat ? [cat] : []}
            onChange={(v) => setSuggestedCat(v[0] ?? '')}
          />
        )}
        <FormError message={q.error?.message ?? save.error} />
        {!selected && pix.length > 1 && <BulkIncome ids={pix.map((i) => i.id)} />}
        {search.trim() && q.data && !items.length && (
          <p className="text-sm text-muted">{t('Nada na revisão com essa busca.')}</p>
        )}
        <ul aria-label={t('Itens de revisão')} className="flex flex-col gap-2">
          {items.map((item) => (
            <li
              key={item.id}
              className={cn(
                'flex flex-col gap-2 rounded-2xl border border-line p-3',
                selected?.has(item.id) && 'border-brand bg-brand-bg',
              )}
            >
              <div
                className="flex items-start justify-between gap-2"
                {...(selected && {
                  role: 'checkbox',
                  'aria-checked': selected.has(item.id),
                  tabIndex: 0,
                  onClick: () => toggle(item.id),
                  onKeyDown: (e: React.KeyboardEvent) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      toggle(item.id);
                    }
                  },
                })}
              >
                {selected && (
                  <span
                    aria-hidden
                    className={cn(
                      'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border',
                      selected.has(item.id) ? 'border-brand bg-brand text-on-brand' : 'border-line',
                    )}
                  >
                    {selected.has(item.id) && '✓'}
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col">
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
              {bankChange(item) && <p className="text-xs text-muted">{bankChange(item)}</p>}
              {!selected && item.reason === 'incoming_pix' && item.transaction && (
                <IncomingPixActions item={item} />
              )}
              {!selected && item.reason === 'possible_own_transfer' && <OwnTransferActions item={item} />}
              {isAi(item) &&
                (selected ? <AiSuggestionLine item={item} /> : <AiSuggestionActions item={item} />)}
              <div className={cn('flex flex-wrap gap-2', selected && 'hidden')}>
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
      {openTx && <TxSheet id={openTx} onClose={() => setOpenTx(null)} />}
    </>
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

const BULK_TEXT: Record<ReviewBulkAction, { button: string; confirm: string }> = {
  resolve: {
    button: 'Resolver ({n})',
    confirm: 'Marcar {n} itens como resolvidos. Os lançamentos não mudam; cada decisão fica no histórico.',
  },
  dismiss: {
    button: 'Descartar ({n})',
    confirm: 'Descartar {n} itens da revisão. Os lançamentos não mudam; cada decisão fica no histórico.',
  },
  ai_accept: {
    button: 'Aceitar sugestões ({n})',
    confirm:
      'Aceitar {n} sugestões da IA. Só recebem categoria os lançamentos ainda sem categoria (os que você já categorizou não mudam); lançamentos de terceiro ficam de fora. Cada decisão fica no histórico.',
  },
  ai_reject: {
    button: 'Recusar sugestões ({n})',
    confirm: 'Recusar {n} sugestões da IA. Nada muda nos lançamentos; cada decisão fica no histórico.',
  },
};

/**
 * Barra da ação em massa (embaixo da folha): selecionar todos da lista filtrada e decidir os selecionados de
 * uma vez, com confirmação. Cada item é decidido como o botão dele; o que não se aplica fica na fila.
 */
function BulkBar({
  items,
  chosen,
  onSelectAll,
  onDone,
}: {
  items: ReviewItem[];
  chosen: ReviewItem[];
  onSelectAll: (all: boolean) => void;
  onDone: () => void;
}) {
  const [confirm, setConfirm] = useState<ReviewBulkAction | null>(null);
  const [result, setResult] = useState<ReviewBulkResult | null>(null);
  const qc = useQueryClient();
  const ai = chosen.filter(isAi);
  const others = chosen.length - ai.length;
  const idsFor = (a: ReviewBulkAction) =>
    (a === 'resolve' ? chosen.filter((i) => !isAi(i)) : a === 'dismiss' ? chosen : ai).map((i) => i.id);
  const m = useMutation({
    mutationFn: (action: ReviewBulkAction) =>
      api<ReviewBulkResult>('/api/reviews/bulk', { method: 'POST', body: { action, ids: idsFor(action) } }),
    onSuccess: async (r) => {
      setResult(r);
      setConfirm(null);
      onDone();
      await Promise.all(
        [K.reviews, K.transactions, K.dashboard, K.ai].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
    },
  });
  const counts: Record<ReviewBulkAction, number> = {
    resolve: others,
    dismiss: chosen.length,
    ai_accept: ai.length,
    ai_reject: ai.length,
  };
  const allChosen = items.length > 0 && chosen.length === items.length;
  return (
    <div className="flex flex-col gap-2 text-sm" role="group" aria-label={t('Ação em massa')}>
      {result && (
        <span role="status">
          {tn(result.done, '{n} item decidido.', '{n} itens decididos.')}
          {result.changed > 0 &&
            ` ${tn(result.changed, '{n} lançamento categorizado.', '{n} lançamentos categorizados.')}`}
          {result.skipped > 0 &&
            ` ${tn(result.skipped, '{n} não se aplicava e ficou na fila.', '{n} não se aplicavam e ficaram na fila.')}`}
        </span>
      )}
      {confirm ? (
        <>
          <span>{t(BULK_TEXT[confirm].confirm, { n: counts[confirm] })}</span>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={m.isPending} onClick={() => m.mutate(confirm)}>
              {m.isPending ? t('Gravando…') : t('Confirmar ({n})', { n: counts[confirm] })}
            </Button>
            <Button onClick={() => setConfirm(null)}>{t('Cancelar')}</Button>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">{tn(chosen.length, '{n} selecionado', '{n} selecionados')}</span>
            <button
              className="min-h-9 px-1 font-semibold text-brand"
              disabled={!items.length}
              onClick={() => onSelectAll(!allChosen)}
            >
              {allChosen ? t('Limpar seleção') : t('Selecionar os {n} da lista', { n: items.length })}
            </button>
          </div>
          {chosen.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {(['ai_accept', 'ai_reject', 'resolve', 'dismiss'] as const)
                .filter((a) => counts[a] > 0)
                .map((a) => (
                  <Button
                    key={a}
                    variant={a === 'ai_accept' || (a === 'resolve' && !ai.length) ? 'primary' : undefined}
                    className="min-h-9 px-3"
                    onClick={() => {
                      setResult(null);
                      setConfirm(a);
                    }}
                  >
                    {t(BULK_TEXT[a].button, { n: counts[a] })}
                  </Button>
                ))}
            </div>
          )}
        </>
      )}
      <FormError message={m.error?.message ?? null} />
    </div>
  );
}

/** Sugestão da IA em uma linha (modo de seleção, sem os botões). */
function AiSuggestionLine({ item }: { item: ReviewItem }) {
  const d = item.detail as unknown as AiReviewDetail | null;
  if (!d?.categoryId) return null;
  return (
    <span className="text-xs text-muted">
      {t('A IA sugere')} <strong className="text-fg">{d.categoryName}</strong> (
      {t('{p}% de confiança', { p: Math.round(d.confidence * 100) })})
    </span>
  );
}
