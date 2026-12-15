/**
 * Fase 2, marco 2.1: o APK do app Android é servido pelo próprio servidor (só pela Tailscale, com sessão).
 * `scripts/build-android.sh` grava `<dataDir>/android/ped-grana.apk` e `ped-grana.json` (versão, tamanho,
 * SHA-256). Nada de loja: instalação manual ("fontes desconhecidas"), com a assinatura conferida pelo Android
 * nas atualizações.
 */
import type { AndroidApk, AndroidApkInfo } from '@ped/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function registerAndroidApk(app: FastifyInstance, auth: preHandlerHookHandler, dataDir: string) {
  const dir = join(dataDir, 'android');
  const apk = join(dir, 'ped-grana.apk');
  const info = (): AndroidApk | null => {
    try {
      return existsSync(apk)
        ? (JSON.parse(readFileSync(join(dir, 'ped-grana.json'), 'utf8')) as AndroidApk)
        : null;
    } catch {
      return null;
    }
  };

  app.get('/api/android', { preHandler: auth }, async (): Promise<AndroidApkInfo> => {
    const i = info();
    return i ? { available: true, ...i } : { available: false };
  });

  app.get('/api/android/apk', { preHandler: auth }, async (_req, reply) => {
    const i = info();
    if (!i) return reply.code(404).send({ error: 'APK ainda não publicado' });
    return reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-disposition', `attachment; filename="ped-grana-${i.versionName}.apk"`)
      .header('content-length', String(statSync(apk).size))
      .header('cache-control', 'no-store')
      .send(createReadStream(apk));
  });
}
