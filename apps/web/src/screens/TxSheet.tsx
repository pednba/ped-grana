import {
  CATEGORY_SCOPE_LABELS,
  KIND_LABELS,
  REVIEW_REASON_LABELS,
  TREATMENT_LABELS,
  type CategoryChangeResult,
  type CategoryScope,
  type CategoryUndoResult,
  type SameNameField,
  type SameNameFieldBody,
  type SameNameInfo,
  type TxDetail,
  type TxPatch,
} from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError, Segmented, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { t, tn } from '@/lib/i18n';
import { brl, dateTime, dayMonth, moneyText, parseMoney } from '@/lib/format';
import { K, useCategories, usePeople, useTags, useTransaction } from '@/lib/queries';
import { newRow } from '@/lib/rule-form';
import { useSave } from '@/lib/save';
import { patchedFields, writeTx } from '@/lib/tx-write';
import { CategoryQuickAdd } from './CategoryQuickAdd';
import { AiSuggestionActions } from './AiSuggestion';
import { Attachments } from './Attachments';
import { WhereWereYou } from './Timeline';
import { PaidStatement } from './PaidStatement';
import { MarkRecurringButton } from './Recurrences';
import { RuleEditor, type RuleSeed } from './Rules';
import { RuleCreated, SuggestionNotice } from './RuleSuggestions';
import { actorLabel, categoryOptions, Chips, fieldLabel, StatusBadges, TreatmentBadge } from './tx-common';

/** Folha de detalhe (DESIGN.md): cada campo grava ao mudar, com a versão que a tela viu. */
export function TxSheet({ id, onClose }: { id: string; onClose: () => void }) {
  // Desmembramento: a folha navega entre o original e as partes sem fechar.
  // O mesmo vale para as compras abertas de dentro de um pagamento de fatura; "Voltar" desfaz um passo.
  const [trail, setTrail] = useState([id]);
  const current = trail[trail.length - 1]!;
  const q = useTransaction(current);
  const [seed, setSeed] = useState<RuleSeed | null>(null);
  const [ruleSaved, setRuleSaved] = useState(false);
  // "Criar regra" troca esta folha pelo editor; ao fechar o editor, volta para o lançamento (com a confirmação, se gravou).
  if (seed)
    return (
      <RuleEditor
        seed={seed}
        onClose={() => setSeed(null)}
        onSaved={() => {
          setSeed(null);
          setRuleSaved(true);
        }}
      />
    );
  return (
    <Sheet title={t('Lançamento')} onClose={onClose}>
      {trail.length > 1 && (
        <button
          type="button"
          onClick={() => setTrail(trail.slice(0, -1))}
          className="self-start text-sm font-semibold text-brand"
        >
          ‹ {t('Voltar')}
        </button>
      )}
      {ruleSaved && <RuleCreated />}
      {q.isLoading && <p className="text-sm text-muted">{t('Carregando…')}</p>}
      <FormError message={q.error?.message} />
      {q.data && (
        <TxEditor
          key={q.data.id}
          tx={q.data}
          onClose={onClose}
          onCreateRule={setSeed}
          onOpen={(next) => setTrail([...trail, next])}
        />
      )}
    </Sheet>
  );
}

/** Gravações do `useSave` neste lançamento entram na fila dele, com a versão mais nova (ver tx-write). */
function useQueuedTx(tx: TxDetail) {
  const qc = useQueryClient();
  return (body: unknown, send: (body: unknown) => Promise<unknown>) =>
    writeTx(qc, tx, patchedFields(body as object), (version) => send({ ...(body as object), version }));
}

function TxEditor({
  tx,
  onClose,
  onCreateRule,
  onOpen,
}: {
  tx: TxDetail;
  onClose: () => void;
  onCreateRule: (seed: RuleSeed) => void;
  onOpen: (id: string) => void;
}) {
  const people = usePeople();
  const tags = useTags();
  const queued = useQueuedTx(tx);
  const save = useSave([K.transactions, K.statements, K.reviews], undefined, queued);
  const remove = useSave([K.transactions, K.statements], onClose, queued);
  const review = useSave([K.transactions, K.statements, K.reviews], onClose, queued);
  const patch = (body: Omit<TxPatch, 'version'>) =>
    save.run('PATCH', `/api/transactions/${tx.id}`, { ...body, version: tx.version });
  useAutoReview(tx, save.pending, (reviewed) => patch({ reviewed }));
  const busy = save.pending || tx.deleted;
  const part = tx.split?.parent ?? null;
  const manual = tx.origin === 'manual' && !part;
  const hasParts = !!tx.split?.parts.length;
  const systemTreatment = tx.kind === 'card_payment';
  const tagIds = tx.tags.map((t) => t.id);
  const openReviews = tx.reviews.filter((r) => r.status === 'open');
  // A sugestão da IA aparece com a categoria e os botões de aceitar ou recusar, como na Revisão.
  const aiReviews = tx.deleted
    ? []
    : openReviews.filter((r) => r.reason === 'ai_category_suggestion' && r.detail?.categoryId);
  const otherReviews = openReviews.filter((r) => !aiReviews.includes(r));

  return (
    <>
      <div className="flex flex-col gap-1">
        <span className="font-display text-[15px] font-bold break-words">{tx.description}</span>
        <span
          className={`font-display text-[28px] font-extrabold tabular-nums ${tx.direction === 'credit' ? 'text-rec' : ''}`}
        >
          {tx.direction === 'credit' ? '+ ' : ''}
          {brl(tx.amountCents)}
        </span>
        <span className="text-xs text-muted">
          {[
            KIND_LABELS[tx.kind] ?? tx.kind,
            tx.installment && t('parcela {n}', { n: tx.installment }),
            tx.cardName &&
              (tx.plasticLast4
                ? t('{card} · final {last4}', { card: tx.cardName, last4: tx.plasticLast4 })
                : tx.cardName),
            tx.accountName,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="text-xs text-muted">
          {t('Competência {d}', { d: `${dayMonth(tx.date)}/${tx.date.slice(0, 4)}` })}
          {tx.purchaseDate &&
            tx.purchaseDate !== tx.date &&
            ` · ${t('compra {d}', { d: dayMonth(tx.purchaseDate) })}`}
          {tx.postingDate &&
            tx.postingDate !== tx.date &&
            ` · ${t('lançada {d}', { d: dayMonth(tx.postingDate) })}`}
        </span>
        {part && (
          <button
            type="button"
            onClick={() => onOpen(part.id)}
            className="self-start text-left text-xs text-muted underline decoration-dotted underline-offset-2"
          >
            {t('Parte de “{desc}” ({total})', { desc: part.description, total: brl(part.totalCents) })}
          </button>
        )}
        <div className="flex flex-wrap gap-1 pt-1">
          <TreatmentBadge treatment={tx.treatment} />
          <StatusBadges tx={tx} />
        </div>
      </div>

      {otherReviews.length > 0 && (
        <div className="rounded-xl border border-warn p-2.5 text-[13px] text-warn" role="note">
          {otherReviews.map((r) => REVIEW_REASON_LABELS[r.reason] ?? r.reason).join(' · ')}
        </div>
      )}
      {aiReviews.map((r) => (
        <AiSuggestionActions key={r.id} item={r} />
      ))}
      {tx.kind === 'card_payment' && !tx.deleted && <PaidStatement tx={tx} onOpen={onOpen} />}

      {manual && !tx.deleted && <ManualFields tx={tx} busy={busy} patch={patch} lockAmount={hasParts} />}
      {part && !tx.deleted && <PartFields tx={tx} busy={busy} patch={patch} />}

      <CategoryField tx={tx} busy={busy} onCreateRule={onCreateRule} />
      <ScopedField
        tx={tx}
        field="treatment"
        label={t('Tratamento')}
        hint={
          systemTreatment
            ? t('Pagamento de fatura é sempre transferência entre suas contas.')
            : tx.treatmentLocked
              ? t('Definido por você: regras não mudam este lançamento.')
              : undefined
        }
        disabled={busy || systemTreatment}
        value={tx.treatment}
        options={Object.entries(TREATMENT_LABELS)}
        noun={t('tratamento')}
      />
      <ScopedField
        tx={tx}
        field="person"
        label={t('Pessoa')}
        disabled={busy}
        value={tx.personId ?? ''}
        options={[['', t('Ninguém')], ...(people.data ?? []).map((p) => [p.id, p.name] as [string, string])]}
        noun={t('pessoa')}
      />
      <Chips
        label={t('Tags')}
        options={(tags.data ?? []).map((t) => [t.id, t.name] as const)}
        value={tagIds}
        onChange={(v) => !busy && patch({ tagIds: v })}
      />
      <Notes
        key={tx.notes ?? ''}
        initial={tx.notes ?? ''}
        disabled={busy}
        onSave={(notes) => patch({ notes })}
      />
      <FormError message={save.error ?? remove.error} />

      <div className="flex flex-wrap gap-2">
        {tx.reviewStatus === 'pending' && !tx.deleted && (
          <Button
            variant="primary"
            disabled={busy || review.pending}
            onClick={() =>
              review.run('PATCH', `/api/transactions/${tx.id}`, { reviewed: true, version: tx.version })
            }
          >
            {t('Marcar como revisado')}
          </Button>
        )}
        {tx.deleted ? (
          <Button
            disabled={remove.pending}
            onClick={() => remove.run('POST', `/api/transactions/${tx.id}/restore`, { version: tx.version })}
          >
            {t('Restaurar')}
          </Button>
        ) : (
          <ConfirmButton
            label={t('Excluir')}
            confirm={t('Excluir mesmo?')}
            disabled={remove.pending}
            onConfirm={() => remove.run('DELETE', `/api/transactions/${tx.id}`, { version: tx.version })}
          />
        )}
      </div>

      {!part && !tx.deleted && (hasParts || !systemTreatment) && <SplitSection tx={tx} onOpen={onOpen} />}
      {!tx.deleted && tx.direction === 'debit' && !tx.recurrenceId && (
        <MarkRecurringButton transactionId={tx.id} />
      )}
      <WhereWereYou day={tx.purchaseDate ?? tx.date} />
      <Attachments transactionId={tx.id} disabled={tx.deleted} />
      <Sources tx={tx} />
      <History tx={tx} />
    </>
  );
}

/** O que você edita na folha; mudou algo em relação à abertura, o lançamento conta como revisado. */
const editable = (x: TxDetail) =>
  JSON.stringify([
    x.categoryId,
    x.treatment,
    x.personId ?? null,
    x.tags.map((g) => g.id).sort(),
    x.notes ?? '',
    x.description,
    x.amountCents,
    x.direction,
    x.date,
  ]);

/**
 * Lançamento aberto pendente de revisão: ao mudar qualquer campo, passa a revisado (sem fechar a folha); se
 * os campos voltam a ser os da abertura (você desfez), volta à revisão. Uma tentativa por versão.
 */
function useAutoReview(tx: TxDetail, saving: boolean, mark: (reviewed: boolean) => void) {
  const start = useRef(tx.reviewStatus === 'pending' && !tx.deleted ? editable(tx) : null);
  const marked = useRef(false);
  const tried = useRef(tx.version);
  useEffect(() => {
    if (start.current === null || saving || tx.deleted || tried.current === tx.version) return;
    tried.current = tx.version;
    const changed = editable(tx) !== start.current;
    if (changed && tx.reviewStatus === 'pending') {
      marked.current = true;
      mark(true);
    } else if (!changed && marked.current && tx.reviewStatus === 'reviewed') {
      marked.current = false;
      mark(false);
    }
  });
}

function ManualFields({
  tx,
  busy,
  patch,
  lockAmount = false,
}: {
  tx: TxDetail;
  busy: boolean;
  patch: (b: Omit<TxPatch, 'version'>) => void;
  /** Desmembrado: valor e sentido ficam presos às partes. */
  lockAmount?: boolean;
}) {
  const [description, setDescription] = useState(tx.description);
  const [amount, setAmount] = useState(moneyText(tx.amountCents));
  const [date, setDate] = useState(tx.date);
  const cents = parseMoney(amount);
  const dirty = description.trim() !== tx.description || cents !== tx.amountCents || date !== tx.date;
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line p-3">
      <Segmented
        label={t('Sentido')}
        value={tx.direction}
        options={[
          ['debit', t('Saída')],
          ['credit', t('Entrada')],
        ]}
        onChange={(direction) => !busy && !lockAmount && patch({ direction })}
      />
      <Field label={t('Descrição')}>
        {(fid) => (
          <Input
            id={fid}
            value={description}
            maxLength={140}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('Valor (R$)')}>
          {(fid) => (
            <Input
              id={fid}
              inputMode="decimal"
              value={amount}
              disabled={lockAmount}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('Data')}>{(fid) => <DateInput id={fid} value={date} onChange={setDate} />}</Field>
      </div>
      {dirty && (
        <Button
          disabled={busy || !cents || !description.trim() || !date}
          onClick={() => patch({ description: description.trim(), amountCents: cents!, date })}
        >
          {t('Salvar alterações')}
        </Button>
      )}
    </div>
  );
}

/** Parte de um desmembramento: descrição e valor são dela; data, lugar e sentido são os do original. */
function PartFields({
  tx,
  busy,
  patch,
}: {
  tx: TxDetail;
  busy: boolean;
  patch: (b: Omit<TxPatch, 'version'>) => void;
}) {
  const [description, setDescription] = useState(tx.description);
  const [amount, setAmount] = useState(moneyText(tx.amountCents));
  const cents = parseMoney(amount);
  const dirty = description.trim() !== tx.description || cents !== tx.amountCents;
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line p-3">
      <Field label={t('Descrição')}>
        {(fid) => (
          <Input
            id={fid}
            value={description}
            maxLength={140}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('Valor (R$)')}>
        {(fid) => (
          <Input id={fid} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      {dirty && (
        <Button
          disabled={busy || !cents || !description.trim()}
          onClick={() => patch({ description: description.trim(), amountCents: cents! })}
        >
          {t('Salvar alterações')}
        </Button>
      )}
    </div>
  );
}

/**
 * Desmembrar: partes presas a este lançamento, cada uma com categoria, tratamento e pessoa próprias. O valor
 * de cada parte sai deste (as partes nunca passam do total); a lista leva a cada parte.
 */
function SplitSection({ tx, onOpen }: { tx: TxDetail; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState(tx.description);
  const queued = useQueuedTx(tx);
  const save = useSave(
    [K.transactions, K.statements],
    () => {
      setOpen(false);
      setAmount('');
    },
    queued,
  );
  const cents = parseMoney(amount);
  const parts = tx.split?.parts ?? [];
  const over = cents != null && cents > tx.amountCents;
  return (
    <section className="flex flex-col gap-2 text-[13px]" aria-label={t('Desmembramento')}>
      {parts.length > 0 && (
        <>
          <h3 className="font-display text-[15px] font-bold">{t('Desmembramento')}</h3>
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {parts.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => onOpen(p.id)}
                  className="flex min-h-10 w-full items-center justify-between gap-2 px-3 text-left"
                >
                  <span className="min-w-0 truncate">{p.description}</span>
                  <span className="tabular-nums">{brl(p.amountCents)}</span>
                </button>
              </li>
            ))}
            <li className="flex min-h-10 items-center justify-between gap-2 px-3 text-muted">
              <span>{t('Fica neste lançamento')}</span>
              <span className="tabular-nums">{brl(tx.amountCents)}</span>
            </li>
          </ul>
          <span className="text-xs text-muted">
            {t('Total do lançamento: {v}', { v: brl(tx.split!.totalCents) })}
          </span>
        </>
      )}
      {open ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-line p-3">
          <Field label={t('Descrição da parte')}>
            {(fid) => (
              <Input
                id={fid}
                value={description}
                maxLength={140}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          <Field
            label={t('Valor da parte (R$)')}
            hint={t('Até {v}, que é o que ainda está neste lançamento.', { v: brl(tx.amountCents) })}
          >
            {(fid) => (
              <Input
                id={fid}
                inputMode="decimal"
                value={amount}
                autoFocus
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          {over && <span className="text-xs text-desp">{t('As partes não podem passar do total.')}</span>}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={save.pending || !cents || over || !description.trim()}
              onClick={() =>
                save.run('POST', `/api/transactions/${tx.id}/splits`, {
                  version: tx.version,
                  amountCents: cents!,
                  description: description.trim(),
                })
              }
            >
              {t('Criar parte')}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('Cancelar')}
            </Button>
          </div>
          <FormError message={save.error} />
        </div>
      ) : (
        tx.kind !== 'card_payment' &&
        tx.amountCents > 0 && (
          <Button className="self-start" onClick={() => setOpen(true)}>
            {parts.length ? t('Desmembrar mais') : t('Desmembrar')}
          </Button>
        )
      )}
    </section>
  );
}

function Notes({
  initial,
  disabled,
  onSave,
}: {
  initial: string;
  disabled: boolean;
  onSave: (v: string | null) => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <Field label={t('Observação')}>
      {(fid) => (
        <Input
          id={fid}
          value={text}
          maxLength={500}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => text.trim() !== initial && onSave(text.trim() || null)}
        />
      )}
    </Field>
  );
}

function Sources({ tx }: { tx: TxDetail }) {
  return (
    <section className="flex flex-col gap-1 text-[13px]">
      <h3 className="font-display text-[15px] font-bold">{t('Origem')}</h3>
      {tx.source.kind === 'import' ? (
        <span className="text-muted">
          {t('Importado de {file} em {when}', {
            file: tx.source.fileName ?? t('arquivo'),
            when: dateTime(tx.source.importedAt),
          })}
        </span>
      ) : tx.split?.parent ? (
        <span className="text-muted">{t('Desmembrado de outro lançamento')}</span>
      ) : (
        <span className="text-muted">{t('Lançamento manual')}</span>
      )}
      {tx.related && (
        <span className="text-muted">
          {t('Vinculado a {desc} ({date}, {amount})', {
            desc: tx.related.description,
            date: dayMonth(tx.related.date),
            amount: brl(Math.abs(tx.related.amountCents)),
          })}
        </span>
      )}
    </section>
  );
}

/** Em português; traduzido na hora de exibir. */
const ACTION_LABELS: Record<string, string> = {
  insert: 'Criado',
  update: 'Alterado',
  delete: 'Removido',
  tag_added: 'Tag adicionada',
  tag_removed: 'Tag removida',
};

function show(field: string, v: unknown): string {
  if (v == null || v === '') return '—';
  if (field === 'amount_cents' && typeof v === 'number') return brl(v);
  if (field === 'treatment' && typeof v === 'string') return TREATMENT_LABELS[v] ?? v;
  if (typeof v === 'boolean' || v === 0 || v === 1) return v ? t('sim') : t('não');
  return String(v);
}

function History({ tx }: { tx: TxDetail }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-display text-[15px] font-bold">{t('Histórico')}</h3>
      <ol className="flex flex-col gap-2" aria-label={t('Histórico de alterações')}>
        {tx.history.map((h, i) => (
          <li key={i} className="border-l-2 border-line pl-2.5 text-[13px]">
            <div>
              <span className="font-semibold">{t(ACTION_LABELS[h.action] ?? h.action)}</span>
              <span className="text-muted">
                {' '}
                · {actorLabel(h.actor)} · {dateTime(h.at)}
              </span>
            </div>
            {h.changes.map((c) => (
              <div key={c.field} className="text-muted">
                {fieldLabel(c.field)}: {show(c.field, c.before)} → {show(c.field, c.after)}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Semente de "Criar regra": mesmo estabelecimento (ou descrição) → a categoria atual. */
function seedFor(tx: TxDetail): RuleSeed {
  const byMerchant = !!tx.merchantName;
  const name = tx.merchantName ?? tx.description;
  return {
    name: t('Regra de "{name}"', { name }).slice(0, 80),
    rows: [
      {
        ...newRow(byMerchant ? 'merchant' : 'description'),
        op: byMerchant ? 'equals' : 'contains',
        value: name,
      },
    ],
    actions: [{ type: 'set_category', categoryId: tx.categoryId ?? '' }],
  };
}

/**
 * Categoria com escopo: se há outros lançamentos com o mesmo nome, pergunta se a troca vale só para este,
 * para todos já importados ou também para os próximos (cria regra). Trocas em massa podem ser desfeitas.
 */
function CategoryField({
  tx,
  busy,
  onCreateRule,
}: {
  tx: TxDetail;
  busy: boolean;
  onCreateRule: (seed: RuleSeed) => void;
}) {
  const qc = useQueryClient();
  const cats = useCategories();
  const same = useQuery({
    queryKey: [...K.transactions, 'same-name', tx.id],
    queryFn: () => api<SameNameInfo>(`/api/transactions/${tx.id}/same-name`),
    enabled: !tx.deleted,
  });
  const [pending, setPending] = useState<{ categoryId: string | null } | null>(null);
  const [scope, setScope] = useState<CategoryScope>('one');
  const [done, setDone] = useState<CategoryChangeResult | null>(null);
  /** Primeiro lançamento com esse nome: depois da troca, oferece levar a categoria para os próximos (regra). */
  const [offerFuture, setOfferFuture] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  /** Trocou a categoria aqui: vale olhar se o app aprendeu uma regra para o estabelecimento (4.3). */
  const [changed, setChanged] = useState(false);
  const others = same.data?.others ?? 0;

  const refresh = () =>
    Promise.all(
      [K.transactions, K.statements, K.rules, K.reviews, K.dashboard].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
  const call = async <T,>(send: () => Promise<T>, after: (r: T) => void) => {
    setWorking(true);
    setError(null);
    try {
      after(await send());
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };
  const apply = (categoryId: string | null, s: CategoryScope) =>
    call<CategoryChangeResult>(
      () =>
        writeTx(qc, tx, ['categoryId'], (version) =>
          api(`/api/transactions/${tx.id}/category`, {
            method: 'POST',
            body: { version, categoryId, scope: s },
          }),
        ),
      (r) => {
        setChanged(true);
        setDone(r.opId ? r : null);
        // Já gravou neste; havendo outros do mesmo nome, oferece levar a troca a eles (nada se perde sem resposta).
        if (s === 'one' && others > 0) {
          setScope('all');
          setPending({ categoryId });
        } else setPending(null);
        setOfferFuture(s === 'one' && others === 0 && categoryId && same.data ? categoryId : null);
      },
    );
  const choose = (categoryId: string | null) => {
    setDone(null);
    setOfferFuture(null);
    setPending(null);
    void apply(categoryId, 'one');
  };
  const undo = (opId: string) =>
    call(
      () => api<CategoryUndoResult>(`/api/category-changes/${opId}/undo`, { method: 'POST' }),
      () => setDone(null),
    );

  const scopes = (['all', 'all_future'] as const)
    .filter((k) => k !== 'all_future' || pending?.categoryId)
    .map(
      (k) =>
        [k, k === 'all' ? `${CATEGORY_SCOPE_LABELS[k]} (${others + 1})` : CATEGORY_SCOPE_LABELS[k]] as const,
    );

  return (
    <div className="flex flex-col gap-2">
      <Field label={t('Categoria')}>
        {(fid) => (
          <Select
            id={fid}
            disabled={busy || working}
            value={pending ? (pending.categoryId ?? '') : (tx.categoryId ?? '')}
            onChange={(e) => choose(e.target.value || null)}
          >
            <option value="">{t('Sem categoria')}</option>
            {categoryOptions(cats.data ?? []).map(([cid, name]) => (
              <option key={cid} value={cid}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <CategoryQuickAdd
        tree={cats.data ?? []}
        current={pending ? pending.categoryId : tx.categoryId}
        disabled={busy || working || tx.deleted}
        onCreated={choose}
      />
      {pending && same.data && (
        <div
          className="flex flex-col gap-2 rounded-xl border border-brand p-2.5"
          role="group"
          aria-label={t('Escopo da troca')}
        >
          <span className="text-[13px]">
            {t('Salvo neste lançamento.')}{' '}
            {tn(others, 'Há {n} outro lançamento de “{name}”', 'Há {n} outros lançamentos de “{name}”', {
              name: same.data.name,
            })}
            {same.data.manual > 0 &&
              ` ${t('({n} com categoria escolhida por você não mudam)', { n: same.data.manual })}`}
            .
          </span>
          <Segmented label={t('Aplicar a')} value={scope} onChange={setScope} options={scopes} />
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={working}
              onClick={() => void apply(pending.categoryId, scope)}
            >
              {t('Aplicar')}
            </Button>
            <Button disabled={working} onClick={() => setPending(null)}>
              {t('Só este')}
            </Button>
          </div>
        </div>
      )}
      {offerFuture && same.data && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl bg-chip p-2.5 text-[13px]"
        >
          <span>{t('Usar esta categoria também nos próximos de “{name}”?', { name: same.data.name })}</span>
          <Button
            className="min-h-9 shrink-0 px-3"
            disabled={working}
            onClick={() => void apply(offerFuture, 'all_future')}
          >
            {t('Nos próximos')}
          </Button>
        </div>
      )}
      {done?.opId && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl bg-chip p-2.5 text-[13px]"
        >
          <span>
            {tn(done.changed, '{n} lançamento alterado', '{n} lançamentos alterados')}
            {done.ruleId && ` · ${t('regra criada')}`}
          </span>
          <Button className="min-h-9 px-3" disabled={working} onClick={() => void undo(done.opId!)}>
            {t('Desfazer')}
          </Button>
        </div>
      )}
      {changed && !pending && !offerFuture && !tx.deleted && <SuggestionNotice transactionId={tx.id} />}
      <FormError message={error} />
      {!tx.deleted && !pending && (
        <button
          className="self-start text-[13px] font-semibold text-brand"
          onClick={() => onCreateRule(seedFor(tx))}
        >
          {t('Criar regra a partir deste lançamento')}
        </button>
      )}
    </div>
  );
}

/**
 * Pessoa e tratamento com o mesmo "aplicar a" da categoria: a troca grava neste na hora; havendo outros do mesmo
 * nome, oferece levá-la a todos já importados ou também aos próximos (regra); "todas" pode ser desfeito.
 */
function ScopedField({
  tx,
  field,
  label,
  hint,
  disabled,
  value,
  options,
  noun,
}: {
  tx: TxDetail;
  field: SameNameField;
  label: string;
  hint?: string;
  disabled: boolean;
  value: string;
  options: [string, string][];
  noun: string;
}) {
  const qc = useQueryClient();
  const same = useQuery({
    queryKey: [...K.transactions, 'same-name', tx.id],
    queryFn: () => api<SameNameInfo>(`/api/transactions/${tx.id}/same-name`),
    enabled: !tx.deleted,
  });
  const [pending, setPending] = useState<string | null>(null);
  const [scope, setScope] = useState<CategoryScope>('one');
  const [done, setDone] = useState<CategoryChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const info = same.data?.byField?.[field];
  const others = info?.others ?? 0;

  const run = async (fn: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    try {
      await fn();
      await Promise.all(
        [K.transactions, K.statements, K.rules, K.reviews, K.dashboard].map((queryKey) =>
          qc.invalidateQueries({ queryKey }),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };
  const apply = (v: string, sc: CategoryScope) =>
    run(async () => {
      const r = await writeTx(qc, tx, [field === 'person' ? 'personId' : 'treatment'], (version) => {
        const body: SameNameFieldBody = { version, field, value: v || null, scope: sc };
        return api<CategoryChangeResult>(`/api/transactions/${tx.id}/same-name`, { method: 'POST', body });
      });
      setDone(r.opId ? r : null);
      // Já gravou neste; havendo outros do mesmo nome, oferece levar a troca a eles.
      if (sc === 'one' && others > 0) {
        setScope('all');
        setPending(v);
      } else setPending(null);
    });
  const choose = (v: string) => {
    setDone(null);
    setPending(null);
    void apply(v, 'one');
  };
  const undo = (opId: string) =>
    run(async () => {
      await api<CategoryUndoResult>(`/api/category-changes/${opId}/undo`, { method: 'POST' });
      setDone(null);
    });
  const scopes = (['all', 'all_future'] as const)
    .filter((k) => k !== 'all_future' || !!pending)
    .map(
      (k) =>
        [k, k === 'all' ? `${CATEGORY_SCOPE_LABELS[k]} (${others + 1})` : CATEGORY_SCOPE_LABELS[k]] as const,
    );

  return (
    <div className="flex flex-col gap-2">
      <Field label={label} hint={hint}>
        {(fid) => (
          <Select
            id={fid}
            disabled={disabled || working}
            value={pending ?? value}
            onChange={(e) => choose(e.target.value)}
          >
            {options.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {pending !== null && same.data && (
        <div
          className="flex flex-col gap-2 rounded-xl border border-brand p-2.5"
          role="group"
          aria-label={t('Escopo da troca de {noun}', { noun })}
        >
          <span className="text-[13px]">
            {t('Salvo neste lançamento.')}{' '}
            {tn(others, 'Há {n} outro lançamento de “{name}”', 'Há {n} outros lançamentos de “{name}”', {
              name: same.data.name,
            })}
            {!!info?.manual &&
              ` ${t('({n} já definidos por você ou pelo sistema não mudam)', { n: info.manual })}`}
            .
          </span>
          <Segmented label={t('Aplicar a')} value={scope} onChange={setScope} options={scopes} />
          <div className="flex gap-2">
            <Button variant="primary" disabled={working} onClick={() => void apply(pending, scope)}>
              {t('Aplicar')}
            </Button>
            <Button disabled={working} onClick={() => setPending(null)}>
              {t('Só este')}
            </Button>
          </div>
        </div>
      )}
      {done?.opId && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl bg-chip p-2.5 text-[13px]"
        >
          <span>
            {tn(done.changed, '{n} lançamento alterado', '{n} lançamentos alterados')}
            {done.ruleId && ` · ${t('regra criada')}`}
          </span>
          <Button className="min-h-9 px-3" disabled={working} onClick={() => void undo(done.opId!)}>
            {t('Desfazer')}
          </Button>
        </div>
      )}
      <FormError message={error} />
    </div>
  );
}
