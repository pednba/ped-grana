/**
 * Atualização do app do computador sem reinstalar (Fase 3). `scripts/build-desktop.sh` publica os arquivos do
 * app (o que fica em `resources/app` do zip) em `<dataDir>/desktop/app/` com um `manifest.json`:
 * versão, versão do Electron e o SHA-256 de cada arquivo.
 *
 * - `GET /api/device/desktop/update`: o manifesto (404 se não houver).
 * - `GET /api/device/desktop/files/<caminho>`: um arquivo, só se estiver no manifesto.
 *
 * Só aparelhos `desktop` pareados. O computador confere o SHA-256 de cada arquivo antes de usar a versão nova.
 */
import type { Db } from '@ped/db';
import type { FastifyInstance } from 'fastify';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { authDevice } from './devices';

export interface DesktopManifest {
  version: string;
  electron: string;
  files: { path: string; sha256: string; size: number }[];
}

/** Caminho relativo seguro: segmentos simples separados por "/", sem "..", sem começar por "/". */
export function safeManifestPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.length > 300) return false;
  return p.split('/').every((s) => /^[A-Za-z0-9@._+-]+$/.test(s) && s !== '.' && s !== '..');
}

export function parseManifest(raw: unknown): DesktopManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) return null;
  if (typeof m.electron !== 'string' || !Array.isArray(m.files)) return null;
  const files: DesktopManifest['files'] = [];
  for (const f of m.files as Record<string, unknown>[]) {
    if (!f || !safeManifestPath(f.path)) return null;
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return null;
    if (typeof f.size !== 'number' || !Number.isInteger(f.size) || f.size < 0) return null;
    files.push({ path: f.path, sha256: f.sha256, size: f.size });
  }
  return { version: m.version, electron: m.electron, files };
}

export function registerDesktopUpdate(app: FastifyInstance, getDb: () => Db | null, dir: string): void {
  // Relido a cada pedido (é pequeno): um build novo vale sem reiniciar o servidor.
  const manifest = (): DesktopManifest | null => {
    try {
      return parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
    } catch {
      return null;
    }
  };

  app.get('/api/device/desktop/update', async (req, reply) => {
    if (!authDevice(getDb, req, reply, 'desktop')) return reply;
    const m = manifest();
    if (!m) return reply.code(404).send({ error: 'nenhuma versão publicada' });
    return m;
  });

  app.get('/api/device/desktop/files/*', async (req, reply) => {
    if (!authDevice(getDb, req, reply, 'desktop')) return reply;
    const path = (req.params as Record<string, string>)['*'];
    const entry = manifest()?.files.find((f) => f.path === path);
    if (!entry) return reply.code(404).send({ error: 'arquivo fora da versão publicada' });
    const full = join(dir, ...entry.path.split('/'));
    try {
      if (statSync(full).size !== entry.size) return reply.code(409).send({ error: 'versão em troca' });
    } catch {
      return reply.code(404).send({ error: 'arquivo ausente' });
    }
    return reply.type('application/octet-stream').send(createReadStream(full));
  });
}
