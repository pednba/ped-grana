import { DRIVE_DEFAULT_FOLDER, type DriveStatus } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { t } from '@/lib/i18n';

/** Resultado da volta do Google (`/?drive=...`). Em português; traduzido com t() ao exibir. */
export const DRIVE_RESULTS: Record<string, string> = {
  connected: 'Google Drive conectado. O backup mais recente está sendo enviado.',
  denied: 'A autorização foi cancelada no Google.',
  expired: 'O pedido de autorização expirou. Tente conectar de novo.',
  locked: 'O app estava bloqueado. Desbloqueie e conecte de novo.',
  error: 'O Google não concluiu a conexão. Confira o Client ID, o secret e a URI de redirecionamento.',
};

/** Aviso sobre a pasta: com drive.file o app só cria e vê a própria pasta, na raiz do Meu Drive. */
const FOLDER_NOTE =
  'O app cria uma pasta própria na raiz do Meu Drive; ele não consegue usar uma pasta que já existe. Use um nome que ainda não exista no seu Drive, para não confundir apps de sincronização. Depois você pode renomear ou mover a pasta no próprio Drive: o app continua usando a mesma.';

/** Backup › Google Drive: cliente OAuth do usuário, conectar (só drive.file), pasta e envio. */
export function DriveSection({ result }: { result?: string | null }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['drive'], queryFn: () => api<DriveStatus>('/api/drive') });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = q.data;

  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'redirectUri' in r) qc.setQueryData(['drive'], r);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const connect = () =>
    call(async () => {
      const { url } = await api<{ url: string }>('/api/drive/connect');
      window.location.assign(url);
    });

  if (!s) return null;
  const path = s.folderName ?? '';
  const openFolder = s.folderUrl && (
    <a href={s.folderUrl} target="_blank" rel="noreferrer" className="text-sm underline">
      {t('Abrir a pasta no Drive')}
    </a>
  );
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="font-display font-bold">Google Drive</h3>
      {result && DRIVE_RESULTS[result] && (
        <p role="status" className="text-sm">
          {t(DRIVE_RESULTS[result])}
        </p>
      )}
      {!s.configured || editing ? (
        <DriveConfig
          s={s}
          busy={busy}
          onSave={async (body) => {
            if (await call(() => api<DriveStatus>('/api/drive/config', { method: 'PUT', body })))
              setEditing(false);
          }}
          onCancel={s.configured ? () => setEditing(false) : undefined}
        />
      ) : s.connected ? (
        <>
          <p className="text-xs text-muted">
            {s.connectedAt
              ? t('Conectado desde {when}. Cada backup vai também para a pasta “{path}” do seu Drive.', {
                  when: dateTime(s.connectedAt),
                  path,
                })
              : t('Conectado. Cada backup vai também para a pasta “{path}” do seu Drive.', { path })}
          </p>
          {openFolder}
          <p className="text-sm">
            {s.lastUploadAt
              ? t('Último envio: {when}', { when: dateTime(s.lastUploadAt) })
              : t('Nenhum envio ainda.')}
          </p>
          {s.lastError && (
            <p role="alert" className="text-sm text-desp">
              {t('Falha no último envio: {error}', { error: s.lastError })}
            </p>
          )}
          <FolderEdit
            key={s.folderName}
            current={s.folderName}
            busy={busy}
            onSave={(folderName) =>
              void call(() => api<DriveStatus>('/api/drive/folder', { method: 'PUT', body: { folderName } }))
            }
          />
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void call(() => api<DriveStatus>('/api/drive/upload', { method: 'POST' }))}
          >
            {busy ? t('Enviando…') : t('Enviar o último backup agora')}
          </Button>
          <ConfirmButton
            label={t('Desconectar')}
            confirm={t('Desconectar o Drive?')}
            disabled={busy}
            onConfirm={() => void call(() => api<DriveStatus>('/api/drive/disconnect', { method: 'POST' }))}
          />
        </>
      ) : (
        <>
          <p className="text-xs text-muted">
            {t(
              'O Google vai pedir autorização para o app criar e ver só os arquivos que ele mesmo criar no seu Drive. Pasta: “Meu Drive › {path}”.',
              { path },
            )}
          </p>
          {!s.folderUrl && <p className="text-xs text-muted">{t(FOLDER_NOTE)}</p>}
          {openFolder}
          {s.lastError && (
            <p role="alert" className="text-sm text-desp">
              {s.lastError}
            </p>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void connect()}>
            {t('Conectar ao Google Drive')}
          </Button>
          <Button variant="ghost" onClick={() => setEditing(true)}>
            {t('Alterar Client ID, secret ou pasta')}
          </Button>
        </>
      )}
      <FormError message={error} />
    </section>
  );
}

function DriveConfig({
  s,
  busy,
  onSave,
  onCancel,
}: {
  s: DriveStatus;
  busy: boolean;
  onSave: (b: { clientId: string; clientSecret?: string; folderName: string }) => void;
  onCancel?: () => void;
}) {
  const [clientId, setClientId] = useState(s.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [folder, setFolder] = useState(s.folderName || DRIVE_DEFAULT_FOLDER);
  return (
    <div className="flex flex-col gap-2">
      <details className="text-xs text-muted">
        <summary className="cursor-pointer font-semibold">{t('Como obter o Client ID e o secret')}</summary>
        <ol className="mt-1 list-decimal pl-4">
          <li>{t('No Google Cloud Console, crie um projeto e ative a “Google Drive API”.')}</li>
          <li>
            {t(
              'Em “Google Auth Platform”, configure o app (Externo) e publique-o (“Em produção”); senão a autorização expira em 7 dias.',
            )}
          </li>
          <li>
            {t('Em “Clientes”, crie um “Aplicativo da Web” com esta URI de redirecionamento autorizada:')}
          </li>
        </ol>
        <code className="mt-1 block break-all rounded bg-chip p-1.5">{s.redirectUri}</code>
      </details>
      <Field label="Client ID">
        {(id) => (
          <Input id={id} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
        )}
      </Field>
      <Field label="Client secret">
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="off"
            placeholder={s.configured ? t('guardado (deixe vazio para manter)') : ''}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('Nome da pasta no Drive')}>
        {(id) => <Input id={id} value={folder} onChange={(e) => setFolder(e.target.value)} />}
      </Field>
      <p className="text-xs text-muted">{t(FOLDER_NOTE)}</p>
      <Button
        variant="primary"
        disabled={busy || !clientId.trim() || (!s.configured && !secret.trim()) || !folder.trim()}
        onClick={() =>
          onSave({ clientId, ...(secret.trim() ? { clientSecret: secret } : {}), folderName: folder })
        }
      >
        {t('Salvar')}
      </Button>
      {onCancel && (
        <Button variant="ghost" onClick={onCancel}>
          {t('Cancelar')}
        </Button>
      )}
    </div>
  );
}

function FolderEdit({
  current,
  busy,
  onSave,
}: {
  current: string;
  busy: boolean;
  onSave: (p: string) => void;
}) {
  const [folder, setFolder] = useState(current);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Field label={t('Nome da pasta no Drive')}>
            {(id) => <Input id={id} value={folder} onChange={(e) => setFolder(e.target.value)} />}
          </Field>
        </div>
        <Button disabled={busy || !folder.trim() || folder.trim() === current} onClick={() => onSave(folder)}>
          {t('Renomear')}
        </Button>
      </div>
      <p className="text-xs text-muted">{t('Renomeia a pasta do app no Drive; não cria outra.')}</p>
    </div>
  );
}
