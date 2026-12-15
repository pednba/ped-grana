import { STATEMENT_STATUS_LABELS, TX_PAGE_MAX, type ImportBatchInfo, type StatementInfo } from '@ped/shared';
import { ChevronDown, ChevronUp, FileUp } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { FormError } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import { t, tn } from '@/lib/i18n';
import { brl, dateTime, dayMonth } from '@/lib/format';
import { monthShort } from '@/lib/months';
import { K, useImports, useStatements, useTransactions } from '@/lib/queries';
import { useSave } from '@/lib/save';
import { TxLine } from './AccountStatement';
import { ImportSheet, IntegrityBadge } from './ImportSheet';
import { TxSheet } from './TxSheet';

const HISTORY_LIMIT = 10;
/** Meses de fatura mostrados de início; "Ver mais" acrescenta outros tantos. */
const MONTHS_STEP = 3;

/** Aba Faturas (1.3): faturas importadas com a conferência de total e o histórico de importações. */
export function Bills({ initialCardId = null }: { initialCardId?: string | null } = {}) {
  const statements = useStatements();
  const [importing, setImporting] = useState(false);
  const [cardFilter, setCardFilter] = useState<string | null>(initialCardId);
  const [monthsShown, setMonthsShown] = useState(MONTHS_STEP);
  const cards = [...new Map((statements.data ?? []).map((s) => [s.cardId, s.cardName])).entries()];
  const list = (statements.data ?? []).filter((s) => !cardFilter || s.cardId === cardFilter);
  // Agrupadas por mês de referência (a lista já vem do mais recente para o mais antigo).
  const byMonth = new Map<string, StatementInfo[]>();
  for (const s of list) byMonth.set(s.referenceMonth, [...(byMonth.get(s.referenceMonth) ?? []), s]);
  const months = [...byMonth.entries()];

  return (
    <div className="flex flex-col gap-3">
      <Card className="gap-0 p-0">
        <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
          <span className="font-display font-bold">{t('Faturas')}</span>
          <Button
            variant="ghost"
            onClick={() => setImporting(true)}
            aria-label={t('Importar fatura ou extrato')}
          >
            <FileUp size={16} /> {t('Importar')}
          </Button>
        </div>
        {cards.length > 1 && (
          <div
            className="flex gap-1.5 overflow-x-auto px-3.5 pb-2 [scrollbar-width:none]"
            role="group"
            aria-label={t('Cartão')}
          >
            {[[null, t('Todos')] as const, ...cards].map(([id, name]) => (
              <button
                key={id ?? 'all'}
                aria-pressed={cardFilter === id}
                onClick={() => setCardFilter(id)}
                className={cn(
                  'min-h-9 shrink-0 rounded-full px-3 text-[13px] whitespace-nowrap',
                  cardFilter === id ? 'bg-brand text-on-brand' : 'bg-chip',
                )}
              >
                {id ? shortCard(name) : name}
              </button>
            ))}
          </div>
        )}
        {statements.data?.length === 0 && (
          <p className="px-3.5 pb-3.5 text-sm text-muted">
            {t('Nenhuma fatura ainda. Exporte a fatura em Excel no app do Itaú e importe aqui.')}
          </p>
        )}
        {months.slice(0, monthsShown).map(([month, items]) => (
          <section key={month} aria-label={monthShort(month)}>
            <MonthHeader month={month} items={items} />
            {items.map((s) => (
              <StatementRow key={s.id} s={s} />
            ))}
          </section>
        ))}
        {months.length > monthsShown && (
          <div className="border-t border-line">
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => setMonthsShown(monthsShown + MONTHS_STEP)}
            >
              {t('Ver mais ({n} meses)', { n: months.length - monthsShown })}
            </Button>
          </div>
        )}
      </Card>

      <History />

      {importing && <ImportSheet onClose={() => setImporting(false)} />}
    </div>
  );
}

/** Nome curto do cartão para a lista: sem o banco no início nem a bandeira no fim. */
export function shortCard(name: string): string {
  const short = name
    .replace(/^\s*ita[uú]\s+/i, '')
    .replace(/\s+(mastercard|visa|elo|amex|american express|hipercard)\s*$/i, '')
    .trim();
  return short || name;
}

/** Cabeçalho do mês: o mês e a soma das faturas (quando há mais de uma). */
function MonthHeader({ month, items }: { month: string; items: StatementInfo[] }) {
  const sum = items.reduce((acc, s) => acc + (s.bankTotalCents ?? s.computedTotalCents ?? 0), 0);
  return (
    <div className="flex items-baseline justify-between gap-2 border-t border-line bg-chip/40 px-3.5 py-2">
      <span className="font-display font-bold">{monthShort(month)}</span>
      {items.length > 1 && <span className="num text-sm font-semibold">{brl(sum)}</span>}
    </div>
  );
}

/** Situação da fatura: verde = paga; dourado = aberta (ainda recebe compras); laranja = fechada a pagar. */
const STATUS_TONE = { open: 'brand', closed: 'warn', paid: 'rec', partially_paid: 'warn' } as const;
function StatusBadge({ status }: { status: string }) {
  const tone = STATUS_TONE[status as keyof typeof STATUS_TONE] ?? 'exc';
  const label = status === 'closed' ? t('Fechada · a pagar') : (STATEMENT_STATUS_LABELS[status] ?? status);
  return <Badge tone={tone}>{status === 'paid' ? `✓ ${label}` : label}</Badge>;
}

function StatementRow({ s }: { s: StatementInfo }) {
  const [open, setOpen] = useState(false);
  const total = s.bankTotalCents ?? s.computedTotalCents;
  return (
    <div className="border-t border-line">
      <button
        className="flex min-h-14 w-full items-center justify-between gap-2 px-3.5 py-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="flex flex-col">
          <span>
            <span className="sr-only">{monthShort(s.referenceMonth)} · </span>
            {shortCard(s.cardName)}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <StatusBadge status={s.status} />
            {s.dueDate ? t(s.status === 'paid' ? 'venceu {d}' : 'vence {d}', { d: dayMonth(s.dueDate) }) : ''}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <span className="flex flex-col items-end gap-0.5">
            <span className="num">{total == null ? '—' : brl(total)}</span>
            {/* "confere" fica só no detalhe: na lista, selo verde se confundia com "Paga". */}
            {s.integrity !== 'ok' && <IntegrityBadge integrity={s.integrity} />}
          </span>
          {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </span>
      </button>
      {open && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 px-3.5 pb-3.5 text-[13px]">
          <dt className="text-muted">{t('Cartão')}</dt>
          <dd className="text-right">{s.cardName}</dd>
          <dt className="text-muted">{t('Total do banco')}</dt>
          <dd className="num text-right">{s.bankTotalCents == null ? '—' : brl(s.bankTotalCents)}</dd>
          <dt className="text-muted">{t('Somado pelo app')}</dt>
          <dd className="num text-right">{s.computedTotalCents == null ? '—' : brl(s.computedTotalCents)}</dd>
          {s.paidCents != null && (
            <>
              <dt className="text-muted">{t('Pago')}</dt>
              <dd className="num text-right">{brl(s.paidCents)}</dd>
            </>
          )}
          {s.closingDate && (
            <>
              <dt className="text-muted">{t('Fechamento')}</dt>
              <dd className="num text-right">{dayMonth(s.closingDate)}</dd>
            </>
          )}
          <dt className="text-muted">{t('Conferência')}</dt>
          <dd className="text-right">
            <IntegrityBadge integrity={s.integrity} />
          </dd>
          <dt className="text-muted">{t('Lançamentos')}</dt>
          <dd className="num text-right">{s.transactions}</dd>
        </dl>
      )}
      {open && s.transactions > 0 && <StatementTxs statementId={s.id} />}
    </div>
  );
}

/** Lançamentos da fatura; cada um abre a edição. */
function StatementTxs({ statementId }: { statementId: string }) {
  const q = useTransactions(`statementId=${encodeURIComponent(statementId)}&limit=${TX_PAGE_MAX}`);
  const [txId, setTxId] = useState<string | null>(null);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="px-3.5 pb-3">
      {q.isPending ? (
        <p className="text-sm text-muted">{t('Carregando lançamentos…')}</p>
      ) : (
        <ul className="flex flex-col">
          {items.map((tx) => (
            <TxLine key={tx.id} tx={tx} onOpen={setTxId} />
          ))}
        </ul>
      )}
      {q.hasNextPage && (
        <Button variant="ghost" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
          {t('Carregar mais')}
        </Button>
      )}
      {txId && <TxSheet id={txId} onClose={() => setTxId(null)} />}
    </div>
  );
}

function History() {
  const imports = useImports();
  const [all, setAll] = useState(false);
  const undo = useSave([K.imports, K.statements, K.cards, K.accounts]);
  const list = imports.data ?? [];
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, HISTORY_LIMIT);
  return (
    <Card className="gap-0 p-0">
      <div className="px-3.5 pt-3 pb-2">
        <span className="font-display font-bold">{t('Importações')}</span>
      </div>
      {shown.map((b) => (
        <HistoryRow
          key={b.id}
          b={b}
          pending={undo.pending}
          onUndo={() => undo.run('POST', `/api/imports/${b.id}/undo`, { version: b.version })}
        />
      ))}
      <div className="px-3.5 pb-2">
        <FormError message={undo.error} />
      </div>
      {list.length > shown.length && (
        <Button variant="ghost" onClick={() => setAll(true)}>
          {t('Ver todas ({n})', { n: list.length })}
        </Button>
      )}
    </Card>
  );
}

function HistoryRow({ b, pending, onUndo }: { b: ImportBatchInfo; pending: boolean; onUndo: () => void }) {
  const undone = b.status === 'rolled_back';
  return (
    <div className="flex items-center justify-between gap-2 border-t border-line px-3.5 py-2">
      <div className="flex min-w-0 flex-col">
        <span className={cn('truncate text-sm', undone && 'text-muted line-through')}>
          {b.target ?? b.fileName ?? b.source}
        </span>
        <span className="text-xs text-muted">
          {dateTime(b.createdAt)}
          {b.counts ? ` · ${tn(b.counts.new, '{n} nova', '{n} novas')}` : ''}
          {b.counts?.known ? ` · ${tn(b.counts.known, '{n} já importada', '{n} já importadas')}` : ''}
        </span>
        {b.fileName && b.target && <span className="truncate text-xs text-muted">{b.fileName}</span>}
      </div>
      {undone ? (
        <Badge tone="exc">{t('desfeita')}</Badge>
      ) : b.undoable ? (
        <ConfirmButton
          label={t('Desfazer')}
          confirm={t('Desfazer mesmo?')}
          disabled={pending}
          onConfirm={onUndo}
        />
      ) : null}
    </div>
  );
}
