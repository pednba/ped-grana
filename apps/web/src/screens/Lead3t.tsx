import type { Lead3tChoice, Lead3tCredit, Lead3tLogEntry, Lead3tPreview, Lead3tStatus } from '@ped/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Lead3tLogo } from '@/components/Lead3tLogo';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { DateInput } from '@/components/ui/date-input';
import { Field, FormError, Segmented } from '@/components/ui/field';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { brl, dateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAccounts } from '@/lib/queries';

const KEY = ['lead3t'];
const PREVIEW = ['lead3t-preview'];
const fullDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const credits = (n: number) => (n === 1 ? t('1 crédito') : t('{n} créditos', { n }));
const fixes = (n: number) => (n === 1 ? t('1 correção') : t('{n} correções', { n }));

const Box = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="rounded-xl bg-chip p-3 text-[14px]">
    <b className="block">{title}</b>
    <span className="text-muted">{children}</span>
  </div>
);
const Rows = ({ children }: { children: ReactNode }) => (
  <ul className="divide-y divide-line rounded-xl border border-line">{children}</ul>
);
const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="text-[13px] font-semibold">{children}</h3>
);

function CheckRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange?: (v: boolean) => void;
}) {
  return (
    <li>
      <label className={`flex min-h-12 items-center gap-3 px-3 py-2 ${disabled ? 'opacity-50' : ''}`}>
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-brand"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange?.(e.target.checked)}
        />
        <span className="flex flex-col text-[14px]">
          {label}
          <span className="text-[12px] text-muted">{hint}</span>
        </span>
      </label>
    </li>
  );
}

/** Mais › Conector Lead3T: colar o código, escolher, conferir a prévia e acompanhar os envios. */
export function Lead3tSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<Lead3tStatus>('/api/lead3t') });
  const accounts = useAccounts();
  const [step, setStep] = useState<'home' | 'choose' | 'preview'>('home');
  const [draft, setDraft] = useState<{ credits: boolean; accountIds: string[]; since: string } | null>(null);
  const [tab, setTab] = useState<'go' | 'stay'>('go');
  /** Depois de desconectar: true se a chave foi revogada no Lead3T, false se ele não respondeu. */
  const [revoked, setRevoked] = useState<boolean | null>(null);
  const s = q.data;
  const set = (v: Lead3tStatus) => qc.setQueryData(KEY, v);

  const connect = useMutation({
    mutationFn: (code: string) =>
      api<Lead3tStatus>('/api/lead3t/connect', { method: 'POST', body: { code } }),
    onSuccess: (v) => {
      set(v);
      setRevoked(null);
      setDraft(null);
      setStep('choose');
    },
  });
  const save = useMutation({
    mutationFn: (choice: Lead3tChoice) =>
      api<Lead3tStatus>('/api/lead3t/choice', { method: 'PUT', body: choice }),
    onSuccess: (v) => {
      set(v);
      setStep('home');
    },
  });
  const retry = useMutation({
    mutationFn: () => api<Lead3tStatus>('/api/lead3t/sync', { method: 'POST' }),
    onSuccess: set,
  });
  const disconnect = useMutation({
    mutationFn: () => api<{ revoked: boolean }>('/api/lead3t', { method: 'DELETE' }),
    onSuccess: async (v) => {
      setRevoked(v.revoked);
      await qc.invalidateQueries({ queryKey: KEY });
    },
  });

  const chosen: Lead3tChoice | null = draft
    ? { accountIds: draft.accountIds, since: draft.since }
    : (s?.choice ?? null);
  const nameOf = (ids: string[]) =>
    (accounts.data ?? [])
      .filter((a) => ids.includes(a.id))
      .map((a) => a.name)
      .join(', ');

  const startChoosing = () => {
    setDraft(null);
    setStep('choose');
  };

  let body: ReactNode;
  if (!s) body = <FormError message={q.error?.message ?? null} />;
  else if (!s.connected && revoked !== null)
    body = (
      <>
        <Box title={t('Desconectado')}>
          {t('Nada mais é enviado. O que o Lead3T já recebeu continua lá.')}
        </Box>
        {!revoked && (
          <p className="text-[14px]">
            {t(
              'O Lead3T não respondeu. Para encerrar o acesso lá também, revogue o PED Grana em Segurança › Apps conectados.',
            )}
          </p>
        )}
        <Button type="button" variant="primary" onClick={() => setRevoked(null)}>
          {t('Conectar de novo')}
        </Button>
      </>
    );
  else if (!s.connected)
    body = (
      <CodeForm
        status={s}
        pending={connect.isPending}
        error={connect.error?.message}
        onSend={connect.mutate}
      />
    );
  else if (step === 'preview' && chosen)
    body = (
      <Preview
        choice={chosen}
        from={nameOf(chosen.accountIds)}
        first={!s.choice}
        tab={tab}
        onTab={setTab}
        busy={save.isPending}
        error={save.error?.message}
        onBack={() => setStep('choose')}
        onSend={() => save.mutate(chosen)}
      />
    );
  else if (step === 'choose' || !s.choice) {
    const d = draft ?? {
      credits: !!s.choice,
      accountIds: s.choice?.accountIds ?? [],
      since: s.choice?.since ?? '',
    };
    const active = (accounts.data ?? []).filter((a) => a.active || d.accountIds.includes(a.id));
    body = (
      <>
        <Heading>{t('Tipo')}</Heading>
        <Rows>
          <CheckRow
            label={t('Créditos')}
            hint={t('dão baixa nas faturas do Lead3T')}
            checked={d.credits}
            onChange={(v) => setDraft({ ...d, credits: v })}
          />
          <CheckRow label={t('Despesas')} hint={t('na próxima etapa')} checked={false} disabled />
        </Rows>
        <Heading>{t('De onde')}</Heading>
        <Rows>
          {active.map((a) => (
            <CheckRow
              key={a.id}
              label={a.name}
              hint={a.institutionName}
              checked={d.accountIds.includes(a.id)}
              onChange={(v) =>
                setDraft({
                  ...d,
                  accountIds: v ? [...d.accountIds, a.id] : d.accountIds.filter((x) => x !== a.id),
                })
              }
            />
          ))}
        </Rows>
        <Field label={t('A partir de')}>
          {(id) => <DateInput id={id} value={d.since} onChange={(since) => setDraft({ ...d, since })} />}
        </Field>
        <Box title={t('Nunca enviados')}>
          {t('Créditos em nome do titular. Se o banco não mostra quem pagou, o crédito espera você liberar.')}
        </Box>
        <Button
          type="button"
          variant="primary"
          disabled={!d.credits || !d.accountIds.length || !d.since}
          onClick={() => {
            setDraft(d);
            setTab('go');
            save.reset();
            setStep('preview');
          }}
        >
          {t('Ver a prévia')}
        </Button>
        {s.choice && (
          <Button type="button" variant="ghost" onClick={() => setStep('home')}>
            {t('Voltar')}
          </Button>
        )}
      </>
    );
  } else
    body = (
      <>
        <Box title={t('Ligado ao {name}', { name: s.destination.name })}>
          {t('Créditos de {accounts}, desde {date}', {
            accounts: nameOf(s.choice.accountIds),
            date: fullDate(s.choice.since),
          })}
        </Box>
        {s.lastError && (
          <div className="flex flex-col gap-2">
            <FormError message={s.lastError} />
            <Button
              type="button"
              variant="secondary"
              disabled={retry.isPending}
              onClick={() => retry.mutate()}
            >
              {t('Tentar agora')}
            </Button>
          </div>
        )}
        {s.waiting > 0 && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDraft(null);
              setTab('stay');
              save.reset();
              setStep('preview');
            }}
          >
            {s.waiting === 1
              ? t('1 crédito espera você liberar')
              : t('{n} créditos esperam você liberar', { n: s.waiting })}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={startChoosing}>
          {t('Mudar o que enviar')}
        </Button>
        <Heading>{t('Envios')}</Heading>
        {s.log.length ? (
          <Rows>
            {s.log.map((e) => (
              <LogRow key={e.id} entry={e} />
            ))}
          </Rows>
        ) : (
          <p className="text-[14px] text-muted">{t('Nada enviado ainda.')}</p>
        )}
        <p className="text-[13px] text-muted">
          {t(
            'O envio acontece quando você importa, com o app aberto. O que falhar entra na fila e vai na próxima.',
          )}
        </p>
        <FormError message={retry.error?.message ?? disconnect.error?.message ?? null} />
        <ConfirmButton
          label={t('Desconectar')}
          confirm={t('Toque de novo para desconectar')}
          onConfirm={() => disconnect.mutate()}
        />
      </>
    );

  const title =
    s?.connected && step === 'preview'
      ? s.choice
        ? t('Prévia do envio')
        : t('Prévia do primeiro envio')
      : s?.connected && (step === 'choose' || !s.choice)
        ? t('O que enviar')
        : t('Conector Lead3T');
  return (
    <Sheet title={title} onClose={onClose}>
      <Lead3tLogo size={36} />
      {body}
    </Sheet>
  );
}

function CodeForm({
  status,
  pending,
  error,
  onSend,
}: {
  status: Lead3tStatus;
  pending: boolean;
  error?: string;
  onSend: (code: string) => void;
}) {
  const [code, setCode] = useState('');
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSend(code);
      }}
    >
      <p className="text-[14px] text-muted">
        {t('Envie para o Lead3T só os lançamentos que você escolher, a cada importação.')}
      </p>
      {/* A conexão caiu porque o acesso foi revogado do outro lado. */}
      {!error && <FormError message={status.lastError} />}
      <Field
        label={t('Código de conexão')}
        hint={t('O código é gerado no Lead3T, em Segurança › Apps conectados.')}
      >
        {(id) => (
          <input
            id={id}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="L3T-XXXX-XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="min-h-11 w-full rounded-xl border border-line bg-panel px-3 text-base text-fg uppercase outline-none focus:border-brand"
          />
        )}
      </Field>
      <Box title={t('Vai enviar para: {name}', { name: status.destination.name })}>
        {t('{host}. O Lead3T não consegue ler nada do seu PED Grana.', { host: status.destination.host })}
      </Box>
      <FormError message={error} />
      <Button type="submit" variant="primary" disabled={pending || !code.trim()}>
        {t('Continuar')}
      </Button>
    </form>
  );
}

function Preview({
  choice,
  from,
  first,
  tab,
  onTab,
  busy,
  error,
  onBack,
  onSend,
}: {
  choice: Lead3tChoice;
  from: string;
  first: boolean;
  tab: 'go' | 'stay';
  onTab: (v: 'go' | 'stay') => void;
  busy: boolean;
  error?: string;
  onBack: () => void;
  onSend: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: [...PREVIEW, choice],
    queryFn: () => api<Lead3tPreview>('/api/lead3t/preview', { method: 'POST', body: choice }),
    gcTime: 0,
  });
  const release = useMutation({
    mutationFn: (v: { id: string; released: boolean }) =>
      api(`/api/lead3t/credits/${v.id}/release`, { method: 'PUT', body: { released: v.released } }),
    onSettled: () => qc.invalidateQueries({ queryKey: PREVIEW }),
  });
  const p = q.data;
  if (!p) return <FormError message={q.error?.message ?? null} />;
  const list = tab === 'go' ? p.go : p.stay;
  return (
    <>
      <div>
        <p className="text-[22px] font-bold">{credits(p.go.length)}</p>
        <p className="text-[14px] text-muted">
          {t('{total} desde {date}, de {accounts}', {
            total: brl(p.goCents),
            date: fullDate(choice.since),
            accounts: from,
          })}
        </p>
      </div>
      <Segmented
        label={t('Prévia do envio')}
        value={tab}
        onChange={onTab}
        options={[
          ['go', t('Vão ({n})', { n: p.go.length })],
          ['stay', t('Ficam ({n})', { n: p.stay.length })],
        ]}
      />
      {list.length ? (
        <Rows>
          {list.map((c) => (
            <CreditRow
              key={c.id}
              credit={c}
              busy={release.isPending}
              onRelease={(released) => release.mutate({ id: c.id, released })}
            />
          ))}
        </Rows>
      ) : (
        <p className="text-[14px] text-muted">{t('Nenhum crédito aqui.')}</p>
      )}
      {p.others > 0 && tab === 'stay' && (
        <p className="text-[13px] text-muted">
          {t('Rendimentos, resgates, estornos, cashback e salário também não vão.')}
        </p>
      )}
      <p className="text-[13px] text-muted">
        {t('Vão só dia, valor, pagador e descrição. Saldo e categorias não saem daqui.')}
      </p>
      <FormError message={release.error?.message ?? error} />
      <Button type="button" variant="primary" disabled={busy || release.isPending} onClick={onSend}>
        {first ? t('Conectar e enviar') : t('Salvar e enviar')}
      </Button>
      <Button type="button" variant="ghost" onClick={onBack}>
        {t('Voltar')}
      </Button>
    </>
  );
}

function CreditRow({
  credit: c,
  busy,
  onRelease,
}: {
  credit: Lead3tCredit;
  busy: boolean;
  onRelease: (released: boolean) => void;
}) {
  const why = c.released
    ? t('liberado por você')
    : c.hold === 'self'
      ? t('em seu nome, nunca vai')
      : c.hold === 'unknown'
        ? t('o banco não mostra quem pagou')
        : c.hold === 'maybe_self'
          ? t('nome cortado, pode ser o seu')
          : null;
  const canChange = !c.sent && (c.released || c.hold === 'unknown' || c.hold === 'maybe_self');
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col text-[14px]">
        <span className="truncate">{c.payer ?? c.description}</span>
        <span className="text-[12px] text-muted">
          {fullDate(c.date)}
          {why && ` · ${why}`}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end">
        <span className="text-[14px] font-semibold">{brl(c.amountCents)}</span>
        {canChange && (
          <button
            type="button"
            disabled={busy}
            className="min-h-8 text-[13px] font-semibold text-brand"
            onClick={() => onRelease(!c.released)}
          >
            {c.released ? t('Segurar') : t('Liberar')}
          </button>
        )}
      </span>
    </li>
  );
}

function LogRow({ entry: e }: { entry: Lead3tLogEntry }) {
  const what = [
    e.created ? credits(e.created) : null,
    e.updated + e.removed ? fixes(e.updated + e.removed) : null,
  ].filter(Boolean);
  const detail = e.queuedSince
    ? t('ficou na fila desde {when}', { when: dateTime(e.queuedSince) })
    : e.first
      ? t('primeiro envio')
      : e.removed && !e.created
        ? t('crédito retirado, o Lead3T foi avisado')
        : null;
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="flex min-w-0 flex-col text-[14px]">
        {dateTime(e.at)}
        {detail && <span className="text-[12px] text-muted">{detail}</span>}
      </span>
      <b className="shrink-0 text-right text-[14px]">{what.join(', ')}</b>
    </li>
  );
}
