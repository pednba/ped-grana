/** Canais IPC da ponte `window.PedDesktop` (repetidos em `preload.cts`). */
export const IPC = {
  isPaired: 'ped:isPaired',
  pair: 'ped:pair',
  unpair: 'ped:unpair',
  runNow: 'ped:runNow',
  getSchedule: 'ped:getSchedule',
  setSchedule: 'ped:setSchedule',
  status: 'ped:status',
  getOpenAtLogin: 'ped:getOpenAtLogin',
  setOpenAtLogin: 'ped:setOpenAtLogin',
} as const;

/** A chamada veio de uma página do servidor? (`frameUrl` é a URL do quadro que chamou.) */
export function isTrustedSender(frameUrl: string | undefined, serverOrigin: string): boolean {
  if (!frameUrl) return false;
  try {
    return new URL(frameUrl).origin === serverOrigin;
  } catch {
    return false;
  }
}
