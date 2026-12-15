/**
 * Preload da janela (sandbox: true). Expõe `window.PedDesktop` só quando a página é do servidor do
 * PED Grana; em qualquer outra origem não expõe nada. O processo principal confere a origem de novo
 * em cada chamada. Preload com sandbox não importa arquivos locais: os nomes dos canais repetem os de
 * `ipc.ts`.
 */
// Preload com sandbox é CommonJS: `import x = require()` é a forma aceita com verbatimModuleSyntax.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import electron = require('electron');

const ORIGIN_ARG = '--ped-origin=';
const serverOrigin = process.argv.find((arg) => arg.startsWith(ORIGIN_ARG))?.slice(ORIGIN_ARG.length);

if (serverOrigin && window.location.origin === serverOrigin) {
  const invoke = (channel: string, ...args: unknown[]) => electron.ipcRenderer.invoke(channel, ...args);
  electron.contextBridge.exposeInMainWorld('PedDesktop', {
    isPaired: () => invoke('ped:isPaired'),
    pair: (token: string) => invoke('ped:pair', token),
    unpair: () => invoke('ped:unpair'),
    runNow: () => invoke('ped:runNow'),
    getSchedule: () => invoke('ped:getSchedule'),
    setSchedule: (schedule: { enabled: boolean; hour: number }) => invoke('ped:setSchedule', schedule),
    status: () => invoke('ped:status'),
    getOpenAtLogin: () => invoke('ped:getOpenAtLogin'),
    setOpenAtLogin: (on: boolean) => invoke('ped:setOpenAtLogin', on),
  });
}
