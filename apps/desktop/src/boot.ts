/**
 * Ponto de entrada estável do pacote (`resources/app/boot.js`): escolhe entre o app que veio no zip e a versão
 * baixada pelo atualizador (`<userData>/updates/<versão>/`) e carrega o `main.js` dela. Se a versão baixada
 * não abrir, volta ao app do zip; três aberturas seguidas sem chegar a "funcionando" e ela é abandonada.
 * Este arquivo só muda com reinstalação: mantenha-o pequeno.
 */
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chooseAppDir } from './updater.js';

const bundledDir = fileURLToPath(new URL('.', import.meta.url));
const bundledVersion = (() => {
  try {
    return String(
      (JSON.parse(readFileSync(join(bundledDir, 'package.json'), 'utf8')) as { version?: unknown }).version,
    );
  } catch {
    return '0.0.0';
  }
})();

const updatesDir = join(app.getPath('userData'), 'updates');
let dir: string;
try {
  dir = chooseAppDir(bundledDir, bundledVersion, updatesDir);
} catch {
  dir = bundledDir;
}
try {
  await import(pathToFileURL(join(dir, 'main.js')).href);
} catch (error) {
  if (dir === bundledDir) throw error;
  await import(pathToFileURL(join(bundledDir, 'main.js')).href);
}
