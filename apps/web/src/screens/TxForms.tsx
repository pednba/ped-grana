import { TREATMENT_LABELS, type TxBulk, type TxBulkResult, type TxManual } from '@ped/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Segmented, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { t, tn } from '@/lib/i18n';
import { parseMoney } from '@/lib/format';
import { K, useAccounts, useCards, useCategories, usePeople, useTags } from '@/lib/queries';
import { useSave } from '@/lib/save';
import { categoryOptions, Chips } from './tx-common';
import { CategoryQuickAdd } from './CategoryQuickAdd';

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Lançamento manual: dinheiro, Pix de outro banco, algo que não veio em arquivo. */
export function ManualSheet({ onClose }: { onClose: () => void }) {
  const accounts = useAccounts();
  const cards = useCards();
  const people = usePeople();
  const cats = useCategories();
  const save = useSave([K.transactions], onClose);
  const [date, setDate] = useState(today());
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'debit' | 'credit'>('debit');
  const [where, setWhere] = useState('');
  const [personId, setPersonId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [treatment, setTreatment] = useState('');
  const cents = parseMoney(amount);
  const amountError = amount && !cents ? t('valor inválido') : null;

  const submit = () => {
    const [kind, ref] = where.split(':');
    const body: TxManual = {
      date,
      description: description.trim(),
      amountCents: cents!,
      direction,
      accountId: kind === 'account' ? ref : null,
      cardId: kind === 'card' ? ref : null,
      personId: personId || null,
      categoryId: categoryId || null,
      ...(treatment ? { treatment } : {}),
    };
    save.run('POST', '/api/transactions', body);
  };

  return (
    <Sheet title={t('Novo lançamento')} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Segmented
          label={t('Sentido')}
          value={direction}
          options={[
            ['debit', t('Saída')],
            ['credit', t('Entrada')],
          ]}
          onChange={setDirection}
        />
        <Field label={t('Descrição')}>
          {(id) => (
            <Input
              id={id}
              value={description}
              maxLength={140}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('Valor (R$)')}>
            {(id) => (
              <Input
                id={id}
                inputMode="decimal"
                placeholder="0,00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('Data')}>{(id) => <DateInput id={id} value={date} onChange={setDate} />}</Field>
        </div>
        <Field label={t('Onde')}>
          {(id) => (
            <Select id={id} value={where} onChange={(e) => setWhere(e.target.value)}>
              <option value="">{t('Dinheiro / outro')}</option>
              {(accounts.data ?? [])
                .filter((a) => a.active)
                .map((a) => (
                  <option key={a.id} value={`account:${a.id}`}>
                    {a.name} ({a.institutionName})
                  </option>
                ))}
              {(cards.data ?? [])
                .filter((c) => c.status === 'active')
                .map((c) => (
                  <option key={c.id} value={`card:${c.id}`}>
                    {t('{card} · final {last4}', { card: c.name, last4: c.last4Main })}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label={t('Pessoa')} hint={t('Vazio: o titular do cartão ou o dono da conta.')}>
          {(id) => (
            <Select id={id} value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">{t('Automático')}</option>
              {(people.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('Categoria')}>
          {(id) => (
            <Select id={id} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">{t('Sem categoria')}</option>
              {categoryOptions(cats.data ?? []).map(([cid, name]) => (
                <option key={cid} value={cid}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <CategoryQuickAdd tree={cats.data ?? []} current={categoryId} onCreated={setCategoryId} />
        <Field label={t('Tratamento')} hint={t('Automático: pessoal para saída, receita para entrada.')}>
          {(id) => (
            <Select id={id} value={treatment} onChange={(e) => setTreatment(e.target.value)}>
              <option value="">{t('Automático')}</option>
              {Object.entries(TREATMENT_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <FormError message={amountError ?? save.error} />
        <Button
          variant="primary"
          type="submit"
          disabled={save.pending || !cents || !description.trim() || !date}
        >
          {t('Lançar')}
        </Button>
      </form>
    </Sheet>
  );
}

const KEEP = '__keep';

/** Alteração em lote das selecionadas; o servidor pula excluídas e o tratamento fixo do sistema. */
export function BulkSheet({ ids, onClose }: { ids: string[]; onClose: (done: boolean) => void }) {
  const cats = useCategories();
  const tags = useTags();
  const people = usePeople();
  const qc = useQueryClient();
  const [categoryId, setCategoryId] = useState(KEEP);
  const [treatment, setTreatment] = useState(KEEP);
  const [personId, setPersonId] = useState(KEEP);
  const [addTagIds, setAdd] = useState<string[]>([]);
  const [removeTagIds, setRemove] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const m = useMutation({
    mutationFn: (body: TxBulk) => api<TxBulkResult>('/api/transactions/bulk', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: K.transactions }),
  });
  const undo = useMutation({
    mutationFn: (undoId: string) =>
      api<{ changed: number }>(`/api/transactions/changes/${undoId}/undo`, { method: 'POST', body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: K.transactions }),
  });
  const nothing =
    categoryId === KEEP &&
    treatment === KEEP &&
    personId === KEEP &&
    !addTagIds.length &&
    !removeTagIds.length &&
    !reviewed;

  return (
    <Sheet
      title={tn(ids.length, 'Alterar {n} lançamento', 'Alterar {n} lançamentos')}
      onClose={() => onClose(!!m.data)}
    >
      {m.data ? (
        <>
          <p role="status" className="text-[15px]">
            {undo.data ? (
              t('Desfeito: {n} voltaram a ser como antes.', { n: undo.data.changed })
            ) : (
              <>
                {tn(m.data.changed, '{n} alterado.', '{n} alterados.')}
                {m.data.skipped > 0 &&
                  ` ${t('{n} sem mudança (excluídos ou com tratamento fixo).', { n: m.data.skipped })}`}
              </>
            )}
          </p>
          <FormError message={undo.error?.message} />
          <Button variant="primary" onClick={() => onClose(true)}>
            {t('Concluir')}
          </Button>
          {m.data.undoId && !undo.data && (
            <Button disabled={undo.isPending} onClick={() => undo.mutate(m.data.undoId!)}>
              {t('Desfazer')}
            </Button>
          )}
        </>
      ) : (
        <>
          <Field label={t('Categoria')}>
            {(id) => (
              <Select id={id} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value={KEEP}>{t('Manter')}</option>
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
            current={categoryId === KEEP ? null : categoryId}
            onCreated={setCategoryId}
          />
          <Field label={t('Tratamento')}>
            {(id) => (
              <Select id={id} value={treatment} onChange={(e) => setTreatment(e.target.value)}>
                <option value={KEEP}>{t('Manter')}</option>
                {Object.entries(TREATMENT_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('Pessoa')}>
            {(id) => (
              <Select id={id} value={personId} onChange={(e) => setPersonId(e.target.value)}>
                <option value={KEEP}>{t('Manter')}</option>
                <option value="">{t('Ninguém')}</option>
                {(people.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Chips
            label={t('Adicionar tags')}
            options={(tags.data ?? []).map((t) => [t.id, t.name] as const)}
            value={addTagIds}
            onChange={setAdd}
          />
          <Chips
            label={t('Remover tags')}
            options={(tags.data ?? []).map((t) => [t.id, t.name] as const)}
            value={removeTagIds}
            onChange={setRemove}
          />
          <label className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
            {t('Marcar como revisados')}
          </label>
          <FormError message={m.error?.message} />
          <Button
            variant="primary"
            disabled={nothing || m.isPending}
            onClick={() =>
              m.mutate({
                ids,
                ...(categoryId !== KEEP ? { categoryId: categoryId || null } : {}),
                ...(treatment !== KEEP ? { treatment } : {}),
                ...(personId !== KEEP ? { personId: personId || null } : {}),
                ...(addTagIds.length ? { addTagIds } : {}),
                ...(removeTagIds.length ? { removeTagIds } : {}),
                ...(reviewed ? { reviewed: true as const } : {}),
              })
            }
          >
            {t('Aplicar')}
          </Button>
        </>
      )}
    </Sheet>
  );
}
