/**
 * Transferências entre contas próprias (marco 1.5d): sugestões para confirmar, o que aguarda a outra perna
 * (com vínculo manual), as confirmadas e as contrapartes marcadas como "minhas contas". Também exporta as
 * ações que a fila de revisão usa para "Pix recebido" e "possível transferência".
 */
import {
  INCOMING_PIX_LABELS,
  INCOMING_PIX_RULE_CHOICES,
  type IncomingPixChoice,
  type ReviewItem,
  type RuleInfo,
  type TransferLegInfo,
  type TransferLinkInfo,
  type TxPage,
} from '@ped/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl, dayMonth } from '@/lib/format';
import { t } from '@/lib/i18n';
import { K, usePeople, useRules, useTransferCandidates, useTransfers } from '@/lib/queries';
import { useSave } from '@/lib/save';

const KEYS = [K.transfers, K.reviews, K.transactions, K.rules, K.thirdParties, K.dashboard];

function Leg({ leg }: { leg: TransferLegInfo }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-semibold">{leg.description}</span>
        <span className="text-xs text-muted">
          {dayMonth(leg.date)} · {leg.where}
        </span>
      </div>
      <span
        className={`font-display font-bold whitespace-nowrap tabular-nums ${leg.direction === 'credit' ? 'text-rec' : ''}`}
      >
        {leg.direction === 'credit' ? '+ ' : '− '}
        {brl(leg.amountCents)}
      </span>
    </div>
  );
}

function Pair({ link, children }: { link: TransferLinkInfo; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 rounded-2xl border border-line p-3">
      <Leg leg={link.out} />
      <span className="text-xs text-muted">{t('↓ entrou em')}</span>
      <Leg leg={link.in} />
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </li>
  );
}

/** Escolhe a outra perna de um lançamento sem par e cria o vínculo manual. */
function LinkPicker({ leg, onDone }: { leg: TransferLegInfo; onDone: () => void }) {
  const q = useTransferCandidates(leg.id);
  const save = useSave(KEYS, onDone);
  const link = (other: TransferLegInfo) =>
    save.run('POST', '/api/transfers', {
      outId: leg.direction === 'debit' ? leg.id : other.id,
      inId: leg.direction === 'debit' ? other.id : leg.id,
    });
  const items = q.data ?? [];
  return (
    <div
      className="flex flex-col gap-2"
      role="group"
      aria-label={t('Vincular {desc}', { desc: leg.description })}
    >
      <span className="text-xs text-muted">
        {q.isLoading
          ? t('Procurando…')
          : items.length
            ? t('Mesmo valor, sentido oposto, até 10 dias de diferença:')
            : t('Nenhum lançamento compatível ainda. A outra conta pode não ter sido importada.')}
      </span>
      <FormError message={q.error?.message ?? save.error} />
      {items.map((c) => (
        <button
          key={c.id}
          type="button"
          disabled={save.pending}
          onClick={() => link(c)}
          className="rounded-xl border border-line p-2 text-left hover:bg-chip"
          aria-label={t('Vincular a {desc} de {date}', { desc: c.description, date: dayMonth(c.date) })}
        >
          <Leg leg={c} />
        </button>
      ))}
    </div>
  );
}

/** Regras do tipo "contraparte X é minha conta". */
export function ownAccountRules(rules: RuleInfo[]): { rule: RuleInfo; name: string }[] {
  const out: { rule: RuleInfo; name: string }[] = [];
  for (const r of rules) {
    if (r.isSystem) continue;
    const c = r.conditions as { field?: string; op?: string; value?: unknown };
    const isTransfer = r.actions.some((a) => a.type === 'set_treatment' && a.treatment === 'transfer');
    if (c.field === 'counterparty' && c.op === 'equals' && typeof c.value === 'string' && isTransfer) {
      out.push({ rule: r, name: c.value });
    }
  }
  return out;
}

function OwnCounterparties() {
  const rules = useRules();
  const [name, setName] = useState('');
  const save = useSave(KEYS, () => setName(''));
  const list = ownAccountRules(rules.data ?? []);
  const add = () => {
    const v = name.trim();
    if (!v) return;
    void save.run('POST', '/api/rules', {
      name: `Minha conta: "${v.slice(0, 50)}"`,
      conditions: { field: 'counterparty', op: 'equals', value: v },
      actions: [{ type: 'set_treatment', treatment: 'transfer' }],
      applyMode: 'retroactive',
      justification: 'Contraparte é uma conta minha.',
    });
  };
  return (
    <section className="flex flex-col gap-2" aria-label={t('Contrapartes que são minhas contas')}>
      <h3 className="font-display font-bold">{t('Contrapartes que são minhas contas')}</h3>
      <p className="text-xs text-muted">
        {t(
          'O nome como aparece no extrato (ex.: “PEDRO P” em “PIX TRANSF PEDRO P”). Lançamentos com essa contraparte viram transferência, e o par é confirmado sem perguntar. Pix e TED com o seu nome completo (como está em Pessoas) já são reconhecidos sozinhos.',
        )}
      </p>
      <ul className="flex flex-col gap-1">
        {list.map(({ rule, name: n }) => (
          <li key={rule.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="truncate">{n}</span>
            <Button
              variant="ghost"
              disabled={save.pending}
              aria-label={t('Remover {name}', { name: n })}
              onClick={() => save.run('DELETE', `/api/rules/${rule.id}`, { version: rule.version })}
            >
              {t('Remover')}
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex items-end gap-2">
        <Field label={t('Contraparte')}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />}
        </Field>
        <Button disabled={save.pending || !name.trim()} onClick={add}>
          {t('Adicionar')}
        </Button>
      </div>
      <FormError message={save.error} />
    </section>
  );
}

export function TransfersSheet({ onClose }: { onClose: () => void }) {
  const q = useTransfers();
  const save = useSave(KEYS);
  const [picking, setPicking] = useState<string | null>(null);
  const d = q.data;
  const act = (link: TransferLinkInfo, what: 'confirm' | 'reject') =>
    save.run('POST', `/api/transfers/${link.id}/${what}`, { version: link.version });

  return (
    <Sheet title={t('Transferências')} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          'Dinheiro que só mudou de conta: não é despesa nem receita. Pares com o mesmo valor, em contas suas e com até 2 dias úteis de diferença são sugeridos aqui.',
        )}
      </p>
      <FormError message={q.error?.message ?? save.error} />

      <section className="flex flex-col gap-2" aria-label={t('Sugestões')}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display font-bold">
            {t('Sugestões')} {d ? `(${d.suggested.length})` : ''}
          </h3>
          {d && d.suggested.length > 1 && (
            <Button
              disabled={save.pending}
              onClick={() =>
                save.run('POST', '/api/transfers/confirm-bulk', {
                  items: d.suggested.map((s) => ({ id: s.id, version: s.version })),
                })
              }
            >
              {t('Confirmar todas ({n})', { n: d.suggested.length })}
            </Button>
          )}
        </div>
        {d && !d.suggested.length && <p className="text-sm text-muted">{t('Nenhuma sugestão aberta.')}</p>}
        <ul className="flex flex-col gap-2">
          {d?.suggested.map((s) => (
            <Pair key={s.id} link={s}>
              <Button variant="primary" disabled={save.pending} onClick={() => act(s, 'confirm')}>
                {t('É transferência')}
              </Button>
              <Button disabled={save.pending} onClick={() => act(s, 'reject')}>
                {t('Não é')}
              </Button>
            </Pair>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-label={t('Aguardando contraparte')}>
        <h3 className="font-display font-bold">
          {t('Aguardando contraparte')} {d ? `(${d.waiting.length})` : ''}
        </h3>
        <p className="text-xs text-muted">
          {t(
            'Transferências e pagamentos de fatura sem a outra perna. Ela aparece quando a outra conta (ou a fatura) for importada; ou vincule à mão.',
          )}
        </p>
        <ul className="flex flex-col gap-2">
          {d?.waiting.map((w) => (
            <li key={w.id} className="flex flex-col gap-2 rounded-2xl border border-line p-3">
              <Leg leg={w} />
              {w.kind === 'card_payment' && (
                <div>
                  <Badge tone="brand">{t('Pagamento de fatura')}</Badge>
                </div>
              )}
              {picking === w.id ? (
                <LinkPicker leg={w} onDone={() => setPicking(null)} />
              ) : (
                <div>
                  <Button variant="ghost" onClick={() => setPicking(w.id)}>
                    {t('Vincular…')}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-label={t('Confirmadas')}>
        <h3 className="font-display font-bold">{t('Confirmadas')}</h3>
        {d && !d.confirmed.length && <p className="text-sm text-muted">{t('Nenhuma ainda.')}</p>}
        <ul className="flex flex-col gap-2">
          {d?.confirmed.map((c) => (
            <Pair key={c.id} link={c}>
              <Button variant="ghost" disabled={save.pending} onClick={() => act(c, 'reject')}>
                {t('Desfazer vínculo')}
              </Button>
            </Pair>
          ))}
        </ul>
      </section>

      <OwnCounterparties />
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Ações usadas pela fila de revisão

/** Par sugerido de um item "possível transferência entre contas próprias". */
export function OwnTransferActions({ item }: { item: ReviewItem }) {
  const q = useTransfers();
  const save = useSave(KEYS);
  const linkId = (item.detail as { linkId?: string } | null)?.linkId;
  const link = q.data?.suggested.find((s) => s.id === linkId);
  if (!link) return null;
  const other = link.out.id === item.transaction?.id ? link.in : link.out;
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={t('Par sugerido')}>
      <span className="text-xs text-muted">{t('Par sugerido:')}</span>
      <Leg leg={other} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={save.pending}
          onClick={() => save.run('POST', `/api/transfers/${link.id}/confirm`, { version: link.version })}
        >
          {t('É transferência')}
        </Button>
        <Button
          disabled={save.pending}
          onClick={() => save.run('POST', `/api/transfers/${link.id}/reject`, { version: link.version })}
        >
          {t('Não é')}
        </Button>
      </div>
      <FormError message={save.error} />
    </div>
  );
}

/** As decisões de 1 clique do Pix recebido; reembolso pede a despesa e "de terceiro", a pessoa. */
export function IncomingPixActions({ item }: { item: ReviewItem }) {
  const [rule, setRule] = useState(false);
  const [refund, setRefund] = useState(false);
  const [third, setThird] = useState(false);
  const save = useSave(KEYS);
  const thirds = (usePeople().data ?? []).filter((p) => p.role === 'third_party' && p.active);
  const cp = item.transaction?.counterparty;
  const expenses = useQuery({
    queryKey: [...K.transactions, 'reimbursable'],
    queryFn: () => api<TxPage>('/api/transactions?treatments=reimbursable,third_party&limit=50'),
    enabled: refund,
  });
  const decide = (choice: IncomingPixChoice, extra: { relatedId?: string; personId?: string } = {}) =>
    save.run('POST', `/api/reviews/${item.id}/incoming-pix`, {
      version: item.version,
      choice,
      ...extra,
      rule: rule && INCOMING_PIX_RULE_CHOICES.includes(choice),
    });
  const debits = (expenses.data?.items ?? []).filter((x) => x.direction === 'debit');
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={t('Decisão do Pix recebido')}>
      <div className="flex flex-wrap gap-2">
        {(['income', 'reimbursement', 'own_transfer', 'refund', 'third_party'] as const).map((c) => (
          <Button
            key={c}
            variant={c === 'income' ? 'primary' : 'secondary'}
            disabled={save.pending}
            aria-pressed={c === 'reimbursement' ? refund : c === 'third_party' ? third : undefined}
            onClick={() =>
              c === 'reimbursement'
                ? (setRefund(!refund), setThird(false))
                : c === 'third_party'
                  ? (setThird(!third), setRefund(false))
                  : decide(c)
            }
          >
            {INCOMING_PIX_LABELS[c]}
          </Button>
        ))}
      </div>
      {cp && (
        <label className="flex min-h-9 items-center gap-1.5 text-[13px]">
          <input
            type="checkbox"
            className="size-4 accent-brand"
            checked={rule}
            onChange={(e) => setRule(e.target.checked)}
          />
          {t('Sempre que vier de “{cp}” (receita, transferência própria ou terceiro vira regra)', { cp })}
        </label>
      )}
      {third && (
        <div className="flex flex-col gap-1" role="group" aria-label={t('Quem mandou o Pix')}>
          <span className="text-xs text-muted">
            {thirds.length
              ? t('Quem mandou? O valor entra no acerto dela, fora das receitas.')
              : t('Cadastre a pessoa como Terceiro em Mais › Pessoas primeiro.')}
          </span>
          <div className="flex flex-wrap gap-2">
            {thirds.map((p) => (
              <Button
                key={p.id}
                disabled={save.pending}
                onClick={() => decide('third_party', { personId: p.id })}
              >
                {p.name}
              </Button>
            ))}
          </div>
        </div>
      )}
      {refund && (
        <div className="flex flex-col gap-1" role="group" aria-label={t('Despesa reembolsada')}>
          <span className="text-xs text-muted">
            {expenses.isLoading
              ? t('Carregando…')
              : debits.length
                ? t('Qual despesa foi reembolsada?')
                : t('Nenhuma despesa marcada como reembolsável ou de terceiro. Marque a despesa primeiro.')}
          </span>
          {debits.map((x) => (
            <button
              key={x.id}
              type="button"
              disabled={save.pending}
              onClick={() => decide('reimbursement', { relatedId: x.id })}
              className="flex justify-between gap-2 rounded-xl border border-line p-2 text-left text-sm hover:bg-chip"
            >
              <span className="truncate">
                {dayMonth(x.date)} · {x.description}
              </span>
              <span className="font-bold whitespace-nowrap tabular-nums">{brl(x.amountCents)}</span>
            </button>
          ))}
        </div>
      )}
      <FormError message={save.error ?? expenses.error?.message} />
    </div>
  );
}
