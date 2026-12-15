import { useEffect, useRef } from 'react';

/**
 * "Voltar" do Android: o app nativo chama `window.pedBack()` antes de fechar. A camada aberta mais
 * recente (folha, aba fora do Início) se fecha e devolve `true`; sem nenhuma, devolve `false` e o app
 * sai. Pilha em memória (não o histórico do navegador, que o Android perde ao recarregar a página).
 */
const layers: { order: number; close: () => void }[] = [];
let opened = 0;

export function handleBack(): boolean {
  // A camada aberta por último (em tela, a mais funda na árvore) fecha primeiro.
  const top = layers.reduce<(typeof layers)[number] | undefined>(
    (best, layer) => (!best || layer.order > best.order ? layer : best),
    undefined,
  );
  if (!top) return false;
  top.close();
  return true;
}

declare global {
  interface Window {
    pedBack?: () => boolean;
  }
}
if (typeof window !== 'undefined') window.pedBack = handleBack;

/** Enquanto `active`, o "voltar" chama `onBack` (a camada aberta por último fecha primeiro). */
export function useBackLayer(active: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  latest.current = onBack;
  // Numerada na renderização (mãe antes da filha), não no efeito (que roda da filha para a mãe).
  const order = useRef<number | null>(null);
  if (active && order.current === null) order.current = ++opened;
  if (!active) order.current = null;
  useEffect(() => {
    if (!active) return;
    const layer = { order: order.current ?? ++opened, close: () => latest.current() };
    layers.push(layer);
    return () => {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
    };
  }, [active]);
}
