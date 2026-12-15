import {
  BACKUP_PASSWORD_HEADER,
  CSRF_HEADER,
  PASSWORD_MIN,
  WIPE_PHRASE,
  type BackupCheck,
  type BackupInfo,
  type BackupList,
} from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api, HttpError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { DriveSection } from './DriveSection';

/** Em português; traduzido com t() ao exibir. */
const KIND_LABELS: Record<BackupInfo['kind'], string> = {
  auto: 'automático',
  manual: 'manual',
  safety: 'antes de restaurar',
};

const size = (b: number) =>
  b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

const errorText = (e: unknown, wrong: string) =>
  e instanceof HttpError && e.status === 401
    ? wrong
    : e instanceof HttpError && e.status === 429
      ? t('Muitas tentativas. Tente de novo em {s} s.', { s: e.body.retryAfterSeconds ?? 60 })
      : e instanceof Error
        ? e.message
        : t('Não foi possível concluir.');

/** Envia o arquivo do backup com a senha da época dele (header URI-encoded; nunca vai para a URL). */
async function sendRestore(file: File, password: string): Promise<{ createdAt: string }> {
  const res = await fetch('/api/backups/restore', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      [CSRF_HEADER]: '1',
      'content-type': 'application/octet-stream',
      [BACKUP_PASSWORD_HEADER]: encodeURIComponent(password),
    },
    body: file,
  });
  const data = (await res.json().catch(() => ({ error: t('resposta inválida do servidor') }))) as {
    error: string;
    createdAt: string;
  };
  if (!res.ok) throw new HttpError(res.status, data);
  return data;
}

/**
 * Restauração a partir de um arquivo .pedbak. Usada em Mais (substitui os dados atuais, com cópia de
 * segurança antes) e na tela inicial de uma instalação nova.
 */
export function RestoreForm({ onRestored }: { onRestored: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await sendRestore(file, password);
      setPassword('');
      onRestored();
    } catch (e) {
      setError(errorText(e, t('Senha do backup incorreta.')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Field label={t('Arquivo do backup (.pedbak)')}>
        {(id) => (
          <Input
            id={id}
            type="file"
            accept=".pedbak"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        )}
      </Field>
      <Field label={t('Senha do app na época do backup')}>
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <FormError message={error} />
      <ConfirmButton
        label={busy ? t('Restaurando…') : t('Restaurar')}
        confirm={t('Substituir os dados atuais?')}
        disabled={busy || !file || password.length < PASSWORD_MIN}
        onConfirm={() => void run()}
      />
    </div>
  );
}

/** Mais › Backup e dados (1.7): backups cifrados, restauração, exportação legível e apagar tudo. */
/** Situação da última conferência (o backup foi aberto numa cópia e checado, sem trocar nada). */
function checkText(c: BackupCheck | undefined): { text: string; bad: boolean } | null {
  if (!c) return null;
  if (c.status === 'ok')
    return {
      text: t('conferido: abre, {n} lançamentos', { n: String(c.transactions ?? 0) }),
      bad: false,
    };
  if (c.status === 'other_password')
    return { text: t('de antes da troca de senha: abre só com a senha da época'), bad: false };
  return { text: t('com defeito: não abre'), bad: true };
}

function CheckButton({ name }: { name: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="flex min-h-10 items-center rounded-lg px-2 text-sm text-brand disabled:opacity-50"
      onClick={async () => {
        setBusy(true);
        try {
          await api(`/api/backups/${encodeURIComponent(name)}/check`, { method: 'POST' });
          await qc.invalidateQueries({ queryKey: ['backups'] });
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? t('Testando…') : t('Testar')}
    </button>
  );
}

export function BackupSheet({
  onClose,
  onSignedOut,
  driveResult,
}: {
  onClose: () => void;
  onSignedOut: () => void;
  /** Resultado da volta do Google, quando a tela abre por ela. */
  driveResult?: string | null;
}) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['backups'], queryFn: () => api<BackupList>('/api/backups') });
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = async () => {
    setMaking(true);
    setError(null);
    try {
      await api('/api/backups', { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) {
      setError(errorText(e, ''));
    } finally {
      setMaking(false);
    }
  };
  const items = list.data?.items ?? [];

  return (
    <Sheet title={t('Backup e dados')} onClose={onClose}>
      <section className="flex flex-col gap-2">
        <h3 className="font-display font-bold">Backups</h3>
        <p className="text-xs text-muted">
          {list.data
            ? t(
                'Cópias cifradas do banco: só abrem com a senha do app da época. Há um automático por dia em {dir}.',
                { dir: list.data.dir },
              )
            : t('Cópias cifradas do banco: só abrem com a senha do app da época. Há um automático por dia.')}
        </p>
        <Button variant="primary" onClick={() => void make()} disabled={making}>
          {making ? t('Fazendo backup…') : t('Fazer backup agora')}
        </Button>
        <FormError message={error} />
        {items.length > 0 && (
          <ul className="flex flex-col">
            {items.map((b) => (
              <li
                key={b.name}
                className="flex items-center justify-between gap-2 border-t border-line py-1.5"
              >
                <span className="flex flex-col">
                  <span className="text-sm">{dateTime(b.createdAt)}</span>
                  <span className="text-xs text-muted">
                    {t(KIND_LABELS[b.kind])} · {size(b.sizeBytes)}
                  </span>
                  {checkText(b.check) && (
                    <span className={`text-xs ${checkText(b.check)!.bad ? 'text-exc' : 'text-rec'}`}>
                      {checkText(b.check)!.text}
                    </span>
                  )}
                </span>
                <CheckButton name={b.name} />
                <a
                  href={`/api/backups/${encodeURIComponent(b.name)}`}
                  download={b.name}
                  aria-label={t('Baixar backup de {when}', { when: dateTime(b.createdAt) })}
                  className="flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-brand"
                >
                  <Download size={16} /> {t('Baixar')}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <DriveSection result={driveResult} />

      <section className="flex flex-col gap-2 border-t border-line pt-3">
        <h3 className="font-display font-bold">{t('Restaurar')}</h3>
        <p className="text-xs text-muted">
          {t(
            'Troca todos os dados pelos do backup. Antes, o app guarda uma cópia do estado atual (“antes de restaurar”). Depois, entre com a senha da época do backup.',
          )}
        </p>
        <RestoreForm onRestored={onSignedOut} />
      </section>

      <section className="flex flex-col gap-2 border-t border-line pt-3">
        <h3 className="font-display font-bold">{t('Exportar')}</h3>
        <p className="text-xs text-muted">
          {t('Arquivo legível, sem criptografia, com todos os dados. Guarde em lugar seguro.')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <a
            href="/api/export/json"
            download
            className="flex min-h-11 items-center justify-center rounded-xl border border-line text-sm font-semibold"
          >
            JSON
          </a>
          <a
            href="/api/export/csv"
            download
            className="flex min-h-11 items-center justify-center rounded-xl border border-line text-sm font-semibold"
          >
            CSV (zip)
          </a>
        </div>
      </section>

      <WipeSection onWiped={onSignedOut} />
    </Sheet>
  );
}

function WipeSection({ onWiped }: { onWiped: () => void }) {
  const [password, setPassword] = useState('');
  const [phrase, setPhrase] = useState('');
  const [deleteBackups, setDeleteBackups] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/data/wipe', { method: 'POST', body: { password, confirm: phrase, deleteBackups } });
      onWiped();
    } catch (e) {
      setError(errorText(e, t('Senha incorreta.')));
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="font-display font-bold text-desp">{t('Apagar tudo')}</h3>
      <p className="text-xs text-muted">
        {t(
          'Remove o banco, a senha e os arquivos recebidos. O app volta ao início. Os backups ficam, a menos que você marque abaixo.',
        )}
      </p>
      <Field label={t('Senha do app')}>
        {(id) => (
          <Input
            id={id}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('Digite {phrase}', { phrase: WIPE_PHRASE })}>
        {(id) => <Input id={id} value={phrase} onChange={(e) => setPhrase(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={deleteBackups} onChange={(e) => setDeleteBackups(e.target.checked)} />
        {t('Apagar também os backups')}
      </label>
      <FormError message={error} />
      <ConfirmButton
        label={t('Apagar tudo')}
        confirm={t('Apagar definitivamente?')}
        disabled={busy || !password || phrase !== WIPE_PHRASE}
        onConfirm={() => void run()}
      />
    </section>
  );
}
