import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { t } from '@/lib/i18n';

const TRIGGER = 70;
const MAX = 110;

/** Sobe até achar quem rola (o <main> do App); topo = nada rolado nele. */
function atTop(el: HTMLElement | null): boolean {
  for (let n = el; n; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight && getComputedStyle(n).overflowY.match(/auto|scroll/))
      return n.scrollTop <= 0;
  }
  return window.scrollY <= 0;
}

/** Script principal desta página (o nome muda a cada versão publicada). */
const currentBundle = () =>
  document
    .querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')
    ?.src.split('/')
    .pop();

/**
 * Confere no servidor, sem passar pelo cache do service worker (a consulta com "?v=" não casa com o
 * pré-cache), se a versão publicada é outra. Se for, joga fora o service worker e o cache e recarrega:
 * não depende de o service worker novo assumir sozinho, o que no WebView do Android às vezes não acontecia.
 */
export async function reloadIfNewVersion(): Promise<boolean> {
  const mine = currentBundle();
  if (!mine) return false;
  const html = await fetch(`/index.html?v=${Date.now()}`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '');
  const live = /\/assets\/(index-[\w-]+\.js)/.exec(html)?.[1];
  if (!live || live === mine) return false;
  // Não entra em ciclo se, mesmo recarregada, a página continuar na versão antiga.
  const KEY = 'ped-grana-reloaded-for';
  if (sessionStorage.getItem(KEY) === live) return false;
  sessionStorage.setItem(KEY, live);
  const regs = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistrations() : [];
  await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
  if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  location.reload();
  return true;
}

/**
 * Arrastar para baixo no topo recarrega tudo: os dados de todas as telas (descarta o cache das consultas)
 * e pede ao service worker que confira se há versão nova do app (se houver, a página recarrega sozinha).
 */
export function PullToRefresh({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true);
    try {
      if (await reloadIfNewVersion()) return;
      await qc.resetQueries();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      ref={box}
      onTouchStart={(e) => {
        start.current = !busy && atTop(box.current) ? e.touches[0]!.clientY : null;
      }}
      onTouchMove={(e) => {
        if (start.current === null) return;
        const dy = e.touches[0]!.clientY - start.current;
        setPull(dy > 0 ? Math.min(MAX, dy * 0.5) : 0);
      }}
      onTouchEnd={() => {
        if (start.current !== null && pull >= TRIGGER) void refresh();
        start.current = null;
        setPull(0);
      }}
    >
      <div
        aria-live="polite"
        className={cn(
          'flex items-center justify-center gap-2 overflow-hidden text-xs text-muted transition-[height]',
          !pull && !busy && 'h-0',
        )}
        style={pull || busy ? { height: busy ? 36 : pull * 0.5 + 8 } : undefined}
      >
        <RefreshCw
          className={cn('h-4 w-4', busy && 'animate-spin')}
          style={busy ? undefined : { transform: `rotate(${pull * 3}deg)` }}
        />
        {busy ? t('Atualizando…') : pull >= TRIGGER ? t('Solte para atualizar') : t('Puxe para atualizar')}
      </div>
      {children}
    </div>
  );
}
