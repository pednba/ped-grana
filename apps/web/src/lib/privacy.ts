/**
 * Privacidade da tela, só neste aparelho: o botão do olho no topo alterna real → oculto → demonstração → real.
 * - oculto: todo valor em reais aparece como "R$ •••••";
 * - demonstração: os valores são multiplicados por um fator sorteado ao entrar no modo (o mesmo em toda a
 *   tela, então somas, proporções e percentuais continuam coerentes, mas nenhum valor é o real).
 * Só muda a exibição (`brl`); os campos de edição (`moneyText`), a API e os dados não mudam.
 */
import { useSyncExternalStore } from 'react';

export type PrivacyMode = 'real' | 'hidden' | 'demo';
const KEY = 'ped.privacy';

type Stored = { mode: PrivacyMode; factor: number };
let state: Stored = load();
const subs = new Set<() => void>();

function load(): Stored {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null;
    if (s && (s.mode === 'hidden' || s.mode === 'demo') && s.factor > 0) return s;
  } catch {
    /* sem armazenamento: começa no real */
  }
  return { mode: 'real', factor: 1 };
}

export const privacyMode = (): PrivacyMode => state.mode;

/** Centavos como devem aparecer na tela (no modo demonstração, já com o fator). */
export const shownCents = (v: number): number => (state.mode === 'demo' ? Math.round(v * state.factor) : v);

export function setPrivacyMode(mode: PrivacyMode): void {
  // Fator entre 0,35 e 0,85, com 3 casas: parece real, mas não é.
  const factor = mode === 'demo' ? Math.round((0.35 + Math.random() * 0.5) * 1000) / 1000 : 1;
  state = { mode, factor };
  try {
    if (mode === 'real') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* fica só na memória */
  }
  subs.forEach((f) => f());
}

export const nextPrivacyMode = (m: PrivacyMode): PrivacyMode =>
  m === 'real' ? 'hidden' : m === 'hidden' ? 'demo' : 'real';

export function usePrivacyMode(): PrivacyMode {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state.mode,
  );
}
