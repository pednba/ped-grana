import { LABELS, type Account, type Card as CardT, type Dashboard, type Plastic } from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, ChevronDown, ChevronRight, ChevronUp, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { brl, dayMonth } from '@/lib/format';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';
import { currentMonth } from '@/lib/months';
import { K, useAccounts, useCards, usePeople, useTransfers } from '@/lib/queries';
import { AccountForm, CardForm, PlasticForm } from './AccountForms';
import { BalanceAdjustSheet, balanceSourceHint, RecentStatement, StatementSheet } from './AccountStatement';
import { BankProductsPicker } from './BankProducts';
import { TransfersSheet } from './Transfers';
import { TxSheet } from './TxSheet';

type Editing =
  | { kind: 'account'; account?: Account }
  | { kind: 'card'; card?: CardT }
  | { kind: 'plastic'; card: CardT; plastic?: Plastic }
  | null;

export function Accounts({ initialOpen = null }: { initialOpen?: string | null } = {}) {
  const cards = useCards();
  const accounts = useAccounts();
  const people = usePeople();
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [editing, setEditing] = useState<Editing>(null);
  const personName = (id: string | null) => people.data?.find((p) => p.id === id)?.name;
  const close = () => setEditing(null);
  const [statement, setStatement] = useState<{ id: string; name: string } | null>(null);
  const [txId, setTxId] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<{ id: string; name: string } | null>(null);
  const [transfers, setTransfers] = useState(false);
  // Chegando por atalho (Início ou sino): rola até a conta aberta.
  const loaded = !!accounts.data;
  useEffect(() => {
    if (loaded && initialOpen)
      document.getElementById(`conta-${initialOpen}`)?.scrollIntoView?.({ block: 'start' });
  }, [loaded, initialOpen]);
  const tr = useTransfers().data;
  const trHint = tr
    ? [
        tr.suggested.length && t('{n} sugeridas', { n: tr.suggested.length }),
        tr.waiting.length && t('{n} sem par', { n: tr.waiting.length }),
        tr.confirmed.length && t('{n} confirmadas', { n: tr.confirmed.length }),
      ]
        .filter(Boolean)
        .join(' · ') || t('nenhuma ainda')
    : '';
  // Saldo de cada conta hoje: o mesmo cálculo do Início, filtrando todas as contas.
  const ids = accounts.data?.map((a) => a.id).join(',') ?? '';
  const month = currentMonth();
  const balances = useQuery({
    queryKey: [...K.dashboard, 'balances', ids, month],
    queryFn: () => api<Dashboard>(`/api/dashboard?from=${month}&to=${month}&accountIds=${ids}`),
    enabled: ids.length > 0,
  });
  // Mesma ordem do Início: contas correntes primeiro, depois do maior saldo para o menor.
  const pos = new Map(balances.data?.balances.map((b, i) => [b.accountId, i]));
  const ordered = accounts.data
    ? [...accounts.data].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9))
    : undefined;

  return (
    <div className="flex flex-col gap-3">
      <Card className="gap-0 p-0">
        <div className="flex items-center justify-between px-3.5 pt-2">
          <span className="font-display font-bold">{t('Cartões')}</span>
          <Button variant="ghost" className="px-2" onClick={() => setEditing({ kind: 'card' })}>
            <Plus size={16} /> {t('Cartão')}
          </Button>
        </div>
        {cards.data?.length === 0 && (
          <p className="px-3.5 pb-3.5 text-sm text-muted">
            {t('Nenhum cartão. Cadastre o primeiro com os finais que aparecem na fatura.')}
          </p>
        )}
        {cards.data?.map((c) => {
          const isOpen = open === c.id;
          return (
            <div key={c.id} className="border-t border-line">
              <button
                className="flex min-h-14 w-full items-center justify-between gap-2 px-3.5 py-2 text-left"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : c.id)}
              >
                <span className="flex flex-col">
                  <span className={cn(c.status !== 'active' && 'text-muted line-through')}>{c.name}</span>
                  <span className="text-xs text-muted">
                    {t('final {n}', { n: c.last4Main })}
                    {c.brand ? ` · ${c.brand}` : ''}
                    {c.status !== 'active' ? ` · ${LABELS.cardStatus[c.status]}` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-2 text-right text-xs text-muted">
                  <span>
                    {t('fecha {d}', { d: dayMonth(c.next.closingDate) })}
                    <br />
                    {t('vence {d}', { d: dayMonth(c.next.dueDate) })}
                  </span>
                  {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </span>
              </button>
              {isOpen && (
                <div className="flex flex-col gap-3 px-3.5 pb-3.5">
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
                    <dt className="text-muted">{t('Melhor dia de compra')}</dt>
                    <dd className="num text-right">
                      {t('{d} ({n} dias para pagar)', {
                        d: dayMonth(c.next.bestPurchaseDay),
                        n: c.next.daysToPay,
                      })}
                    </dd>
                    <dt className="text-muted">{t('Regra')}</dt>
                    <dd className="text-right">
                      {t('vence dia {due}, fecha {n} dias antes', {
                        due: c.dueDay,
                        n: c.closingDaysBeforeDue,
                      })}
                    </dd>
                    {c.limitCents != null && (
                      <>
                        <dt className="text-muted">{t('Limite')}</dt>
                        <dd className="num text-right">{brl(c.limitCents)}</dd>
                      </>
                    )}
                    <dt className="text-muted">{t('Titular')}</dt>
                    <dd className="text-right">{personName(c.holderPersonId) ?? '—'}</dd>
                    <dt className="text-muted">{t('Paga pela conta')}</dt>
                    <dd className="text-right">
                      {accounts.data?.find((a) => a.id === c.paymentAccountId)?.name ?? '—'}
                    </dd>
                  </dl>
                  <div>
                    <span className="text-[13px] font-semibold">{t('Finais')}</span>
                    <ul className="mt-1 flex flex-wrap gap-1.5">
                      {c.plastics.map((p) => (
                        <li key={p.id}>
                          <button
                            onClick={() => setEditing({ kind: 'plastic', card: c, plastic: p })}
                            className={cn(
                              'min-h-9 rounded-full border px-3 text-[13px]',
                              p.personId &&
                                people.data?.find((x) => x.id === p.personId)?.role === 'dependent'
                                ? 'border-dep text-dep'
                                : 'border-line',
                              !p.active && 'opacity-50 line-through',
                            )}
                          >
                            <span className="num">{p.last4}</span> · {LABELS.plasticKind[p.kind]}
                            {p.personId ? ` · ${personName(p.personId)}` : ''}
                          </button>
                        </li>
                      ))}
                      <li>
                        <button
                          onClick={() => setEditing({ kind: 'plastic', card: c })}
                          className="flex min-h-9 items-center gap-1 rounded-full border border-dashed border-line px-3 text-[13px] text-brand"
                        >
                          <Plus size={14} /> {t('final')}
                        </button>
                      </li>
                    </ul>
                  </div>
                  <Button onClick={() => setEditing({ kind: 'card', card: c })}>{t('Editar cartão')}</Button>
                </div>
              )}
            </div>
          );
        })}
      </Card>

      <Card className="gap-0 p-0">
        <div className="flex items-center justify-between px-3.5 pt-2">
          <span className="font-display font-bold">{t('Contas')}</span>
          <Button variant="ghost" className="px-2" onClick={() => setEditing({ kind: 'account' })}>
            <Plus size={16} /> {t('Conta')}
          </Button>
        </div>
        {accounts.data?.length === 0 && (
          <p className="px-3.5 pb-3.5 text-sm text-muted">
            {t('Nenhuma conta. Cadastre a conta corrente que paga as faturas.')}
          </p>
        )}
        {ordered?.map((a) => {
          const isOpen = open === a.id;
          const bal = balances.data?.balances.find((b) => b.accountId === a.id);
          return (
            <div key={a.id} id={`conta-${a.id}`} className="scroll-mt-2 border-t border-line">
              <button
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : a.id)}
                className="flex min-h-14 w-full items-center justify-between gap-2 px-3.5 py-2 text-left"
              >
                <span className="flex min-w-0 flex-col">
                  <span className={cn(!a.active && 'text-muted line-through')}>{a.name}</span>
                  <span className="truncate text-xs text-muted">
                    {a.institutionName} · {LABELS.accountKind[a.kind]}
                    {a.branch ? ` · ${t('ag. {n}', { n: a.branch })}` : ''}
                    {a.numberMasked ? ` · ${a.numberMasked}` : ''}
                    {personName(a.ownerPersonId) ? ` · ${personName(a.ownerPersonId)}` : ''}
                    {a.showOnHome ? '' : ` · ${t('fora do Início')}`}
                  </span>
                </span>
                <span className="flex items-center gap-2 text-right">
                  {bal?.balanceCents != null && (
                    <span className="flex flex-col">
                      <span className={cn('num text-sm font-semibold', bal.balanceCents < 0 && 'text-desp')}>
                        {brl(bal.balanceCents)}
                      </span>
                      {bal.asOfDate && (
                        <span className="text-xs text-muted">
                          {t('em {d}', { d: dayMonth(bal.asOfDate) })}
                          {balanceSourceHint(bal)}
                        </span>
                      )}
                    </span>
                  )}
                  {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </span>
              </button>
              {isOpen && (
                <div className="flex flex-col gap-3 px-3.5 pb-3.5">
                  <RecentStatement
                    accountId={a.id}
                    onOpenTx={setTxId}
                    onFull={() => setStatement({ id: a.id, name: a.name })}
                  />
                  <BankProductsPicker key={a.version} account={a} />
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" onClick={() => setAdjusting({ id: a.id, name: a.name })}>
                      {t('Acertar saldo')}
                    </Button>
                    <Button onClick={() => setEditing({ kind: 'account', account: a })}>
                      {t('Editar conta')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </Card>

      <Card className="gap-0 p-0">
        <button
          onClick={() => setTransfers(true)}
          className="flex min-h-14 w-full items-center justify-between gap-2 px-3.5 py-2 text-left"
        >
          <span className="flex items-center gap-2">
            <ArrowLeftRight size={18} className="text-brand" />
            <span className="flex flex-col">
              <span className="font-display font-bold">{t('Transferências entre contas')}</span>
              <span className="text-xs text-muted">{trHint}</span>
            </span>
          </span>
          <ChevronRight size={16} className="text-muted" />
        </button>
      </Card>
      <p className="px-1 text-xs text-muted">
        {t(
          'Para importar o extrato OFX da conta, use Faturas › Importar. O saldo vem do último extrato importado, do último acerto ou do saldo inicial, mais os lançamentos depois dele; sem nenhum deles, é a soma dos lançamentos (transferências inclusive).',
        )}
      </p>

      {statement && (
        <StatementSheet
          accountId={statement.id}
          name={statement.name}
          onOpenTx={setTxId}
          onClose={() => setStatement(null)}
        />
      )}
      {adjusting && (
        <BalanceAdjustSheet
          account={adjusting}
          balance={balances.data?.balances.find((b) => b.accountId === adjusting.id)}
          onClose={() => setAdjusting(null)}
        />
      )}
      {txId && <TxSheet id={txId} onClose={() => setTxId(null)} />}
      {transfers && <TransfersSheet onClose={() => setTransfers(false)} />}
      {editing?.kind === 'account' && <AccountForm account={editing.account} onClose={close} />}
      {editing?.kind === 'card' && <CardForm card={editing.card} onClose={close} />}
      {editing?.kind === 'plastic' && (
        <PlasticForm card={editing.card} plastic={editing.plastic} onClose={close} />
      )}
    </div>
  );
}
