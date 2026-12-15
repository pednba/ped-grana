/**
 * Linha do tempo do Google (Mais › Dados): importar as visitas exportadas do celular. Primeiro um resumo;
 * grava só ao confirmar. Ficam só onde e quando você esteve parado, no banco cifrado.
 */
import {
  PLACES_PER_RUN,
  type PlaceVisit,
  type TimelinePlacesResult,
  type TimelinePreview,
  type TimelineStatus,
} from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api, uploadFile } from '@/lib/api';
import { dateTime, dayMonth } from '@/lib/format';
import { t, tn } from '@/lib/i18n';

export const TIMELINE_KEY = ['timeline'];
export const useTimeline = () =>
  useQuery({ queryKey: TIMELINE_KEY, queryFn: () => api<TimelineStatus>('/api/timeline') });

const fullDay = (d: string) => `${dayMonth(d)}/${d.slice(0, 4)}`;

function period(s: { from: string | null; to: string | null }): string {
  if (!s.from || !s.to) return '';
  return s.from === s.to
    ? fullDay(s.from)
    : t('de {from} a {to}', { from: fullDay(s.from), to: fullDay(s.to) });
}

export function timelineHint(s: TimelineStatus | undefined): string {
  if (!s?.visits) return t('onde você esteve, para ajudar a categorizar');
  return tn(s.visits, '{n} visita, {period}', '{n} visitas, {period}', { period: period(s) });
}

export function TimelineSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useTimeline();
  const s = q.data;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<TimelinePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const go = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
    } finally {
      setBusy(false);
    }
  };
  const read = () =>
    go(async () => {
      if (!file) return;
      setPreview(await uploadFile<TimelinePreview>('/api/timeline/preview', file, file.name));
    });
  const confirm = () =>
    go(async () => {
      if (!preview) return;
      const r = await api<{ added: number; status: TimelineStatus }>('/api/timeline/confirm', {
        method: 'POST',
        body: { token: preview.token },
      });
      qc.setQueryData(TIMELINE_KEY, r.status);
      setPreview(null);
      setFile(null);
      setDone(tn(r.added, '{n} visita nova gravada.', '{n} visitas novas gravadas.'));
    });
  const save = (path: string, body: unknown, method = 'PUT') =>
    go(async () => {
      qc.setQueryData(TIMELINE_KEY, await api<TimelineStatus>(path, { method, body }));
    });
  const fetchNames = () =>
    go(async () => {
      try {
        const r = await api<TimelinePlacesResult>('/api/timeline/places/fetch', { method: 'POST' });
        qc.setQueryData(TIMELINE_KEY, r.status);
        void qc.invalidateQueries({ queryKey: [...TIMELINE_KEY, 'day'] });
        setDone(
          tn(r.fetched, '{n} lugar ganhou nome.', '{n} lugares ganharam nome.') +
            (r.notFound ? ' ' + t('{n} o Google não achou.', { n: r.notFound }) : ''),
        );
      } finally {
        void qc.invalidateQueries({ queryKey: TIMELINE_KEY });
      }
    });
  const erase = () =>
    go(async () => {
      qc.setQueryData(TIMELINE_KEY, await api<TimelineStatus>('/api/timeline', { method: 'DELETE' }));
      setDone(t('Visitas apagadas.'));
    });

  return (
    <Sheet title={t('Linha do tempo do Google')} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          {t(
            'Traga do Google Maps onde você esteve: ajuda a descobrir o que foi cada gasto (a feira de terça, o posto da viagem). Do arquivo ficam só as visitas (lugar, dia e hora), no banco cifrado; trajetos e o resto são descartados.',
          )}
        </p>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t('Como exportar do celular')}</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
            <li>{t('Configurações do Android › Localização › Serviços de localização › Linha do tempo.')}</li>
            <li>{t('Toque em "Exportar dados da Linha do tempo" e salve o arquivo .json.')}</li>
            <li>{t('Escolha esse arquivo aqui embaixo.')}</li>
          </ol>
        </details>

        {s && s.visits > 0 && (
          <p className="text-sm" role="status">
            {tn(
              s.visits,
              'Gravada: {n} visita em {places} lugares, {period}.',
              'Gravadas: {n} visitas em {places} lugares, {period}.',
              { places: s.places, period: period(s) },
            )}
            {s.importedAt && (
              <span className="text-muted">
                {' '}
                {t('Última importação: {when}.', { when: dateTime(s.importedAt) })}
              </span>
            )}
          </p>
        )}

        {!preview ? (
          <div className="flex flex-col gap-2">
            <Field label={t('Arquivo da Linha do tempo (.json)')}>
              {(id) => (
                <Input
                  id={id}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              )}
            </Field>
            <div>
              <Button disabled={!file || busy} onClick={() => void read()}>
                {busy ? t('Lendo o arquivo…') : t('Ler o arquivo')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2 rounded-xl border border-line p-3" role="status">
            <p className="text-sm font-medium">
              {tn(preview.visits, '{n} visita, {period}.', '{n} visitas, {period}.', {
                period: period(preview),
              })}
            </p>
            <p className="text-xs text-muted">
              {tn(preview.places, 'Em {n} lugar diferente.', 'Em {n} lugares diferentes.')}{' '}
              {preview.named > 0
                ? tn(preview.named, '{n} com nome do lugar.', '{n} com nome do lugar.')
                : t('O arquivo não traz o nome dos lugares, só onde ficam.')}{' '}
              {preview.already > 0 &&
                tn(preview.already, '{n} já estava gravada.', '{n} já estavam gravadas.')}
            </p>
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => void confirm()}>
                {busy ? t('Gravando…') : t('Gravar')}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>
                {t('Cancelar')}
              </Button>
            </div>
          </div>
        )}
        <FormError message={error} />
        {done && (
          <p className="text-sm text-rec" role="status">
            {done}
          </p>
        )}
        {s && s.visits > 0 && !preview && (
          <PlacesSection
            s={s}
            busy={busy}
            onSaveKey={(apiKey) => void save('/api/timeline/places-key', { apiKey })}
            onFetch={() => void fetchNames()}
            onUseInAi={(useInAi) => void save('/api/timeline/settings', { useInAi })}
          />
        )}
        {s && s.visits > 0 && !preview && (
          <div>
            <ConfirmButton
              label={t('Apagar visitas importadas')}
              confirm={tn(s.visits, 'Apagar {n} visita?', 'Apagar {n} visitas?')}
              disabled={busy}
              onConfirm={() => void erase()}
            />
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** Nome dos lugares (Places API com a chave da pessoa) e uso dos lugares no lote da IA. */
function PlacesSection({
  s,
  busy,
  onSaveKey,
  onFetch,
  onUseInAi,
}: {
  s: TimelineStatus;
  busy: boolean;
  onSaveKey: (key: string | null) => void;
  onFetch: () => void;
  onUseInAi: (on: boolean) => void;
}) {
  const [key, setKey] = useState('');
  return (
    <>
      <section className="flex flex-col gap-2" aria-label={t('Nome dos lugares')}>
        <h3 className="font-display font-bold">{t('Nome dos lugares')}</h3>
        <p className="text-xs text-muted">
          {t(
            'O arquivo do celular só diz onde fica cada lugar. Com uma chave sua da Places API do Google, o app busca o nome e o tipo (uma vez por lugar) e guarda no banco cifrado. O Google cobra por busca, mas dá 5.000 por mês de graça.',
          )}
        </p>
        {s.hasPlacesKey ? (
          <>
            <p className="text-sm" role="status">
              {tn(s.placesNamed, '{n} lugar com nome', '{n} lugares com nome')}
              {' · '}
              {t('{n} sem nome', { n: s.placesPending })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={busy || s.placesPending === 0} onClick={onFetch}>
                {busy
                  ? t('Buscando…')
                  : t('Buscar nomes (até {n})', { n: Math.min(PLACES_PER_RUN, s.placesPending) })}
              </Button>
              <ConfirmButton
                label={t('Remover chave')}
                confirm={t('Remover a chave do Google?')}
                disabled={busy}
                onConfirm={() => onSaveKey(null)}
              />
            </div>
          </>
        ) : (
          <>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">{t('Como criar a chave')}</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
                <li>
                  {t('Entre em console.cloud.google.com e crie um projeto (precisa de faturamento ativo).')}
                </li>
                <li>{t('Em APIs e serviços › Biblioteca, ative a "Places API (New)".')}</li>
                <li>
                  {t(
                    'Em Credenciais, crie uma chave de API e restrinja-a à Places API (New). Cole a chave aqui.',
                  )}
                </li>
              </ol>
            </details>
            <Field label={t('Chave da Places API do Google')}>
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  autoComplete="off"
                  placeholder="AIza…"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              )}
            </Field>
            <div>
              <Button
                variant="primary"
                disabled={busy || key.trim().length < 20}
                onClick={() => {
                  onSaveKey(key.trim());
                  setKey('');
                }}
              >
                {t('Salvar chave')}
              </Button>
            </div>
          </>
        )}
      </section>
      <section className="flex flex-col gap-1" aria-label={t('Lugares na IA')}>
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            className="size-5 accent-brand"
            checked={s.useInAi}
            disabled={busy}
            onChange={(e) => onUseInAi(e.target.checked)}
          />
          {t('Usar os lugares do dia nas sugestões da IA')}
        </label>
        <p className="text-xs text-muted">
          {t(
            'Junto de cada gasto, a IA recebe os lugares onde você esteve nos dias em que ele apareceu (sem casa e trabalho): o que se repete é o provável, como um Pix feito sempre no mesmo mercado. Só lugares com nome entram.',
          )}
        </p>
      </section>
    </>
  );
}

function placeLabel(v: PlaceVisit): string {
  if (v.name) return v.name;
  const type = (v.semanticType ?? '').toUpperCase();
  if (type.includes('HOME')) return t('Casa');
  if (type.includes('WORK')) return t('Trabalho');
  return t('Lugar sem nome');
}

function mapsUrl(v: PlaceVisit): string | null {
  if (v.lat == null || v.lng == null) return null;
  const place = v.placeId ? `&query_place_id=${encodeURIComponent(v.placeId)}` : '';
  return `https://www.google.com/maps/search/?api=1&query=${v.lat},${v.lng}${place}`;
}

/** No lançamento: as visitas da Linha do tempo no dia da compra (só aparece com visitas importadas). */
export function WhereWereYou({ day }: { day: string }) {
  const status = useTimeline();
  const has =
    (status.data?.visits ?? 0) > 0 &&
    !!status.data?.from &&
    day >= status.data.from &&
    day <= (status.data.to ?? '');
  const q = useQuery({
    queryKey: [...TIMELINE_KEY, 'day', day],
    queryFn: () => api<PlaceVisit[]>(`/api/timeline/day/${day}`),
    enabled: has,
  });
  if (!has || !q.data?.length) return null;
  return (
    <section aria-label={t('Onde você esteve nesse dia')} className="flex flex-col gap-1.5">
      <h3 className="font-display font-bold">{t('Onde você esteve nesse dia')}</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {q.data.map((v) => {
          const url = mapsUrl(v);
          return (
            <li key={v.id} className="flex items-baseline gap-2">
              <span className="tabular-nums text-muted">
                {v.startTime.slice(11, 16)}–{v.endTime.slice(11, 16)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {placeLabel(v)}
                {v.kind && v.kind !== v.name && <span className="text-xs text-muted"> · {v.kind}</span>}
              </span>
              {url && (
                <a
                  className="text-xs font-semibold text-brand underline"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('ver no mapa')}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
