/**
 * Cópia dos backups no Google Drive (complemento do 1.7). OAuth 2.0 com PKCE, cliente do próprio usuário
 * (criado no Google Cloud) e uma única permissão, `drive.file`: o app só enxerga o que ele mesmo criou. Os
 * arquivos enviados são os `.pedbak`, que já saem cifrados; nada em claro vai para o Google.
 *
 * Segredos (client secret e refresh token) ficam na tabela `secrets`, dentro do banco cifrado e fora da
 * auditoria. Conectar, desconectar, a pasta e o resultado do último envio ficam em `settings` (auditada) e no
 * events.log. Nenhum token é registrado em log.
 */
import { schema, withActor, type Db } from '@ped/db';
import {
  DRIVE_DEFAULT_FOLDER,
  DRIVE_SCOPE,
  driveConfigBody,
  driveFolderBody,
  type DriveStatus,
} from '@ped/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKUP_KINDS, KEEP, kindOf, listBackups, logDataEvent } from './backup';
import { HttpError } from './errors';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const STATE_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 120_000;
const K_SECRET = 'drive.client_secret';
const K_REFRESH = 'drive.refresh_token';

interface DriveSettings {
  clientId: string | null;
  folderPath: string;
  folderId: string | null;
  connectedAt: string | null;
  lastUploadAt: string | null;
  lastUploadName: string | null;
  lastError: string | null;
}
const EMPTY: DriveSettings = {
  clientId: null,
  folderPath: DRIVE_DEFAULT_FOLDER,
  folderId: null,
  connectedAt: null,
  lastUploadAt: null,
  lastUploadName: null,
  lastError: null,
};

/** Erro do Google sem detalhes da resposta (que pode ecoar parâmetros); só o status e o código. */
class GoogleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`o Google recusou (${status}${code ? ` ${code}` : ''})`);
  }
}

const b64url = (b: Buffer) => b.toString('base64url');

export interface DriveSync {
  /** Envia o backup recém-criado, em segundo plano, se o Drive estiver conectado. */
  afterBackup(name: string): void;
  /** Esquece o token em memória (o banco foi trocado ou apagado). */
  reset(): void;
}

export function registerDrive(
  app: FastifyInstance,
  getDb: () => Db | null,
  requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  backupDir: string,
  dataDir: string,
): DriveSync {
  const pending = new Map<string, { verifier: string; redirectUri: string; exp: number }>();
  let access: { token: string; exp: number } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const db = () => {
    const d = getDb();
    if (!d) throw new HttpError(423, 'app bloqueado');
    return d;
  };
  const read = (): DriveSettings => {
    const row = db().select().from(schema.settings).where(eq(schema.settings.key, 'drive')).get();
    return { ...EMPTY, ...(row ? (JSON.parse(row.valueJson) as Partial<DriveSettings>) : {}) };
  };
  const write = (actor: string, patch: Partial<DriveSettings>) => {
    const next = { ...read(), ...patch };
    const valueJson = JSON.stringify(next);
    withActor(db(), actor, (tx) =>
      tx
        .insert(schema.settings)
        .values({ key: 'drive', valueJson })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { valueJson, updatedAt: new Date().toISOString() },
        })
        .run(),
    );
    return next;
  };
  const secret = (key: string) =>
    db().select().from(schema.secrets).where(eq(schema.secrets.key, key)).get()?.value ?? null;
  const setSecret = (key: string, value: string | null) => {
    if (value === null) db().delete(schema.secrets).where(eq(schema.secrets.key, key)).run();
    else
      db()
        .insert(schema.secrets)
        .values({ key, value })
        .onConflictDoUpdate({
          target: schema.secrets.key,
          set: { value, updatedAt: new Date().toISOString() },
        })
        .run();
  };

  const redirectUriOf = (req: FastifyRequest) => `${req.protocol}://${req.host}/api/drive/callback`;
  const status = (req: FastifyRequest): DriveStatus => {
    const s = read();
    return {
      configured: !!s.clientId && !!secret(K_SECRET),
      clientId: s.clientId,
      connected: !!secret(K_REFRESH),
      connectedAt: s.connectedAt,
      folderPath: s.folderPath,
      redirectUri: redirectUriOf(req),
      lastUploadAt: s.lastUploadAt,
      lastUploadName: s.lastUploadName,
      lastError: s.lastError,
    };
  };

  async function google(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string | { status?: string } };
      const code = typeof body.error === 'string' ? body.error : (body.error?.status ?? '');
      throw new GoogleError(res.status, code.replace(/[^\w.-]/g, '').slice(0, 40));
    }
    return res;
  }

  async function tokenRequest(params: Record<string, string>) {
    const s = read();
    const res = await google(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: s.clientId ?? '',
        client_secret: secret(K_SECRET) ?? '',
        ...params,
      }),
    });
    return (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string };
  }

  async function accessToken(): Promise<string> {
    if (access && access.exp > Date.now() + 60_000) return access.token;
    const refresh = secret(K_REFRESH);
    if (!refresh) throw new HttpError(409, 'conecte o Google Drive primeiro');
    try {
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
      access = { token: t.access_token, exp: Date.now() + t.expires_in * 1000 };
      return access.token;
    } catch (e) {
      // Acesso revogado ou expirado: desconecta para a tela pedir uma nova autorização.
      if (e instanceof GoogleError && e.code === 'invalid_grant') {
        setSecret(K_REFRESH, null);
        write('system', { connectedAt: null });
        throw new Error('a autorização do Drive expirou ou foi revogada; conecte de novo', { cause: e });
      }
      throw e;
    }
  }

  const authed = async (init: RequestInit = {}): Promise<RequestInit> => ({
    ...init,
    headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await accessToken()}` },
  });
  const q = (s: string) => s.replaceAll('\\', '\\\\').replaceAll("'", "\\'");

  async function listChildren(parent: string, extra = '') {
    const url = `${API}?${new URLSearchParams({
      q: `'${q(parent)}' in parents and trashed = false${extra}`,
      fields: 'files(id,name)',
      pageSize: '1000',
      spaces: 'drive',
    })}`;
    return ((await (await google(url, await authed())).json()) as { files: { id: string; name: string }[] })
      .files;
  }

  /** Acha ou cria cada pasta do caminho (só as criadas pelo app são visíveis com drive.file). */
  async function ensureFolder(): Promise<string> {
    const s = read();
    if (s.folderId) {
      try {
        const r = await google(`${API}/${encodeURIComponent(s.folderId)}?fields=id,trashed`, await authed());
        if (!((await r.json()) as { trashed?: boolean }).trashed) return s.folderId;
      } catch (e) {
        if (!(e instanceof GoogleError && e.status === 404)) throw e;
      }
    }
    let parent = 'root';
    for (const name of s.folderPath.split('/').map((p) => p.trim())) {
      const found = await listChildren(parent, ` and mimeType = '${FOLDER_MIME}' and name = '${q(name)}'`);
      if (found[0]) parent = found[0].id;
      else {
        const res = await google(
          API,
          await authed({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
          }),
        );
        parent = ((await res.json()) as { id: string }).id;
      }
    }
    write('system', { folderId: parent });
    return parent;
  }

  async function upload(name: string): Promise<void> {
    const bytes = readFileSync(join(backupDir, name));
    const folderId = await ensureFolder();
    const start = await google(
      `${UPLOAD}?uploadType=resumable`,
      await authed({
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-type': 'application/octet-stream',
          'x-upload-content-length': String(bytes.length),
        },
        body: JSON.stringify({ name, parents: [folderId] }),
      }),
    );
    const location = start.headers.get('location');
    if (!location?.startsWith('https://')) throw new Error('o Google não devolveu o endereço de envio');
    await google(location, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes,
    });
    // Mesma retenção da pasta local; os antigos vão para a lixeira do Drive (recuperáveis por 30 dias).
    const files = (await listChildren(folderId))
      .filter((f) => kindOf(f.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (const kind of BACKUP_KINDS) {
      for (const old of files.filter((f) => kindOf(f.name) === kind).slice(KEEP[kind])) {
        await google(
          `${API}/${encodeURIComponent(old.id)}`,
          await authed({
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
          }),
        );
      }
    }
  }

  /** Envia um backup (um de cada vez) e registra o resultado. */
  const send = (name: string): Promise<void> => {
    const run = queue.then(async () => {
      try {
        await upload(name);
        write('system', { lastUploadAt: new Date().toISOString(), lastUploadName: name, lastError: null });
        logDataEvent(dataDir, 'drive_upload', { name });
      } catch (e) {
        const msg =
          e instanceof HttpError || e instanceof GoogleError || e instanceof Error ? e.message : '?';
        if (getDb()) write('system', { lastError: msg });
        app.log.warn({ event: 'drive_upload', err: msg }, 'falha ao enviar backup ao Drive');
        throw e;
      }
    });
    queue = run.catch(() => {});
    return run;
  };

  const auth = { preHandler: requireAuth };
  app.get('/api/drive', auth, async (req) => status(req));

  app.put('/api/drive/config', auth, async (req) => {
    const v = driveConfigBody.parse(req.body);
    const s = read();
    if (!v.clientSecret && !secret(K_SECRET)) throw new HttpError(400, 'informe o Client secret');
    const clientChanged = s.clientId !== v.clientId || !!v.clientSecret;
    if (v.clientSecret) setSecret(K_SECRET, v.clientSecret);
    if (clientChanged && secret(K_REFRESH)) setSecret(K_REFRESH, null);
    write('user', {
      clientId: v.clientId,
      folderPath: v.folderPath,
      ...(v.folderPath !== s.folderPath ? { folderId: null } : {}),
      ...(clientChanged ? { connectedAt: null } : {}),
    });
    access = null;
    return status(req);
  });

  app.put('/api/drive/folder', auth, async (req) => {
    const { folderPath } = driveFolderBody.parse(req.body);
    if (folderPath !== read().folderPath) write('user', { folderPath, folderId: null });
    return status(req);
  });

  app.get('/api/drive/connect', auth, async (req) => {
    const s = read();
    if (!s.clientId || !secret(K_SECRET)) throw new HttpError(409, 'informe o Client ID e o secret primeiro');
    const now = Date.now();
    for (const [k, p] of pending) if (p.exp < now) pending.delete(k);
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const redirectUri = redirectUriOf(req);
    pending.set(state, { verifier, redirectUri, exp: now + STATE_TTL_MS });
    const url = `${AUTH_URL}?${new URLSearchParams({
      client_id: s.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    })}`;
    return { url };
  });

  // Volta do Google. Sem sessão (o cookie SameSite=Strict não vem num redirecionamento de outro site): o
  // `state` aleatório, de uso único e válido por 10 minutos, prova que a conexão partiu de uma sessão aberta.
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/api/drive/callback',
    async (req, reply) => {
      const { code, state } = req.query;
      const p = state ? pending.get(state) : undefined;
      if (state) pending.delete(state);
      const back = (result: string) => reply.redirect(`/?drive=${result}`);
      if (!p || p.exp < Date.now()) return back('expired');
      if (!code || req.query.error) return back('denied');
      if (!getDb()) return back('locked');
      try {
        const t = await tokenRequest({
          grant_type: 'authorization_code',
          code,
          redirect_uri: p.redirectUri,
          code_verifier: p.verifier,
        });
        if (!t.refresh_token) return back('error');
        setSecret(K_REFRESH, t.refresh_token);
        access = { token: t.access_token, exp: Date.now() + t.expires_in * 1000 };
        write('user', { connectedAt: new Date().toISOString(), lastError: null });
        logDataEvent(dataDir, 'drive_connect');
        // Envia já o backup mais recente, para confirmar que está tudo certo.
        const latest = listBackups(backupDir)[0];
        if (latest) void send(latest.name).catch(() => {});
        return back('connected');
      } catch (e) {
        app.log.warn({ event: 'drive_connect', err: (e as Error).message }, 'falha ao conectar o Drive');
        return back('error');
      }
    },
  );

  app.post('/api/drive/upload', auth, async (req) => {
    const latest = listBackups(backupDir)[0];
    if (!latest) throw new HttpError(409, 'ainda não há backup; faça um primeiro');
    try {
      await send(latest.name);
    } catch {
      /* o erro fica em lastError */
    }
    return status(req);
  });

  app.post('/api/drive/disconnect', auth, async (req) => {
    const refresh = secret(K_REFRESH);
    setSecret(K_REFRESH, null);
    access = null;
    write('user', { connectedAt: null, folderId: null });
    logDataEvent(dataDir, 'drive_disconnect');
    if (refresh)
      await fetch(REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refresh }),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => {});
    return status(req);
  });

  return {
    afterBackup(name) {
      if (!getDb() || !secret(K_REFRESH)) return;
      void send(name).catch(() => {});
    },
    reset() {
      access = null;
      pending.clear();
    },
  };
}
