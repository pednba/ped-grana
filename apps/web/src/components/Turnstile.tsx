import { TURNSTILE_SCRIPT } from '@ped/shared';
import { useEffect, useRef, useState } from 'react';
import { getLang, t } from '@/lib/i18n';

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;
/** Carrega o script da Cloudflare uma vez, só quando algum widget aparece. */
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = TURNSTILE_SCRIPT;
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    s.onerror = () => {
      loading = null;
      s.remove();
      reject(new Error('turnstile'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * Widget do Cloudflare Turnstile. Entrega o token por `onToken` (null quando expira ou falha). Cada token
 * vale uma vez: para gerar outro, remonte o componente (mude a `key`).
 */
export function TurnstileWidget({
  siteKey,
  onToken,
}: {
  siteKey: string;
  onToken: (t: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const cb = useRef(onToken);
  cb.current = onToken;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let id: string | null = null;
    let alive = true;
    loadTurnstile()
      .then((t) => {
        if (!alive || !box.current) return;
        id = t.render(box.current, {
          sitekey: siteKey,
          language: getLang() === 'en' ? 'en' : 'pt-br',
          theme: 'auto',
          callback: (token: string) => cb.current(token),
          'expired-callback': () => cb.current(null),
          'error-callback': () => cb.current(null),
        });
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (id) window.turnstile?.remove(id);
      cb.current(null);
    };
  }, [siteKey]);

  return (
    <div className="flex min-h-[65px] flex-col items-center justify-center">
      <div ref={box} />
      {failed && (
        <p role="alert" className="text-sm text-desp">
          {t(
            'Não foi possível carregar a verificação da Cloudflare. Confira a conexão e recarregue a página.',
          )}
        </p>
      )}
    </div>
  );
}
