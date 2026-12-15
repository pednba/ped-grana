/**
 * Login do conector do Claude (OAuth 2.1 com PKCE). A aprovação acontece dentro do app, na rede privada: o
 * endereço público só cria o pedido e, depois do seu "Aprovar", troca o código pelos tokens. Do token só fica o
 * hash, e a identificação do cliente não é guardada: ela vai dentro do próprio `client_id`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import { desc, eq, isNull, or } from 'drizzle-orm';

const { mcpGrants } = schema;

/** Único retorno aceito: o do claude.ai (vale para web, celular, Desktop e Claude Code). */
export const MCP_REDIRECTS = ['https://claude.ai/api/mcp/auth_callback'];
export const ACCESS_SECONDS = 3600;
const REQUEST_MS = 10 * 60_000;
const CODE_MS = 60_000;
/** Sem uso por este tempo, o acesso vence. */
const IDLE_MS = 90 * 86_400_000;
/** Repetição do mesmo refresh (resposta perdida) sem tratar como roubo. */
const RETRY_MS = 60_000;
const MAX_PENDING = 20;

export type McpScope = 'read' | 'write';

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const s256 = (s: string) => createHash('sha256').update(s).digest('base64url');
const random = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;

interface Client {
  id: string;
  name: string;
  redirects: string[];
}

export function registerClient(body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as { client_name?: unknown; redirect_uris?: unknown };
  const redirects = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!redirects.length || redirects.some((r) => !MCP_REDIRECTS.includes(r))) {
    throw new OAuthError('invalid_redirect_uri', 'este servidor só aceita o conector do claude.ai');
  }
  const name = (typeof b.client_name === 'string' ? b.client_name : 'Claude').slice(0, 60);
  const clientId = `c.${Buffer.from(JSON.stringify({ n: name, r: redirects })).toString('base64url')}`;
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirects,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

function readClient(id: string): Client {
  try {
    if (!id.startsWith('c.') || id.length > 1000) throw new Error();
    const v = JSON.parse(Buffer.from(id.slice(2), 'base64url').toString()) as { n: string; r: string[] };
    if (!Array.isArray(v.r) || v.r.some((r) => !MCP_REDIRECTS.includes(r))) throw new Error();
    return { id, name: String(v.n).slice(0, 60), redirects: v.r };
  } catch {
    throw new OAuthError('invalid_client', 'cliente desconhecido');
  }
}

interface Pending {
  client: Client;
  redirectUri: string;
  challenge: string;
  state: string | null;
  expires: number;
}
interface Code extends Pending {
  scope: McpScope;
}

export class McpAuth {
  private pending = new Map<string, Pending>();
  private codes = new Map<string, Code>();

  constructor(
    private readonly getDb: () => Db | null,
    /** URL do recurso protegido (`…/mcp`). */
    private readonly resource: string,
    private readonly now: () => number = Date.now,
  ) {}

  private db(): Db {
    const db = this.getDb();
    if (!db) throw new OAuthError('temporarily_unavailable', 'cofre trancado: entre no app', 503);
    return db;
  }

  private sweep(): void {
    for (const map of [this.pending, this.codes]) {
      for (const [k, v] of map) if (v.expires <= this.now()) map.delete(k);
    }
  }

  /** `GET /authorize`: confere o pedido e devolve o identificador que o app vai mostrar. */
  start(q: Record<string, unknown>): string {
    const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');
    const client = readClient(str('client_id'));
    const redirectUri = str('redirect_uri');
    if (!client.redirects.includes(redirectUri)) {
      throw new OAuthError('invalid_request', 'endereço de retorno não registrado');
    }
    if (str('response_type') !== 'code') throw new OAuthError('unsupported_response_type', 'use code');
    const challenge = str('code_challenge');
    if (str('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      throw new OAuthError('invalid_request', 'PKCE S256 é obrigatório');
    }
    if (str('resource') && str('resource') !== this.resource) {
      throw new OAuthError('invalid_target', 'recurso desconhecido');
    }
    this.sweep();
    // Cheio: sai o mais antigo, para um pedido alheio nunca travar o seu.
    if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    const id = randomBytes(16).toString('base64url');
    this.pending.set(id, {
      client,
      redirectUri,
      challenge,
      state: str('state').slice(0, 512) || null,
      expires: this.now() + REQUEST_MS,
    });
    return id;
  }

  request(id: string): { name: string; expiresAt: string } | null {
    this.sweep();
    const p = this.pending.get(id);
    return p ? { name: p.client.name, expiresAt: new Date(p.expires).toISOString() } : null;
  }

  /** Decisão tomada no app. `scope` null = recusado. Devolve para onde o navegador deve voltar. */
  decide(id: string, scope: McpScope | null): string | null {
    this.sweep();
    const p = this.pending.get(id);
    if (!p) return null;
    this.pending.delete(id);
    const url = new URL(p.redirectUri);
    if (scope) {
      const code = random('pedm_c_');
      this.codes.set(sha256(code), { ...p, scope, expires: this.now() + CODE_MS });
      url.searchParams.set('code', code);
    } else {
      url.searchParams.set('error', 'access_denied');
    }
    if (p.state) url.searchParams.set('state', p.state);
    return url.toString();
  }

  /** `POST /token`. */
  token(body: Record<string, string>): Record<string, unknown> {
    if (body.grant_type === 'authorization_code') return this.exchange(body);
    if (body.grant_type === 'refresh_token') return this.refresh(body);
    throw new OAuthError('unsupported_grant_type', 'tipo de concessão não suportado');
  }

  private tokens() {
    const access = random('pedm_a_');
    const refresh = random('pedm_r_');
    const at = new Date(this.now());
    return {
      access,
      refresh,
      values: {
        accessHash: sha256(access),
        accessExpiresAt: new Date(this.now() + ACCESS_SECONDS * 1000).toISOString(),
        refreshHash: sha256(refresh),
        rotatedAt: at.toISOString(),
      },
    };
  }

  private reply(access: string, refresh: string, scope: McpScope) {
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope,
    };
  }

  private exchange(body: Record<string, string>) {
    const db = this.db();
    this.sweep();
    const key = sha256(body.code ?? '');
    const code = this.codes.get(key);
    // Código de uso único: sai do mapa mesmo quando a conferência falha.
    this.codes.delete(key);
    if (
      !code ||
      code.client.id !== body.client_id ||
      code.redirectUri !== body.redirect_uri ||
      s256(body.code_verifier ?? '') !== code.challenge
    ) {
      throw new OAuthError('invalid_grant', 'código inválido ou vencido');
    }
    const t = this.tokens();
    withActor(db, 'user', (tx) =>
      tx
        .insert(mcpGrants)
        .values({ id: ulid(), name: code.client.name, scope: code.scope, ...t.values })
        .run(),
    );
    return this.reply(t.access, t.refresh, code.scope);
  }

  private refresh(body: Record<string, string>) {
    const db = this.db();
    const hash = sha256(body.refresh_token ?? '');
    const g = db
      .select()
      .from(mcpGrants)
      .where(or(eq(mcpGrants.refreshHash, hash), eq(mcpGrants.prevRefreshHash, hash)))
      .get();
    const bad = () => new OAuthError('invalid_grant', 'acesso encerrado: conecte de novo');
    if (!g || g.revokedAt) throw bad();
    const age = this.now() - Date.parse(g.rotatedAt);
    if (g.refreshHash !== hash) {
      if (age > RETRY_MS) this.revoke(g.id, 'system');
      throw bad();
    }
    if (age > IDLE_MS) throw bad();
    const t = this.tokens();
    withActor(db, 'system', (tx) =>
      tx
        .update(mcpGrants)
        .set({ ...t.values, prevRefreshHash: hash, updatedAt: t.values.rotatedAt })
        .where(eq(mcpGrants.id, g.id))
        .run(),
    );
    return this.reply(t.access, t.refresh, g.scope);
  }

  /** Token de acesso de uma chamada ao `/mcp`; null = sem acesso. */
  verify(token: string): { id: string; scope: McpScope } | null {
    const db = this.db();
    const g = db
      .select()
      .from(mcpGrants)
      .where(eq(mcpGrants.accessHash, sha256(token)))
      .get();
    if (!g || g.revokedAt || Date.parse(g.accessExpiresAt) <= this.now()) return null;
    if (!g.lastUsedAt || this.now() - Date.parse(g.lastUsedAt) > 3600_000) {
      withActor(db, 'system', (tx) =>
        tx
          .update(mcpGrants)
          .set({ lastUsedAt: new Date(this.now()).toISOString() })
          .where(eq(mcpGrants.id, g.id))
          .run(),
      );
    }
    return { id: g.id, scope: g.scope };
  }

  list() {
    return this.db()
      .select({
        id: mcpGrants.id,
        name: mcpGrants.name,
        scope: mcpGrants.scope,
        createdAt: mcpGrants.createdAt,
        lastUsedAt: mcpGrants.lastUsedAt,
      })
      .from(mcpGrants)
      .where(isNull(mcpGrants.revokedAt))
      .orderBy(desc(mcpGrants.createdAt))
      .all();
  }

  revoke(id: string, actor = 'user'): void {
    const at = new Date(this.now()).toISOString();
    withActor(this.db(), actor, (tx) =>
      tx.update(mcpGrants).set({ revokedAt: at, updatedAt: at }).where(eq(mcpGrants.id, id)).run(),
    );
  }
}
