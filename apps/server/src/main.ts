import { buildServer } from '@ped/api';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Banco, WAL e chaveiro legíveis só pelo dono do processo.
process.umask(0o077);

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const bundledMigrations = join(here, 'drizzle');

// Conector do Claude: só existe com os dois endereços configurados. O público escuta no loopback, atrás do
// Tailscale Funnel.
const mcp =
  env.PED_MCP_PUBLIC_URL && env.PED_MCP_APP_URL
    ? {
        publicUrl: env.PED_MCP_PUBLIC_URL.replace(/\/$/, ''),
        appUrl: env.PED_MCP_APP_URL.replace(/\/$/, ''),
        allowedCidrs: env.PED_MCP_ANY_IP === '1' ? null : undefined,
      }
    : undefined;

const app = await buildServer({
  mcp,
  lead3tUrl: env.PED_LEAD3T_URL || undefined,
  dataDir: resolve(env.PED_DATA_DIR ?? 'data'),
  // Pasta dos backups automáticos (ex.: uma pasta sincronizada com o Drive; os arquivos já saem cifrados).
  backupDir: env.PED_BACKUP_DIR ? resolve(env.PED_BACKUP_DIR) : undefined,
  webDir: env.PED_WEB_DIR ? resolve(env.PED_WEB_DIR) : undefined,
  migrationsFolder: existsSync(bundledMigrations) ? bundledMigrations : undefined,
  idleMinutes: Number(env.PED_IDLE_MINUTES ?? 15),
  secureCookies: env.PED_INSECURE_COOKIES !== '1',
  logger: true,
  // Certificado do domínio (ex.: grana.exemplo.com, apontando para o IP da Tailscale).
  https:
    env.PED_TLS_CERT && env.PED_TLS_KEY
      ? { cert: readFileSync(env.PED_TLS_CERT), key: readFileSync(env.PED_TLS_KEY) }
      : undefined,
});

// Padrão: só o loopback, com o `tailscale serve` na frente. Com TLS próprio, escuta no IP da Tailscale
// (PED_HOST), nunca numa interface pública.
await app.listen({ host: env.PED_HOST ?? '127.0.0.1', port: Number(env.PED_PORT ?? 8080) });

await app.mcpPublic?.listen({ host: '127.0.0.1', port: Number(env.PED_MCP_PORT ?? 8787) });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
