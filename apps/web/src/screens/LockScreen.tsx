import { PASSWORD_MIN } from '@ped/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Logo, Wordmark } from '@/components/Logo';
import { TurnstileWidget } from '@/components/Turnstile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, HttpError } from '@/lib/api';
import { t } from '@/lib/i18n';
import { RestoreForm } from './Backup';
import { androidBridge, type BiometricResult } from './Devices';

/** Criação da senha (primeiro acesso) ou desbloqueio. */
export function LockScreen({
  initialized,
  onUnlocked,
  turnstileSiteKey,
}: {
  initialized: boolean;
  onUnlocked: () => void;
  /** Proteção do login ativa: o desbloqueio exige a verificação da Cloudflare. */
  turnstileSiteKey?: string;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  // Cada token da Cloudflare vale uma vez: depois de uma tentativa, o widget é recriado.
  const [attempt, setAttempt] = useState(0);
  const challenge = initialized && !!turnstileSiteKey;
  const bridge = androidBridge();
  const bio = initialized && !!bridge?.biometricEnabled?.();

  // O app Android avisa quando a digital abriu a sessão (aqui ou no bloqueio ao voltar ao app).
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<BiometricResult>).detail;
      if (d?.action !== 'unlock') return;
      setBusy(false);
      if (d.ok) onUnlocked();
      else if (d.reason === 'revoked' || d.reason === 'invalidated')
        setError(t('A entrada por biometria foi desativada. Entre com a senha.'));
      else if (d.reason === 'network') setError(t('Não foi possível conectar ao servidor.'));
    };
    window.addEventListener('ped-biometric', on);
    return () => window.removeEventListener('ped-biometric', on);
  }, [onUnlocked]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!initialized && password !== confirm) return setError(t('As senhas não conferem.'));
    setBusy(true);
    try {
      await api(initialized ? '/api/auth/unlock' : '/api/auth/setup', {
        method: 'POST',
        body: { password, ...(challenge && token ? { turnstileToken: token } : {}) },
      });
      setPassword('');
      setConfirm('');
      onUnlocked();
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) {
        setError(t('Muitas tentativas. Tente de novo em {s} s.', { s: err.body.retryAfterSeconds ?? 60 }));
      } else if (err instanceof HttpError && err.status === 401) {
        setError(t('Senha incorreta.'));
      } else {
        setError(err instanceof Error ? err.message : t('Não foi possível conectar ao servidor.'));
      }
    } finally {
      setBusy(false);
      if (challenge) {
        setToken(null);
        setAttempt((n) => n + 1);
      }
    }
  }

  return (
    <main className="mx-auto flex min-h-full max-w-sm flex-col justify-center gap-6 px-5 py-10">
      <div className="flex flex-col items-center gap-3">
        <Logo size={64} />
        <Wordmark />
      </div>
      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <h1 className="font-display text-lg font-bold">
          {initialized ? t('Desbloquear') : t('Crie a senha do app')}
        </h1>
        {!initialized && (
          <p className="text-sm text-muted">
            {t(
              'Ela protege a chave que cifra o banco de dados. Não há como recuperá-la: guarde num gerenciador de senhas.',
            )}
          </p>
        )}
        <label className="flex flex-col gap-1 text-sm">
          {t('Senha')}
          <Input
            type="password"
            autoComplete={initialized ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={PASSWORD_MIN}
            required
            autoFocus
          />
        </label>
        {!initialized && (
          <label className="flex flex-col gap-1 text-sm">
            {t('Repita a senha')}
            <Input
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
            <span className="text-xs text-muted">{t('Mínimo de {n} caracteres.', { n: PASSWORD_MIN })}</span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-desp">
            {error}
          </p>
        )}
        {challenge && <TurnstileWidget key={attempt} siteKey={turnstileSiteKey} onToken={setToken} />}
        <Button
          variant="primary"
          type="submit"
          disabled={busy || password.length < PASSWORD_MIN || (challenge && !token)}
        >
          {busy ? t('Aguarde…') : initialized ? t('Entrar') : t('Criar senha e entrar')}
        </Button>
        {bio && (
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              setError(null);
              setBusy(true);
              bridge!.biometricUnlock!();
            }}
          >
            {t('Entrar com a digital')}
          </Button>
        )}
      </form>
      {!initialized && (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          {restoring ? (
            <>
              <h2 className="font-display font-bold">{t('Restaurar de um backup')}</h2>
              <RestoreForm onRestored={onUnlocked} />
            </>
          ) : (
            <Button variant="ghost" onClick={() => setRestoring(true)}>
              {t('Já tenho um backup: restaurar')}
            </Button>
          )}
        </div>
      )}
    </main>
  );
}
