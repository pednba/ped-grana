/**
 * Mais › Dispositivos e capturas (Fase 2, marco 2.0): aparelhos pareados e as notificações que eles mandaram.
 * O pareamento só aparece dentro do app Android (ponte `window.PedAndroid`); no navegador, a tela serve
 * para ver e revogar.
 */
import {
  androidAppVersion,
  CAPTURE_APP_LABELS,
  captureAppLabel,
  CAPTURE_STATUS_LABELS,
  type AndroidApkInfo,
  CAPTURE_STATUSES,
  type CaptureLinks,
  type CaptureLinkState,
  type CaptureList,
  type CaptureStatus,
  type Device,
  type DeviceCreated,
  type DeviceUnlockKey,
  PASSWORD_MIN,
} from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api, HttpError } from '@/lib/api';
import { brl, dateTime } from '@/lib/format';
import { intlLocale, t, tn } from '@/lib/i18n';
import { K, useAccounts, useCards } from '@/lib/queries';
import { AutomationSection } from './Automation';

/** Ponte exposta pelo APK (apps/android). Ausente no navegador. */
export interface PedAndroidBridge {
  /** Nome do aparelho, para o pareamento. */
  deviceName(): string;
  /** Recebe o token do aparelho (guardado cifrado com a chave do Android Keystore). */
  pair(deviceId: string, token: string): void;
  /** ID do aparelho já pareado neste app, ou "" se ainda não pareou. */
  pairedDeviceId(): string;
  // Entrada por biometria (APK 0.2.52+; ausentes nas versões anteriores).
  biometricAvailable?(): boolean;
  biometricEnabled?(): boolean;
  /** Guarda o segredo atrás da biometria; responde no evento `ped-biometric` (action "enable"). */
  enableBiometric?(secret: string): void;
  disableBiometric?(): void;
  /** Pede a digital e entra no servidor; responde no evento `ped-biometric` (action "unlock"). */
  biometricUnlock?(): void;
  // Leitura de notificações (APK 0.2.62+; ausentes nas versões anteriores).
  /** JSON de {@link DeviceCaptureState}. */
  captureStatus?(): string;
  /** JSON com a lista de pacotes cujas notificações serão capturadas. */
  setCaptureApps?(json: string): void;
  openNotificationAccess?(): void;
  openAppInfo?(): void;
  openBatterySettings?(): void;
  sendCapturesNow?(): void;
}

/** Estado da captura no aparelho (nada do conteúdo das notificações). */
export interface DeviceCaptureState {
  listenerEnabled: boolean;
  selected: string[];
  /** Apps que mostraram notificação desde que o acesso foi ligado. */
  seen: { packageName: string; label: string; lastSeenAt: number }[];
  queued: number;
  lastSentAt: number | null;
  revoked: boolean;
  batteryUnrestricted: boolean;
  /** Android 13+: app instalado fora da loja precisa de "Permitir configurações restritas". */
  restrictedSettings: boolean;
  /** Partes que o app não conseguiu ler (só o tipo do erro). */
  errors?: string[];
}

type CaptureRead = { ok: true; state: DeviceCaptureState } | { ok: false; error: string };

const readCaptureStatus = (bridge: PedAndroidBridge): CaptureRead => {
  try {
    const s = JSON.parse(bridge.captureStatus?.() ?? 'null') as DeviceCaptureState | null;
    if (s && Array.isArray(s.selected)) return { ok: true, state: s };
    return { ok: false, error: t('resposta vazia do app') };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
};

export interface BiometricResult {
  action: 'enable' | 'unlock';
  ok: boolean;
  reason: string | null;
}

/** Espera a resposta do app Android para uma ação de biometria. */
export function waitBiometric(action: BiometricResult['action']): Promise<BiometricResult> {
  return new Promise((resolve) => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<BiometricResult>).detail;
      if (d?.action !== action) return;
      window.removeEventListener('ped-biometric', on);
      resolve(d);
    };
    window.addEventListener('ped-biometric', on);
  });
}
export const androidBridge = (): PedAndroidBridge | undefined =>
  (window as unknown as { PedAndroid?: PedAndroidBridge }).PedAndroid;

const TONE: Record<CaptureStatus, 'rec' | 'warn' | 'exc'> = {
  purchase: 'rec',
  pix_out: 'rec',
  pix_in: 'rec',
  unrecognized: 'warn',
  ignored: 'exc',
};

export function DevicesSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<CaptureStatus | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const devices = useQuery({ queryKey: K.devices, queryFn: () => api<Device[]>('/api/devices') });
  const caps = useQuery({
    queryKey: [...K.captures, filter],
    queryFn: () => api<CaptureList>(`/api/captures?limit=100${filter === 'all' ? '' : `&status=${filter}`}`),
  });
  const bridge = androidBridge();
  const pairedHere = bridge?.pairedDeviceId() ?? '';
  const active = devices.data?.find((d) => d.id === pairedHere && !d.revokedAt);
  const pairedAs = t('Este celular está pareado como {name}.').split('{name}');

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([K.devices, K.captures].map((queryKey) => qc.invalidateQueries({ queryKey })));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
    } finally {
      setBusy(false);
    }
  };
  const pair = () =>
    run(async () => {
      const d = await api<DeviceCreated>('/api/devices', {
        method: 'POST',
        body: { name: bridge!.deviceName().slice(0, 60) || 'Celular' },
      });
      bridge!.pair(d.id, d.token);
    });

  return (
    <Sheet title={t('Dispositivos e capturas')} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          'O app Android lê as notificações de compra e de Pix dos apps que você escolher (Samsung Wallet, bancos, SMS do banco no Google Mensagens) e manda para cá. O texto fica só no seu banco cifrado.',
        )}
      </p>

      {bridge && (
        <section
          className="flex flex-col gap-2 rounded-xl border border-line p-3"
          aria-label={t('Este celular')}
        >
          {active ? (
            <>
              <p className="text-sm">
                {pairedAs[0]}
                <strong>{active.name}</strong>
                {pairedAs[1]}
              </p>
              <CaptureSetup bridge={bridge} />
            </>
          ) : (
            <>
              <p className="text-sm">
                {t('Este celular ainda não está pareado. Pareie para começar a capturar.')}
              </p>
              <div>
                <Button variant="primary" disabled={busy} onClick={() => void pair()}>
                  {t('Parear este celular')}
                </Button>
              </div>
            </>
          )}
        </section>
      )}

      <section className="flex flex-col gap-1.5" aria-label={t('Aparelhos')}>
        <span className="text-xs font-semibold text-muted uppercase">{t('Aparelhos')}</span>
        {devices.data?.length === 0 && (
          <p className="text-sm text-muted">
            {t('Nenhum aparelho pareado. Instale o app (Mais › App Android) e pareie por ele, aqui mesmo.')}
          </p>
        )}
        {devices.data?.map((d) => (
          <div
            key={d.id}
            className="flex flex-wrap items-center gap-2 border-b border-line py-2 last:border-0"
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">
                {d.name} {d.kind === 'desktop' && <Badge tone="brand">{t('computador')}</Badge>}{' '}
                {d.revokedAt && <Badge tone="exc">{t('revogado')}</Badge>}
              </div>
              <div className="text-xs text-muted">
                {d.kind === 'desktop'
                  ? tn(
                      d.robotFiles,
                      '{n} arquivo do banco · último contato {when}',
                      '{n} arquivos do banco · último contato {when}',
                      { when: d.lastSeenAt ? dateTime(d.lastSeenAt) : t('nunca') },
                    )
                  : tn(
                      d.captures,
                      '{n} captura · último contato {when}',
                      '{n} capturas · último contato {when}',
                      { when: d.lastSeenAt ? dateTime(d.lastSeenAt) : t('nunca') },
                    )}
              </div>
            </div>
            {!d.revokedAt && (
              <ConfirmButton
                label={t('Revogar')}
                confirm={t('Revogar {name}? Ele para de enviar até ser pareado de novo.', { name: d.name })}
                disabled={busy}
                onConfirm={() => void run(() => api(`/api/devices/${d.id}`, { method: 'DELETE' }))}
              />
            )}
          </div>
        ))}
      </section>

      <CaptureLinksSection />

      <AutomationSection />

      <section className="flex flex-col gap-1.5" aria-label={t('Capturas')}>
        <span className="text-xs font-semibold text-muted uppercase">{t('Capturas recentes')}</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Filtrar capturas')}>
          {(['all', ...CAPTURE_STATUSES] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={filter === s}
              className="min-h-9 rounded-full border border-line px-3 text-xs aria-pressed:border-brand aria-pressed:font-semibold aria-pressed:text-brand"
              onClick={() => setFilter(s)}
            >
              {s === 'all' ? t('Todas') : `${CAPTURE_STATUS_LABELS[s]} (${caps.data?.counts[s] ?? 0})`}
            </button>
          ))}
        </div>
        {caps.data?.items.length === 0 && <p className="text-sm text-muted">{t('Nenhuma captura.')}</p>}
        {caps.data?.items.map((c) => (
          <div key={c.id} className="flex flex-col gap-0.5 border-b border-line py-2 last:border-0">
            <div className="flex items-center gap-2 text-xs text-muted">
              <span>{c.appLabel}</span>
              <span>· {dateTime(c.postedAt)}</span>
              <span className="ml-auto">
                <Badge tone={TONE[c.status]}>{CAPTURE_STATUS_LABELS[c.status]}</Badge>
              </span>
            </div>
            {c.status !== 'unrecognized' && c.status !== 'ignored' && (
              <div className="text-sm font-semibold">
                {c.amountCents != null && brl(c.amountCents)}
                {c.merchant && ` · ${c.merchant}`}
                {c.cardLast4 && (
                  <span className="font-normal text-muted">
                    {' '}
                    · {t('final {last4}', { last4: c.cardLast4 })}
                  </span>
                )}
                <span className="font-normal text-muted">
                  {' '}
                  · {c.booked ? t('na lista de lançamentos') : t('aguardando conta ou cartão')}
                </span>
              </div>
            )}
            <div className="text-xs break-words text-muted">
              {c.title && <strong>{c.title}: </strong>}
              {c.text}
            </div>
          </div>
        ))}
        <FormError message={error ?? caps.error?.message ?? devices.error?.message} />
      </section>
    </Sheet>
  );
}

/**
 * Para onde vai o que o celular captura: a conta de cada app que avisa Pix e o cartão de cada nome que a
 * carteira mostra. Sem escolha, o app usa a única conta (ou cartão) do banco do aviso, quando há uma só.
 */
export function CaptureLinksSection() {
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: [...K.captures, 'links'],
    queryFn: () => api<CaptureLinkState>('/api/captures/links'),
  });
  const accounts = useAccounts().data?.filter(
    (a) => a.active && (a.kind === 'checking' || a.kind === 'savings'),
  );
  const cards = useCards().data?.filter((c) => c.status !== 'cancelled');
  const [error, setError] = useState<string | null>(null);
  const s = state.data;
  if (!s || (!s.pixApps.length && !s.cardLabelsSeen.length && !s.cardAppsSeen.length)) return null;

  const save = async (next: CaptureLinks) => {
    setError(null);
    try {
      await api('/api/captures/links', { method: 'PUT', body: next });
      await qc.invalidateQueries({ queryKey: K.captures });
      await qc.invalidateQueries({ queryKey: K.transactions });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
    }
  };
  const set = (map: Record<string, string>, key: string, value: string) => {
    const next = { ...map };
    if (value) next[key] = value;
    else delete next[key];
    return next;
  };
  const pending = (n: number) =>
    n > 0 && <span className="text-xs text-warn"> · {tn(n, '{n} aguardando', '{n} aguardando')}</span>;
  const sel = 'min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-panel px-2 text-sm';

  return (
    <section className="flex flex-col gap-1.5" aria-label={t('Destino das capturas')}>
      <span className="text-xs font-semibold text-muted uppercase">{t('Destino das capturas')}</span>
      <p className="text-xs text-muted">
        {t(
          'O que o celular reconhece entra na hora na lista de lançamentos; o extrato e a fatura confirmam depois. O mesmo Pix avisado pela carteira e pelo SMS vira um lançamento só.',
        )}
      </p>
      {s.pixApps.map((a) => {
        const auto = accounts?.find((x) => x.id === a.autoAccountId);
        return (
          <label key={a.packageName} className="flex flex-col gap-1 text-sm">
            <span>
              {t('Pix avisado por {app}', { app: a.appLabel })}
              {pending(a.pending)}
            </span>
            <select
              className={sel}
              value={s.pixAccounts[a.packageName] ?? ''}
              onChange={(e) =>
                void save({ ...s, pixAccounts: set(s.pixAccounts, a.packageName, e.target.value) })
              }
            >
              <option value="">
                {auto
                  ? t('Automático: {name}', { name: `${auto.institutionName} · ${auto.name}` })
                  : t('Escolha a conta')}
              </option>
              {accounts?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.institutionName} · {x.name}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      {s.cardLabelsSeen.map((l) => {
        const auto = cards?.find((x) => x.id === l.autoCardId);
        return (
          <label key={l.label} className="flex flex-col gap-1 text-sm">
            <span>
              {t('Compras de “{label}” na carteira', { label: l.label })}
              {pending(l.pending)}
            </span>
            <select
              className={sel}
              value={s.cardLabels[l.label] ?? ''}
              onChange={(e) => void save({ ...s, cardLabels: set(s.cardLabels, l.label, e.target.value) })}
            >
              <option value="">
                {auto
                  ? t('Automático: {name}', {
                      name: `${auto.name} · ${t('final {last4}', { last4: auto.last4Main })}`,
                    })
                  : t('Escolha o cartão')}
              </option>
              {cards?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {t('final {last4}', { last4: x.last4Main })}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      {s.cardAppsSeen.map((a) => {
        const auto = cards?.find((x) => x.id === a.autoCardId);
        return (
          <label key={a.packageName} className="flex flex-col gap-1 text-sm">
            <span>
              {t('Compras avisadas por {app}', { app: a.appLabel })}
              {pending(a.pending)}
            </span>
            <select
              className={sel}
              value={s.cardApps[a.packageName] ?? ''}
              onChange={(e) => void save({ ...s, cardApps: set(s.cardApps, a.packageName, e.target.value) })}
            >
              <option value="">
                {auto
                  ? t('Automático: {name}', {
                      name: `${auto.name} · ${t('final {last4}', { last4: auto.last4Main })}`,
                    })
                  : t('Escolha o cartão')}
              </option>
              {cards?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {t('final {last4}', { last4: x.last4Main })}
                </option>
              ))}
            </select>
          </label>
        );
      })}
      {s.cardAppsSeen.length > 0 && (
        <p className="text-xs text-muted">
          {t(
            'O app do banco não diz qual cartão foi usado: escolha o cartão mais usado. As compras entram nele na hora e, quando a fatura de outro cartão trouxer a compra, ela passa para o cartão certo sozinha.',
          )}
        </p>
      )}
      <FormError message={error ?? state.error?.message} />
    </section>
  );
}

/**
 * Leitura de notificações neste celular (marco 2.2): ligar o acesso no Android, escolher os apps e
 * acompanhar a fila. Relê o estado ao voltar das configurações do Android.
 */
export function CaptureSetup({ bridge }: { bridge: PedAndroidBridge }) {
  const [read, setRead] = useState(() => readCaptureStatus(bridge));
  const [sending, setSending] = useState(false);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setRead(readCaptureStatus(bridge));
    };
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [bridge]);
  if (!bridge.captureStatus)
    return (
      <p className="text-xs text-muted">
        {t('Atualize o app (Mais › App Android) para capturar as notificações.')}
      </p>
    );
  if (!read.ok)
    return (
      <div
        className="flex flex-col gap-2 border-t border-line pt-2"
        role="group"
        aria-label={t('Leitura de notificações')}
      >
        <p className="text-sm">
          {t('Não consegui ler o estado da leitura de notificações neste celular ({error}).', {
            error: read.error,
          })}
        </p>
        <div>
          <Button onClick={() => setRead(readCaptureStatus(bridge))}>{t('Tentar de novo')}</Button>
        </div>
      </div>
    );
  const status = read.state;

  const selected = new Set(status.selected);
  const labels = new Map(status.seen.map((s) => [s.packageName, s.label]));
  // Marcados primeiro, depois os conhecidos (bancos, carteiras) e por fim os que mostraram notificação.
  const apps = [...new Set([...status.selected, ...Object.keys(CAPTURE_APP_LABELS), ...labels.keys()])];
  const label = (pkg: string) => (CAPTURE_APP_LABELS[pkg] ? captureAppLabel(pkg) : (labels.get(pkg) ?? pkg));
  // Bancos, carteiras e o que já está marcado ficam à vista; o resto, recolhido e com busca.
  const main = apps.filter((p) => selected.has(p) || CAPTURE_APP_LABELS[p]);
  const others = apps.filter((p) => !selected.has(p) && !CAPTURE_APP_LABELS[p]);
  const needle = query.trim().toLowerCase();
  const shown = needle ? others.filter((p) => label(p).toLowerCase().includes(needle)) : others;
  const row = (pkg: string) => (
    <label key={pkg} className="flex min-h-11 items-center gap-2 text-[15px]">
      <input type="checkbox" checked={selected.has(pkg)} onChange={(e) => toggle(pkg, e.target.checked)} />
      <span className="min-w-0 flex-1 truncate">{label(pkg)}</span>
    </label>
  );
  const toggle = (pkg: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(pkg);
    else next.delete(pkg);
    bridge.setCaptureApps?.(JSON.stringify([...next]));
    setRead(readCaptureStatus(bridge));
  };

  return (
    <div
      className="flex flex-col gap-2 border-t border-line pt-2"
      role="group"
      aria-label={t('Leitura de notificações')}
    >
      <p className="text-sm font-semibold">{t('Leitura de notificações')}</p>
      {status.listenerEnabled ? (
        <p className="text-sm">
          <Badge tone="rec">{t('ligada')}</Badge>{' '}
          {t('O app recebe as notificações; só as dos apps marcados abaixo vêm para cá.')}
        </p>
      ) : (
        <>
          <p className="text-sm">
            <Badge tone="warn">{t('desligada')}</Badge>{' '}
            {t('Ligue o acesso às notificações para o PED Grana nas configurações do Android.')}
          </p>
          <div>
            <Button variant="primary" onClick={() => bridge.openNotificationAccess?.()}>
              {t('Abrir configuração')}
            </Button>
          </div>
          {status.restrictedSettings && (
            <p className="text-xs text-muted">
              {t(
                'Se a opção estiver bloqueada ("configuração restrita"), abra as informações do app, toque em ⋮ (canto superior) › Permitir configurações restritas, e volte a ligar o acesso.',
              )}{' '}
              <button
                type="button"
                className="font-semibold text-brand underline"
                onClick={() => bridge.openAppInfo?.()}
              >
                {t('Abrir informações do app')}
              </button>
            </p>
          )}
        </>
      )}

      <fieldset className="flex flex-col">
        <legend className="text-xs text-muted">{t('Capturar as notificações destes apps:')}</legend>
        {main.map(row)}
        {others.length > 0 && (
          <details className="mt-1 rounded-xl border border-line px-3">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {t('Outros apps ({n})', { n: others.length })}
            </summary>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('Buscar app')}
              aria-label={t('Buscar app')}
              className="mb-1 min-h-11 w-full rounded-xl border border-line bg-panel px-3 text-sm"
            />
            {shown.map(row)}
            {!shown.length && <p className="py-2 text-xs text-muted">{t('Nenhum app encontrado.')}</p>}
          </details>
        )}
        <p className="text-xs text-muted">
          {t('Outro banco aparece aqui depois que ele mostrar uma notificação com o acesso ligado.')}
        </p>
      </fieldset>

      {!status.batteryUnrestricted && (
        <p className="text-xs text-muted">
          {t(
            'Para o Android não adiar o envio, tire o PED Grana da economia de bateria (Todos os apps › PED Grana › Não otimizar).',
          )}{' '}
          <button
            type="button"
            className="font-semibold text-brand underline"
            onClick={() => bridge.openBatterySettings?.()}
          >
            {t('Abrir bateria')}
          </button>
        </p>
      )}

      <p className="text-xs text-muted">
        {status.revoked
          ? t('O servidor recusou este celular (revogado). Pareie de novo para voltar a enviar.')
          : [
              status.queued === 0
                ? t('Nada aguardando envio')
                : t('{n} aguardando envio', { n: status.queued }),
              status.lastSentAt
                ? t('último envio {when}', { when: dateTime(new Date(status.lastSentAt).toISOString()) })
                : '',
            ]
              .filter(Boolean)
              .join(' · ')}
      </p>
      {!!status.errors?.length && (
        <p className="text-xs text-muted">
          {t('Partes não lidas pelo app: {parts}.', { parts: status.errors.join(', ') })}
        </p>
      )}
      {status.queued > 0 && !status.revoked && (
        <div>
          <Button
            disabled={sending}
            onClick={() => {
              setSending(true);
              bridge.sendCapturesNow?.();
              for (const ms of [1500, 4000]) window.setTimeout(() => setRead(readCaptureStatus(bridge)), ms);
              window.setTimeout(() => setSending(false), 4500);
            }}
          >
            {sending ? t('Enviando…') : t('Enviar agora')}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Em português; traduzido com t() ao exibir. */
const BIO_REASON: Record<string, string> = {
  canceled: 'Cancelado: a biometria não foi ativada.',
  keystore: 'O Android não conseguiu guardar a chave. Confira se há uma digital cadastrada.',
};

/**
 * Entrada por biometria neste celular: confirma a senha uma vez; o servidor envelopa a chave do banco para o
 * aparelho e o segredo fica no Android Keystore atrás da digital. Depois, a digital do bloqueio já entra.
 */
export function BiometricSetup({ bridge, device }: { bridge: PedAndroidBridge; device: Device }) {
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, refresh] = useState(0);
  if (!bridge.enableBiometric || !bridge.biometricAvailable) {
    return (
      <p className="text-xs text-muted">
        {t('Atualize o app (Mais › App Android) para entrar com a digital.')}
      </p>
    );
  }
  if (!bridge.biometricAvailable())
    return (
      <p className="text-xs text-muted">
        {t('Cadastre uma digital no Android para poder entrar no PED Grana sem digitar a senha.')}
      </p>
    );
  const on = !!bridge.biometricEnabled?.() && device.biometricUnlock;
  const done = async () => {
    await qc.invalidateQueries({ queryKey: K.devices });
    refresh((n) => n + 1);
  };
  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      const { secret } = await api<DeviceUnlockKey>(`/api/devices/${device.id}/unlock-key`, {
        method: 'POST',
        body: { password },
      });
      const result = waitBiometric('enable');
      bridge.enableBiometric!(secret);
      const r = await result;
      if (!r.ok) {
        await api(`/api/devices/${device.id}/unlock-key`, { method: 'DELETE' });
        setError(t(BIO_REASON[r.reason ?? ''] ?? 'A biometria não foi ativada.'));
      } else setPassword('');
      await done();
    } catch (e) {
      setError(e instanceof HttpError && e.status === 401 ? t('Senha incorreta.') : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    setBusy(true);
    setError(null);
    try {
      bridge.disableBiometric?.();
      await api(`/api/devices/${device.id}/unlock-key`, { method: 'DELETE' });
      await done();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" aria-label={t('Entrada por biometria')} role="group">
      {on ? (
        <>
          <p className="text-sm">
            <strong>{t('Entrada por biometria ativa.')}</strong>{' '}
            {t('A digital do bloqueio já entra no app, sem a senha.')}
          </p>
          <div>
            <Button disabled={busy} onClick={() => void disable()}>
              {t('Desativar')}
            </Button>
          </div>
        </>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void enable();
          }}
        >
          <p className="text-sm">
            {t(
              'Entre com a digital em vez de digitar a senha. Confirme a senha uma vez para ativar; ela continua valendo sempre.',
            )}
          </p>
          <Field label={t('Senha do app')}>
            {(fid) => (
              <Input
                id={fid}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          <div>
            <Button type="submit" variant="primary" disabled={busy || password.length < PASSWORD_MIN}>
              {t('Ativar biometria')}
            </Button>
          </div>
        </form>
      )}
      <FormError message={error} />
    </div>
  );
}

/**
 * Aviso no Início (só no app Android): capturas guardadas no celular que não foram enviadas. Aparece quando a
 * fila segue parada em duas leituras seguidas (30 s) e o último envio tem mais de 10 min; tocar envia na hora.
 */
export function CaptureQueueAlert() {
  const bridge = androidBridge();
  const [state, setState] = useState<{ queued: number; stuck: boolean } | null>(null);
  useEffect(() => {
    if (!bridge?.captureStatus) return;
    let before = 0;
    const read = () => {
      const r = readCaptureStatus(bridge);
      if (!r.ok || r.state.revoked) return setState(null);
      const old = !r.state.lastSentAt || Date.now() - r.state.lastSentAt > 10 * 60_000;
      const queued = r.state.queued;
      setState(queued > 0 && old && before > 0 ? { queued, stuck: true } : null);
      before = queued > 0 && old ? queued : 0;
    };
    read();
    const timer = window.setInterval(read, 30_000);
    return () => window.clearInterval(timer);
  }, [bridge]);
  if (!bridge || !state?.stuck) return null;
  return (
    <button
      type="button"
      className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-warn px-3 text-left text-sm"
      onClick={() => {
        bridge.sendCapturesNow?.();
        setState(null);
      }}
    >
      <span>{tn(state.queued, '{n} captura não enviada', '{n} capturas não enviadas')}</span>
      <span className="font-semibold text-brand">{t('Enviar agora')}</span>
    </button>
  );
}

/** Mais › Segurança › Entrada por biometria (só dentro do app Android pareado). */
export function BiometricSheet({ onClose }: { onClose: () => void }) {
  const devices = useQuery({ queryKey: K.devices, queryFn: () => api<Device[]>('/api/devices') });
  const bridge = androidBridge();
  const pairedHere = bridge?.pairedDeviceId() ?? '';
  const active = devices.data?.find((d) => d.id === pairedHere && !d.revokedAt);
  return (
    <Sheet title={t('Entrada por biometria')} onClose={onClose}>
      {bridge && active ? (
        <BiometricSetup bridge={bridge} device={active} />
      ) : (
        <p className="text-sm text-muted">
          {t('Pareie este celular em Mais › Dispositivos e capturas para entrar com a digital.')}
        </p>
      )}
    </Sheet>
  );
}

export const useAndroidApk = () =>
  useQuery({ queryKey: K.android, queryFn: () => api<AndroidApkInfo>('/api/android') });

/** Texto curto para o item do menu Mais. */
export function androidApkHint(apk: AndroidApkInfo | undefined, installed: string | null): string {
  if (!apk) return t('app para o celular');
  if (!apk.available) return t('ainda não publicado');
  if (!installed) return t('baixar a versão {v}', { v: apk.versionName });
  return installed === apk.versionName
    ? t('versão {v}, a mais recente', { v: installed })
    : t('atualização {v} disponível', { v: apk.versionName });
}

/** Mais › App Android: baixar o APK (no navegador do celular) ou a atualização (dentro do app). */
export function AndroidAppSheet({ onClose }: { onClose: () => void }) {
  const apk = useAndroidApk();
  const installed = androidAppVersion(navigator.userAgent);
  return (
    <Sheet title={t('App Android')} onClose={onClose}>
      <section className="flex flex-col gap-2" aria-label={t('App Android')}>
        {apk.data && !apk.data.available && (
          <p className="text-sm text-muted">{t('O app Android ainda não foi publicado neste servidor.')}</p>
        )}
        {apk.data?.available && (
          <>
            <p className="text-sm">
              {t('Versão {v} · {size} MB · publicada em {when}', {
                v: apk.data.versionName,
                size: (apk.data.size / 1048576).toLocaleString(intlLocale(), {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                }),
                when: dateTime(apk.data.builtAt),
              })}
              {installed && (
                <span className="text-muted">
                  {' '}
                  ·{' '}
                  {installed === apk.data.versionName
                    ? t('é a que você está usando')
                    : t('você usa a {v}', { v: installed })}
                </span>
              )}
            </p>
            {installed !== apk.data.versionName && (
              <div>
                <a
                  className="inline-flex min-h-10 items-center rounded-lg bg-brand px-4 text-sm font-semibold text-white"
                  href="/api/android/apk"
                  download
                >
                  {installed ? t('Baixar atualização') : t('Baixar o app')}
                </a>
              </div>
            )}
            {!installed && (
              <p className="text-xs text-muted">
                {t(
                  'Abra este endereço no navegador do celular (com a Tailscale ligada), baixe e abra o arquivo. O Android vai pedir para permitir a instalação pelo navegador. Se a Tailscale usar divisão de túnel por app (App-based split tunneling), inclua o PED Grana nela; senão o app não alcança o servidor. Depois, abra o PED Grana, entre e volte aqui para parear.',
                )}
              </p>
            )}
          </>
        )}
        <FormError message={apk.error?.message} />
      </section>
    </Sheet>
  );
}
