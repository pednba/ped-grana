/**
 * Conector do Claude. São duas partes com exposições diferentes: um servidor próprio, o único publicado na
 * internet, que só tem o login e o `/mcp`; e as rotas do app (rede privada) para aprovar e revogar acessos.
 */
import { BlockList, isIP } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Db } from '@ped/db';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type preHandlerHookHandler,
} from 'fastify';
import { z } from 'zod';
import { HttpError, notFound } from './errors';
import { McpAuth, OAuthError, registerClient } from './mcp-auth';
import { ICON_PNG_BASE64 } from './mcp-icon';
import { buildMcpTools } from './mcp-tools';

/** Endereços de saída publicados pela Anthropic (platform.claude.com/docs/en/api/ip-addresses). */
export const ANTHROPIC_CIDRS = ['160.79.104.0/21', '153.61.208.0/20'];

export interface McpOptions {
  /** Endereço público do conector, sem barra no fim (ex.: https://maquina.tailnet.ts.net:10000). */
  publicUrl: string;
  /** Endereço privado do app, onde a aprovação é feita. */
  appUrl: string;
  /** Quem pode chamar o login de máquina e o `/mcp`; null = qualquer um (só para teste local). */
  allowedCidrs?: string[] | null;
}

function ipFilter(cidrs: string[] | null): (ip: string) => boolean {
  if (!cidrs) return () => true;
  const list = new BlockList();
  for (const c of cidrs) {
    const [net, bits] = c.split('/') as [string, string];
    list.addSubnet(net, Number(bits), 'ipv4');
  }
  return (ip) => {
    const v4 = ip.replace(/^::ffff:/, '');
    return isIP(v4) === 4 && list.check(v4, 'ipv4');
  };
}

export async function buildMcpPublic(
  auth: McpAuth,
  getDb: () => Db | null,
  opts: McpOptions,
  logger: boolean,
): Promise<FastifyInstance> {
  const resource = `${opts.publicUrl}/mcp`;
  const allowed = ipFilter(opts.allowedCidrs === undefined ? ANTHROPIC_CIDRS : opts.allowedCidrs);
  const app = Fastify({
    logger: logger
      ? {
          redact: ['req.headers.authorization'],
          serializers: {
            // Sem a query: o pedido de autorização traz `state` e o desafio PKCE.
            req: (req: { method: string; url: string; ip?: string }) => ({
              method: req.method,
              url: req.url.split('?')[0],
              remoteAddress: req.ip,
            }),
          },
        }
      : false,
    bodyLimit: 64 * 1024,
    trustProxy: '127.0.0.1',
  });

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof OAuthError) {
      return reply.code(error.status).send({ error: error.code, error_description: error.message });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: 'invalid_request' });
    req.log.error(error);
    return reply.code(500).send({ error: 'server_error' });
  });

  const onlyAnthropic = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!allowed(req.ip)) return reply.code(403).send({ error: 'access_denied' });
  };

  const protectedResource = {
    resource,
    authorization_servers: [opts.publicUrl],
    bearer_methods_supported: ['header'],
    scopes_supported: ['read', 'write'],
    resource_name: 'PED Grana',
  };
  // O Claude procura o ícone do conector no endereço dele.
  const icon = Buffer.from(ICON_PNG_BASE64, 'base64');
  for (const path of ['/favicon.ico', '/favicon.png']) {
    app.get(path, async (_req, reply) =>
      reply.type('image/png').header('cache-control', 'public, max-age=86400').send(icon),
    );
  }
  app.get('/.well-known/oauth-protected-resource', async () => protectedResource);
  app.get('/.well-known/oauth-protected-resource/mcp', async () => protectedResource);
  app.get('/.well-known/oauth-authorization-server', async () => ({
    issuer: opts.publicUrl,
    authorization_endpoint: `${opts.publicUrl}/authorize`,
    token_endpoint: `${opts.publicUrl}/token`,
    registration_endpoint: `${opts.publicUrl}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'write'],
  }));

  app.post('/register', { preHandler: onlyAnthropic }, async (req, reply) =>
    reply.code(201).send(registerClient(req.body)),
  );

  // Aberto ao navegador do usuário: só cria o pedido e manda para o app, que fica na rede privada.
  let windowStart = 0;
  let count = 0;
  app.get<{ Querystring: Record<string, unknown> }>('/authorize', async (req, reply) => {
    if (Date.now() - windowStart > 60_000) [windowStart, count] = [Date.now(), 0];
    if (++count > 30) return reply.code(429).send({ error: 'temporarily_unavailable' });
    const id = auth.start(req.query);
    return reply.redirect(`${opts.appUrl}/?conectar=${id}`);
  });

  app.post('/token', { preHandler: onlyAnthropic }, async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    return auth.token((req.body ?? {}) as Record<string, string>);
  });

  const handler = createMcpHandler(
    (ctx) => {
      const db = getDb();
      const grant = ctx.authInfo?.extra?.grant as { id: string; scope: 'read' | 'write' } | undefined;
      if (!db || !grant) throw new Error('sem acesso');
      return buildMcpTools({ db, grant, onError: (e) => app.log.error(e) });
    },
    { onerror: (e) => app.log.warn({ err: e.message }, 'mcp') },
  );
  const node = toNodeHandler(handler);

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    preHandler: onlyAnthropic,
    handler: async (req, reply) => {
      const token = /^Bearer (pedm_a_[A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
      // Cofre trancado responde 503 (e não 401), para o Claude não jogar fora o acesso.
      const grant = token ? auth.verify(token) : null;
      if (!grant) {
        return reply
          .code(401)
          .header(
            'www-authenticate',
            `Bearer resource_metadata="${opts.publicUrl}/.well-known/oauth-protected-resource/mcp"` +
              (token ? ', error="invalid_token"' : ''),
          )
          .send({ error: 'invalid_token' });
      }
      reply.hijack();
      const raw = Object.assign(req.raw, {
        auth: { token: token!, clientId: grant.id, scopes: [grant.scope], extra: { grant } },
      });
      await node(raw, reply.raw, req.body);
    },
  });

  app.addHook('onClose', async () => handler.close());
  return app;
}

const decision = z.object({ scope: z.enum(['read', 'write']) });

/** Rotas do app (sessão obrigatória): ver o pedido, aprovar, recusar, listar e revogar acessos. */
export function registerMcpAdmin(
  app: FastifyInstance,
  auth: McpAuth | null,
  opts: McpOptions | undefined,
  requireAuth: preHandlerHookHandler,
): void {
  const o = { preHandler: requireAuth };
  type P = { Params: { id: string } };
  const need = () => {
    if (!auth) throw new HttpError(404, 'o conector do Claude não está ligado neste servidor');
    return auth;
  };
  const finish = (id: string, scope: 'read' | 'write' | null) => {
    const redirect = need().decide(id, scope);
    if (!redirect) throw notFound('pedido (ele vence em 10 minutos; conecte de novo pelo Claude)');
    return { redirect };
  };
  app.get('/api/mcp', o, async () => ({
    enabled: !!auth,
    url: opts ? `${opts.publicUrl}/mcp` : null,
    grants: auth ? auth.list() : [],
  }));
  app.get<P>('/api/mcp/requests/:id', o, async (req) => {
    const r = need().request(req.params.id);
    if (!r) throw notFound('pedido (ele vence em 10 minutos; conecte de novo pelo Claude)');
    return r;
  });
  app.post<P>('/api/mcp/requests/:id/approve', o, async (req) =>
    finish(req.params.id, decision.parse(req.body).scope),
  );
  app.post<P>('/api/mcp/requests/:id/deny', o, async (req) => finish(req.params.id, null));
  app.delete<P>('/api/mcp/grants/:id', o, async (req) => {
    need().revoke(req.params.id);
    return { ok: true };
  });
}
