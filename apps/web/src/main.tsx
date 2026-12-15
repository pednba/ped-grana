import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { reloadIfNewVersion } from './components/PullToRefresh';
import { getLang } from './lib/i18n';
import { localizeShared } from './lib/localize-shared';
import { applyTheme } from './lib/theme';
import './styles.css';

applyTheme();
localizeShared();
document.documentElement.lang = getLang() === 'en' ? 'en' : 'pt-BR';

/**
 * Versão nova publicada: o service worker novo assume (skipWaiting/clientsClaim) e a página recarrega
 * sozinha. Sem isso uma aba aberta (comum no laptop) continuava na versão antiga guardada pelo PWA.
 * Confere a cada hora e ao voltar para a aba.
 */
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  // Ao abrir: se o que veio do cache já é velho, troca na hora.
  void reloadIfNewVersion();
  void navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
    setInterval(() => void reg.update(), 60 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void reg.update();
        void reloadIfNewVersion();
      }
    });
  });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

/** Qualquer gravação pode mudar os números do Início: o resumo é recarregado depois de cada uma. */
const queryClient: QueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  }),
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 30_000 } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
