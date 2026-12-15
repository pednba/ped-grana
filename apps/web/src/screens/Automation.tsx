/**
 * Mais › Dispositivos e capturas › Automação (computador) — Fase 3, marco 3.0 (documento interno, seção 9).
 *
 * Histórico das execuções do robô de faturas (só status, passo, motivo e contagens). Dentro do app do
 * computador (ponte `window.PedDesktop`), também parear este computador, buscar agora e o horário do agendador.
 */
import type { AutomationReason, AutomationRun, AutomationRunStatus, Card, DeviceCreated } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PositionSummary } from './BankProducts';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FormError, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { desktopBridge, type PedDesktopBridge } from '@/lib/desktop-bridge';
import { dateTime } from '@/lib/format';
import { t, tn } from '@/lib/i18n';
import { K, useCards } from '@/lib/queries';

export const AUTOMATION_RUNS_KEY = ['automation-runs'];

/** Em português; traduzidos com t() ao exibir. */
const STATUS_LABEL: Record<AutomationRunStatus, string> = {
  running: 'em andamento',
  ok: 'concluída',
  nothing_to_do: 'nada a buscar',
  needs_human: 'precisa de você',
  aborted: 'interrompida',
  failed: 'falhou',
};
const STATUS_TONE: Record<AutomationRunStatus, 'rec' | 'warn' | 'exc' | 'brand'> = {
  running: 'brand',
  ok: 'rec',
  nothing_to_do: 'rec',
  needs_human: 'warn',
  aborted: 'warn',
  failed: 'exc',
};
const REASON_LABEL: Record<AutomationReason, string> = {
  login_timeout: 'O login no banco não foi concluído a tempo.',
  login_rejected:
    'O banco recusou a senha ou o acesso está bloqueado. O login automático foi pausado até você salvar o acesso de novo.',
  forbidden_page: 'A página tinha termos de pagamento ou transferência: o robô parou sem mexer em nada.',
  host_not_allowed: 'O navegador saiu dos endereços permitidos: o robô parou.',
  layout_changed: 'A página do banco mudou; o robô precisa de ajuste.',
  download_failed: 'Não foi possível baixar um arquivo do banco.',
  upload_failed: 'Não foi possível enviar um arquivo ao servidor.',
  browser_missing: 'Microsoft Edge não encontrado neste computador.',
  user_cancelled: 'Cancelada por você.',
  not_mapped: 'Esta tela do banco ainda não foi mapeada (falta a sessão de reconhecimento).',
};

export const runStatusLabel = (s: AutomationRunStatus) => t(STATUS_LABEL[s] ?? s);
export const runReasonLabel = (r: AutomationReason) => t(REASON_LABEL[r] ?? r);

/**
 * Cartão que o robô não achou no seletor do Itaú: o passo traz os finais ("cartao_nao_achado_8137_1234"; nas
 * versões antigas do app, só a contagem "cartao_nao_achado_1"). Devolve a frase com o nome dos cartões.
 */
export function cardNotFoundLabel(step: string | null, cards: readonly Card[] | undefined): string | null {
  const m = step?.match(/^cartao_nao_achado_(.+)$/);
  if (!m) return null;
  const parts = m[1]!.split('_');
  if (parts.length === 1 && /^\d{1,2}$/.test(parts[0]!))
    return tn(
      Number(parts[0]),
      '{n} cartão não foi achado no Itaú: confira o final em Contas.',
      '{n} cartões não foram achados no Itaú: confira os finais em Contas.',
    );
  const names = parts.map((last4) => {
    const card = cards?.find((c) => c.last4Main === last4 || c.plastics.some((p) => p.last4 === last4));
    if (last4 === 'x') return t('cartão sem final');
    return card ? t('{card} (final {last4})', { card: card.name, last4 }) : t('final {last4}', { last4 });
  });
  return t('Não achado no Itaú: {cards}. Confira o final principal em Contas.', { cards: names.join(', ') });
}

export function AutomationSection() {
  const cards = useCards();
  const runs = useQuery({
    queryKey: AUTOMATION_RUNS_KEY,
    queryFn: () => api<AutomationRun[]>('/api/automation/runs'),
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 10_000 : false),
  });
  const bridge = desktopBridge();
  const last = runs.data?.[0];

  return (
    <section className="flex flex-col gap-2" aria-label={t('Automação (computador)')}>
      <span className="text-xs font-semibold text-muted uppercase">{t('Automação (computador)')}</span>
      <p className="text-sm text-muted">
        {t(
          'O app do computador abre o site do Itaú, entra com o acesso guardado só nele (confirmações no celular, iToken e captcha são sempre seus), baixa o extrato da conta e as faturas que faltam, lê a posição dos investimentos e manda para cá. Ele só lê: nunca paga, transfere nem resgata.',
        )}
      </p>
      {bridge && <DesktopSetup bridge={bridge} />}
      <PositionSummary />
      {runs.data?.length === 0 && <p className="text-sm text-muted">{t('Nenhuma execução ainda.')}</p>}
      {last && (
        <p className="text-sm">
          {t('Último resultado:')}{' '}
          <Badge tone={STATUS_TONE[last.status]}>{runStatusLabel(last.status)}</Badge>{' '}
          <span className="text-muted">· {dateTime(last.startedAt)}</span>
        </p>
      )}
      {!!runs.data?.length && (
        <ul className="flex flex-col" aria-label={t('Execuções')}>
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-col gap-0.5 border-b border-line py-2 last:border-0">
              <div className="flex items-center gap-2 text-xs text-muted">
                <span>{dateTime(r.startedAt)}</span>
                <span>· {r.deviceName}</span>
                <span>· {r.trigger === 'schedule' ? t('agendada') : t('manual')}</span>
                <span className="ml-auto">
                  <Badge tone={STATUS_TONE[r.status]}>{runStatusLabel(r.status)}</Badge>
                </span>
              </div>
              {r.reason && (
                <div className="text-sm">
                  {cardNotFoundLabel(r.step, cards.data) ?? runReasonLabel(r.reason)}
                </div>
              )}
              <div className="text-xs text-muted">
                {[
                  tn(r.filesDownloaded, '{n} arquivo baixado', '{n} arquivos baixados'),
                  tn(r.filesImported, '{n} importado', '{n} importados'),
                  r.step && !cardNotFoundLabel(r.step, undefined) ? t('passo: {step}', { step: r.step }) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </li>
          ))}
        </ul>
      )}
      <FormError message={runs.error?.message} />
    </section>
  );
}

type BridgeState = {
  paired: boolean;
  running: boolean;
  edgeFound: boolean;
  schedule: { enabled: boolean; hour: number };
  /** null: versão do app sem a opção. */
  openAtLogin: boolean | null;
};

/** Pareamento, "Buscar no Itaú agora" e agendador deste computador (só dentro do app do computador). */
export function DesktopSetup({ bridge }: { bridge: PedDesktopBridge }) {
  const qc = useQueryClient();
  const [state, setState] = useState<BridgeState | null>(null);
  const [name, setName] = useState(() => t('Computador'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [paired, status, schedule, openAtLogin] = await Promise.all([
        bridge.isPaired(),
        bridge.status(),
        bridge.getSchedule(),
        bridge.getOpenAtLogin ? bridge.getOpenAtLogin() : Promise.resolve(null),
      ]);
      setState({ paired, running: status.running, edgeFound: status.edgeFound, schedule, openAtLogin });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [bridge]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
      await Promise.all(
        [K.devices, AUTOMATION_RUNS_KEY].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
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
        body: { name: name.trim().slice(0, 60) || 'Computador', kind: 'desktop' },
      });
      await bridge.pair(d.token);
    });
  const setSchedule = (s: BridgeState['schedule']) => run(() => bridge.setSchedule(s));

  if (!state)
    return (
      <div className="rounded-xl border border-line p-3" role="group" aria-label={t('Este computador')}>
        <p className="text-sm text-muted">{t('Carregando…')}</p>
        <FormError message={error} />
      </div>
    );

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-line p-3"
      role="group"
      aria-label={t('Este computador')}
    >
      {!state.paired ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void pair();
          }}
        >
          <p className="text-sm">
            {t('Este computador ainda não está pareado. Pareie para o robô poder enviar as faturas.')}
          </p>
          <Field label={t('Nome do computador')}>
            {(fid) => (
              <Input id={fid} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            )}
          </Field>
          <div>
            <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
              {t('Parear este computador')}
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-sm">{t('Este computador está pareado.')}</p>
          {!state.edgeFound && (
            <p className="text-sm">
              <Badge tone="warn">{t('atenção')}</Badge> {t('Microsoft Edge não encontrado neste computador.')}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              disabled={busy || state.running || !state.edgeFound}
              onClick={() => void run(() => bridge.runNow())}
            >
              {t('Buscar no Itaú agora')}
            </Button>
            {state.running && <span className="text-sm text-muted">{t('O robô está rodando…')}</span>}
          </div>
          <fieldset className="flex flex-col gap-2 border-t border-line pt-2">
            <legend className="text-sm font-semibold">{t('Agendador')}</legend>
            <label className="flex min-h-11 items-center gap-2 text-[15px]">
              <input
                type="checkbox"
                checked={state.schedule.enabled}
                disabled={busy}
                onChange={(e) => void setSchedule({ ...state.schedule, enabled: e.target.checked })}
              />
              {t('Buscar extrato e faturas uma vez por dia')}
            </label>
            <Field
              label={t('A partir de')}
              hint={t('Na primeira vez que você usar o computador depois deste horário.')}
            >
              {(fid) => (
                <Select
                  id={fid}
                  value={state.schedule.hour}
                  disabled={busy || !state.schedule.enabled}
                  onChange={(e) => void setSchedule({ ...state.schedule, hour: Number(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {`${String(h).padStart(2, '0')}:00`}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {state.openAtLogin !== null && bridge.setOpenAtLogin && (
              <label className="flex min-h-11 items-center gap-2 text-[15px]">
                <input
                  type="checkbox"
                  checked={state.openAtLogin}
                  disabled={busy}
                  onChange={(e) => void run(() => bridge.setOpenAtLogin!(e.target.checked))}
                />
                {t('Abrir com o Windows (fica na bandeja, para a busca diária rodar sem você abrir o app)')}
              </label>
            )}
          </fieldset>
          <div>
            <Button disabled={busy} onClick={() => void run(() => bridge.unpair())}>
              {t('Desparear este computador')}
            </Button>
          </div>
          <p className="text-xs text-muted">
            {t('Para cortar o acesso no servidor também, revogue o computador na lista de aparelhos.')}
          </p>
        </>
      )}
      <FormError message={error} />
    </div>
  );
}
