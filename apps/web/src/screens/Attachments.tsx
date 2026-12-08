import { ATTACHMENT_MAX_BYTES, type AttachmentInfo } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Download, FileText, Paperclip } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { FormError } from '@/components/ui/field';
import { api, uploadFile } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { t } from '@/lib/i18n';
import { K } from '@/lib/queries';

/**
 * Comprovantes do lançamento (4.5): foto ou PDF, até 10 MB. O servidor confere o formato pelos bytes e guarda
 * cifrado; aqui só listamos, mostramos a miniatura das imagens comuns e baixamos. Remover é lógico (auditado).
 */
const INLINE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const size = (b: number) =>
  b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

export function Attachments({ transactionId, disabled }: { transactionId: string; disabled: boolean }) {
  const qc = useQueryClient();
  const key = [...K.transactions, 'attachments', transactionId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<AttachmentInfo[]>(`/api/transactions/${transactionId}/attachments`),
  });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setWorking(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (file.size > ATTACHMENT_MAX_BYTES) return setError(t('O comprovante passa de 10 MB.'));
    void run(() => uploadFile(`/api/transactions/${transactionId}/attachments`, file, file.name));
  };
  const list = q.data ?? [];

  return (
    <section aria-label={t('Comprovantes')} className="flex flex-col gap-2">
      <h3 className="font-display font-bold">{t('Comprovantes')}</h3>
      {list.length > 0 && (
        <ul className="flex flex-col gap-2">
          {list.map((a) => (
            <li key={a.id} className="flex items-center gap-2 rounded-xl border border-line p-2">
              <a
                href={`/api/attachments/${a.id}?inline=1`}
                target="_blank"
                rel="noopener"
                className="shrink-0"
                aria-label={t('Ver {name}', { name: a.fileName })}
              >
                {INLINE.has(a.mime) ? (
                  <img
                    src={`/api/attachments/${a.id}?inline=1`}
                    alt=""
                    loading="lazy"
                    className="size-12 rounded-lg object-cover"
                  />
                ) : (
                  <span className="flex size-12 items-center justify-center rounded-lg bg-chip">
                    <FileText size={20} />
                  </span>
                )}
              </a>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{a.fileName}</span>
                <span className="text-xs text-muted">
                  {size(a.size)} · {dateTime(a.createdAt)}
                </span>
              </span>
              <a
                href={`/api/attachments/${a.id}`}
                download={a.fileName}
                aria-label={t('Baixar {name}', { name: a.fileName })}
                className="flex min-h-10 items-center rounded-lg px-2 text-brand"
              >
                <Download size={16} />
              </a>
              {!disabled && (
                <ConfirmButton
                  label={t('Remover')}
                  confirm={t('Remover mesmo?')}
                  disabled={working}
                  onConfirm={() => void run(() => api(`/api/attachments/${a.id}`, { method: 'DELETE' }))}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="flex gap-2">
          {/* Com `capture` o Android abre direto a câmera (sem PDF); por isso há também o seletor de arquivos. */}
          <PickButton
            label={working ? t('Enviando…') : t('Tirar foto')}
            icon={<Camera size={16} />}
            accept="image/*,application/pdf"
            capture
            disabled={working}
            onPick={pick}
          />
          <PickButton
            label={t('Anexar foto ou PDF')}
            icon={<Paperclip size={16} />}
            accept="image/*,application/pdf"
            disabled={working}
            onPick={pick}
          />
        </div>
      )}
      <FormError message={error ?? q.error?.message} />
    </section>
  );
}

function PickButton({
  label,
  icon,
  accept,
  capture,
  disabled,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  accept: string;
  capture?: boolean;
  disabled: boolean;
  onPick: (f: File | undefined) => void;
}) {
  return (
    <label
      className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-line px-2 text-[14px] font-semibold text-brand ${disabled ? 'opacity-50' : ''}`}
    >
      {icon} {label}
      <input
        type="file"
        accept={accept}
        capture={capture ? 'environment' : undefined}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          onPick(f);
        }}
      />
    </label>
  );
}
