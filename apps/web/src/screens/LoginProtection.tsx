import { type TurnstileStatus } from '@ped/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { TurnstileWidget } from '@/components/Turnstile';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { Field, FormError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { t } from '@/lib/i18n';

const KEY_RE = /^[0-9]x[\w-]{16,100}$/;

/** Mais › Proteção do login: Cloudflare Turnstile antes da senha (opcional). */
export function LoginProtectionSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['turnstile'],
    queryFn: () => api<TurnstileStatus>('/api/security/turnstile'),
  });
  const [siteKey, setSiteKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = q.data;
  const site = siteKey.trim();
  const hostParts = t('Em nomes de host, inclua {host}. Modo: “Gerenciado”.').split('{host}');

  const run = async (fn: () => Promise<TurnstileStatus>) => {
    setBusy(true);
    setError(null);
    try {
      qc.setQueryData(['turnstile'], await fn());
      void qc.invalidateQueries({ queryKey: ['auth'] });
      setSecretKey('');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Não foi possível concluir.'));
      setToken(null);
      setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={t('Proteção do login')} onClose={onClose}>
      <p className="text-sm text-muted">
        {t(
          'Antes da senha, a Cloudflare confere se quem está entrando é uma pessoa (Turnstile). A senha continua sendo a proteção principal; isto barra robôs e tentativas automáticas.',
        )}
      </p>
      {!s ? null : s.enabled ? (
        <section className="flex flex-col gap-2">
          <p role="status" className="text-sm font-semibold text-brand">
            {t('Ativa. O desbloqueio pede a verificação da Cloudflare.')}
          </p>
          <p className="text-xs text-muted">
            {t(
              'Se a Cloudflare ficar inacessível, o login para. Para sair dessa situação, apague o arquivo turnstile.json na pasta de dados do servidor.',
            )}
          </p>
          <FormError message={error} />
          <ConfirmButton
            label={t('Desativar')}
            confirm={t('Desativar a proteção?')}
            disabled={busy}
            onConfirm={() =>
              void run(() => api<TurnstileStatus>('/api/security/turnstile', { method: 'DELETE' }))
            }
          />
        </section>
      ) : (
        <section className="flex flex-col gap-2">
          <details className="text-xs text-muted">
            <summary className="cursor-pointer font-semibold">{t('Como obter as chaves')}</summary>
            <ol className="mt-1 list-decimal pl-4">
              <li>{t('No painel da Cloudflare, abra Turnstile e clique em “Adicionar widget”.')}</li>
              <li>
                {hostParts[0]}
                <code>{window.location.hostname}</code>
                {hostParts[1]}
              </li>
              <li>{t('Copie a Site key e a Secret key para os campos abaixo.')}</li>
            </ol>
          </details>
          <Field label="Site key">
            {(id) => (
              <Input
                id={id}
                value={siteKey}
                autoComplete="off"
                onChange={(e) => {
                  setSiteKey(e.target.value);
                  setToken(null);
                }}
              />
            )}
          </Field>
          <Field label="Secret key">
            {(id) => (
              <Input
                id={id}
                type="password"
                autoComplete="off"
                value={secretKey}
                onChange={(e) => setSecretKey(e.target.value)}
              />
            )}
          </Field>
          {KEY_RE.test(site) && (
            <>
              <p className="text-xs text-muted">{t('Teste: conclua a verificação abaixo para ativar.')}</p>
              <TurnstileWidget key={`${site}-${attempt}`} siteKey={site} onToken={setToken} />
            </>
          )}
          <FormError message={error} />
          <Button
            variant="primary"
            disabled={busy || !token || !KEY_RE.test(secretKey.trim())}
            onClick={() =>
              void run(() =>
                api<TurnstileStatus>('/api/security/turnstile', {
                  method: 'PUT',
                  body: { siteKey: site, secretKey: secretKey.trim(), token },
                }),
              )
            }
          >
            {busy ? t('Conferindo…') : t('Ativar')}
          </Button>
        </section>
      )}
    </Sheet>
  );
}
