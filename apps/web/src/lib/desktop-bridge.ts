/**
 * Ponte exposta pelo app do computador (apps/desktop, Electron, Fase 3) na janela que mostra esta UI.
 * Ausente no navegador comum. O token do aparelho vai uma vez para `pair` e fica guardado lá com o
 * `safeStorage` do Electron; a UI nunca o lê de volta.
 */
export interface PedDesktopBridge {
  isPaired(): Promise<boolean>;
  /** Guarda o token com safeStorage (DPAPI no Windows). */
  pair(token: string): Promise<void>;
  unpair(): Promise<void>;
  /** "Buscar faturas agora": roda o robô fora do agendador. */
  runNow(): Promise<void>;
  getSchedule(): Promise<{ enabled: boolean; hour: number }>;
  setSchedule(s: { enabled: boolean; hour: number }): Promise<void>;
  status(): Promise<{ running: boolean; lastStatus: string | null; edgeFound: boolean }>;
}

export const desktopBridge = (): PedDesktopBridge | undefined =>
  (window as unknown as { PedDesktop?: PedDesktopBridge }).PedDesktop;
