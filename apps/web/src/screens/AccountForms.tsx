import {
  ACCOUNT_KINDS,
  CARD_BRANDS,
  CARD_STATUSES,
  COMMON_INSTITUTIONS,
  LABELS,
  PLASTIC_KINDS,
  type Account,
  type Card,
  type Plastic,
} from '@ped/shared';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FormError, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { moneyText, parseMoney } from '@/lib/format';
import { t } from '@/lib/i18n';
import { K, useAccounts, useInstitutions, usePeople } from '@/lib/queries';
import { useSave } from '@/lib/save';

/** Campo de instituição: texto livre com sugestões (as já cadastradas e os bancos mais comuns). */
function InstitutionField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const listId = useId();
  const insts = useInstitutions();
  const names = [
    ...new Set([...(insts.data ?? []).map((i) => i.name), ...COMMON_INSTITUTIONS.map((i) => i.name)]),
  ];
  return (
    <Field label={t('Instituição')} hint={t('Escolha da lista ou digite o nome')}>
      {(id) => (
        <>
          <Input
            id={id}
            list={listId}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            required
            autoComplete="off"
          />
          <datalist id={listId}>
            {names.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </>
      )}
    </Field>
  );
}

function PersonSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const people = usePeople();
  return (
    <Field label={label}>
      {(id) => (
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {people.data
            ?.filter((p) => p.active || p.id === value)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({LABELS.role[p.role]})
              </option>
            ))}
        </Select>
      )}
    </Field>
  );
}

const orNull = (v: string) => (v ? v : null);

export function AccountForm({ account, onClose }: { account?: Account; onClose: () => void }) {
  const [f, setF] = useState({
    institutionName: account?.institutionName ?? '',
    name: account?.name ?? '',
    kind: account?.kind ?? ('checking' as Account['kind']),
    branch: account?.branch ?? '',
    numberMasked: account?.numberMasked ?? '',
    ownerPersonId: account?.ownerPersonId ?? '',
    showOnHome: account?.showOnHome ?? true,
  });
  const set =
    <T extends keyof typeof f>(k: T) =>
    (v: (typeof f)[T]) =>
      setF((s) => ({ ...s, [k]: v }));
  const save = useSave([K.accounts, K.institutions], onClose);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = {
      ...f,
      branch: orNull(f.branch),
      numberMasked: orNull(f.numberMasked),
      ownerPersonId: orNull(f.ownerPersonId),
    };
    if (account) save.run('PATCH', `/api/accounts/${account.id}`, { ...body, version: account.version });
    else save.run('POST', '/api/accounts', body);
  };

  return (
    <Sheet title={account ? t('Editar conta') : t('Nova conta')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <InstitutionField value={f.institutionName} onChange={set('institutionName')} />
        <Field label={t('Nome')}>
          {(id) => (
            <Input
              id={id}
              value={f.name}
              onChange={(e) => set('name')(e.target.value)}
              placeholder={t('Conta corrente')}
              required
            />
          )}
        </Field>
        <Field label={t('Tipo')}>
          {(id) => (
            <Select id={id} value={f.kind} onChange={(e) => set('kind')(e.target.value as Account['kind'])}>
              {ACCOUNT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {LABELS.accountKind[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <Field label={t('Agência')}>
            {(id) => (
              <Input
                id={id}
                inputMode="numeric"
                value={f.branch}
                onChange={(e) => set('branch')(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('Conta (mascarada)')} hint={t('Ex.: •••45-6')}>
            {(id) => (
              <Input id={id} value={f.numberMasked} onChange={(e) => set('numberMasked')(e.target.value)} />
            )}
          </Field>
        </div>
        <PersonSelect label={t('Titular da conta')} value={f.ownerPersonId} onChange={set('ownerPersonId')} />
        <label className="flex min-h-11 items-center gap-2 text-[15px]">
          <input
            type="checkbox"
            checked={f.showOnHome}
            onChange={(e) => set('showOnHome')(e.target.checked)}
          />
          <span className="flex flex-col">
            {t('Exibir no Início')}
            <span className="text-xs text-muted">
              {t(
                'Desmarcada, a conta não entra nos indicadores, gráficos e totais do Início; continua listada ao expandir o saldo, em "Fora do Início".',
              )}
            </span>
          </span>
        </label>
        <FormError message={save.error} />
        <Button variant="primary" disabled={save.pending}>
          {t('Salvar')}
        </Button>
        {account && (
          <Button
            type="button"
            disabled={save.pending}
            onClick={() =>
              save.run('PATCH', `/api/accounts/${account.id}`, {
                active: !account.active,
                version: account.version,
              })
            }
          >
            {account.active ? t('Desativar conta') : t('Reativar conta')}
          </Button>
        )}
      </form>
    </Sheet>
  );
}

export function CardForm({ card, onClose }: { card?: Card; onClose: () => void }) {
  const accounts = useAccounts();
  const [f, setF] = useState({
    institutionName: card?.institutionName ?? '',
    name: card?.name ?? '',
    brand: card?.brand ?? '',
    last4Main: card?.last4Main ?? '',
    limit: moneyText(card?.limitCents ?? null),
    dueDay: String(card?.dueDay ?? ''),
    closingDaysBeforeDue: String(card?.closingDaysBeforeDue ?? '7'),
    holderPersonId: card?.holderPersonId ?? '',
    paymentAccountId: card?.paymentAccountId ?? '',
    status: card?.status ?? ('active' as Card['status']),
  });
  const set =
    <T extends keyof typeof f>(k: T) =>
    (v: (typeof f)[T]) =>
      setF((s) => ({ ...s, [k]: v }));
  const save = useSave([K.cards, K.institutions], onClose);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const limitCents = parseMoney(f.limit);
    if (limitCents === undefined) return setLocalError(t('limite inválido; use o formato 12.500,00'));
    setLocalError(null);
    const body = {
      institutionName: f.institutionName,
      name: f.name,
      brand: f.brand || null,
      last4Main: f.last4Main,
      limitCents,
      dueDay: Number(f.dueDay),
      closingDaysBeforeDue: Number(f.closingDaysBeforeDue),
      holderPersonId: orNull(f.holderPersonId),
      paymentAccountId: orNull(f.paymentAccountId),
    };
    if (card)
      save.run('PATCH', `/api/cards/${card.id}`, { ...body, status: f.status, version: card.version });
    else save.run('POST', '/api/cards', body);
  };

  return (
    <Sheet title={card ? t('Editar cartão') : t('Novo cartão')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <InstitutionField value={f.institutionName} onChange={set('institutionName')} />
        <Field label={t('Nome do cartão')}>
          {(id) => (
            <Input
              id={id}
              value={f.name}
              onChange={(e) => set('name')(e.target.value)}
              placeholder="Itaú Visa Infinite"
              required
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('Bandeira')}>
            {(id) => (
              <Select id={id} value={f.brand} onChange={(e) => set('brand')(e.target.value)}>
                <option value="">—</option>
                {CARD_BRANDS.map((b) => (
                  <option key={b} value={b}>
                    {t(b)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('Final principal')}>
            {(id) => (
              <Input
                id={id}
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                value={f.last4Main}
                onChange={(e) => set('last4Main')(e.target.value.replace(/\D/g, ''))}
                required
              />
            )}
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('Dia do vencimento')}>
            {(id) => (
              <Input
                id={id}
                type="number"
                min={1}
                max={31}
                value={f.dueDay}
                onChange={(e) => set('dueDay')(e.target.value)}
                required
              />
            )}
          </Field>
          <Field label={t('Fecha quantos dias antes')}>
            {(id) => (
              <Input
                id={id}
                type="number"
                min={1}
                max={25}
                value={f.closingDaysBeforeDue}
                onChange={(e) => set('closingDaysBeforeDue')(e.target.value)}
                required
              />
            )}
          </Field>
        </div>
        <p className="-mt-1 text-xs text-muted">
          {t('Usado só para prever o ciclo. Quando uma fatura é importada, valem as datas impressas nela.')}
        </p>
        <Field label={t('Limite')} hint={t('Opcional')}>
          {(id) => (
            <Input
              id={id}
              inputMode="decimal"
              placeholder="12.500,00"
              value={f.limit}
              onChange={(e) => set('limit')(e.target.value)}
            />
          )}
        </Field>
        <PersonSelect
          label={t('Titular do cartão')}
          value={f.holderPersonId}
          onChange={set('holderPersonId')}
        />
        <Field label={t('Conta que paga a fatura')}>
          {(id) => (
            <Select
              id={id}
              value={f.paymentAccountId}
              onChange={(e) => set('paymentAccountId')(e.target.value)}
            >
              <option value="">—</option>
              {accounts.data?.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.institutionName} · {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {card && (
          <Field label={t('Situação')}>
            {(id) => (
              <Select
                id={id}
                value={f.status}
                onChange={(e) => set('status')(e.target.value as Card['status'])}
              >
                {CARD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {LABELS.cardStatus[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <FormError message={localError ?? save.error} />
        <Button variant="primary" disabled={save.pending}>
          {t('Salvar')}
        </Button>
      </form>
    </Sheet>
  );
}

export function PlasticForm({
  card,
  plastic,
  onClose,
}: {
  card: Card;
  plastic?: Plastic;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    last4: plastic?.last4 ?? '',
    kind: plastic?.kind ?? ('additional' as Plastic['kind']),
    personId: plastic?.personId ?? '',
    label: plastic?.label ?? '',
  });
  const set =
    <T extends keyof typeof f>(k: T) =>
    (v: (typeof f)[T]) =>
      setF((s) => ({ ...s, [k]: v }));
  const save = useSave([K.cards], onClose);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = { ...f, personId: orNull(f.personId), label: orNull(f.label) };
    if (plastic) save.run('PATCH', `/api/plastics/${plastic.id}`, { ...body, version: plastic.version });
    else save.run('POST', `/api/cards/${card.id}/plastics`, body);
  };
  return (
    <Sheet
      title={plastic ? t('Final {n}', { n: plastic.last4 }) : t('Novo final · {card}', { card: card.name })}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('Final')}>
            {(id) => (
              <Input
                id={id}
                inputMode="numeric"
                maxLength={4}
                pattern="\d{4}"
                value={f.last4}
                onChange={(e) => set('last4')(e.target.value.replace(/\D/g, ''))}
                required
              />
            )}
          </Field>
          <Field label={t('Tipo')}>
            {(id) => (
              <Select id={id} value={f.kind} onChange={(e) => set('kind')(e.target.value as Plastic['kind'])}>
                {PLASTIC_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {LABELS.plasticKind[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <PersonSelect label={t('Quem usa')} value={f.personId} onChange={set('personId')} />
        <Field label={t('Apelido')} hint={t('Opcional. Ex.: assinaturas, viagem')}>
          {(id) => <Input id={id} value={f.label} onChange={(e) => set('label')(e.target.value)} />}
        </Field>
        <FormError message={save.error} />
        <Button variant="primary" disabled={save.pending}>
          {t('Salvar')}
        </Button>
        {plastic && (
          <Button
            type="button"
            disabled={save.pending}
            onClick={() =>
              save.run('PATCH', `/api/plastics/${plastic.id}`, {
                active: !plastic.active,
                version: plastic.version,
              })
            }
          >
            {plastic.active ? t('Desativar final') : t('Reativar final')}
          </Button>
        )}
      </form>
    </Sheet>
  );
}
