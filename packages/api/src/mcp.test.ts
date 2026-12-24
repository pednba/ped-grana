import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { CSRF_HEADER, type TxDetail } from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forModel } from './mcp-tools';
import { buildServer } from './server';

const PUBLIC = 'https://conector.exemplo:10000';
const APP = 'https://app.exemplo:8443';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
/** Um endereço dentro da faixa de saída da Anthropic. */
const CLAUDE_IP = { 'x-forwarded-for': '160.79.104.10' };
const csrf = { [CSRF_HEADER]: '1' };

const dirs: string[] = [];
const apps: FastifyInstance[] = [];
async function build(allowedCidrs?: null) {
  const dataDir = mkdtempSync(join(tmpdir(), 'ped-mcp-'));
  dirs.push(dataDir);
  const app = await buildServer({
    dataDir,
    secureCookies: false,
    autoBackup: false,
    mcp: { publicUrl: PUBLIC, appUrl: APP, allowedCidrs },
  });
  apps.push(app);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: csrf,
    payload: { password: 'senha-de-teste-123' },
  });
  return { app, pub: app.mcpPublic!, cookie: { ped_session: setup.cookies[0]!.value } };
}
afterAll(async () => {
  for (const a of apps) await a.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Ctx = Awaited<ReturnType<typeof build>>;

async function register(c: Ctx, redirect = REDIRECT) {
  return c.pub.inject({
    method: 'POST',
    url: '/register',
    headers: CLAUDE_IP,
    payload: { client_name: 'Claude', redirect_uris: [redirect] },
  });
}

const form = (c: Ctx, body: Record<string, string>) =>
  c.pub.inject({
    method: 'POST',
    url: '/token',
    headers: { ...CLAUDE_IP, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(body).toString(),
  });

/** O caminho inteiro: registra, abre o /authorize, aprova no app e troca o código. */
async function connect(c: Ctx, scope: 'read' | 'write') {
  const clientId = (await register(c)).json().client_id as string;
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'estado-1',
    resource: `${PUBLIC}/mcp`,
  });
  const start = await c.pub.inject({ method: 'GET', url: `/authorize?${query}` });
  expect(start.statusCode).toBe(302);
  const to = new URL(start.headers.location as string);
  expect(to.origin).toBe(APP);
  const id = to.searchParams.get('conectar')!;
  const approve = await c.app.inject({
    method: 'POST',
    url: `/api/mcp/requests/${id}/approve`,
    headers: csrf,
    cookies: c.cookie,
    payload: { scope },
  });
  const back = new URL(approve.json().redirect as string);
  expect(back.searchParams.get('state')).toBe('estado-1');
  const grant = {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code')!,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  };
  const res = await form(c, grant);
  return { grant, tokens: res.json() as { access_token: string; refresh_token: string; scope: string } };
}

describe('conector do Claude: quem entra', () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await build();
  });

  it('o servidor público só tem o login e o /mcp; sem token, 401 com o caminho da descoberta', async () => {
    for (const url of ['/', '/api/auth/state', '/api/transactions', '/api/mcp']) {
      expect((await c.pub.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
    const res = await c.pub.inject({ method: 'POST', url: '/mcp', headers: CLAUDE_IP, payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain(`${PUBLIC}/.well-known/oauth-protected-resource/mcp`);
  });

  it('serve o ícone do conector', async () => {
    const res = await c.pub.inject({ method: 'GET', url: '/favicon.ico' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.rawPayload.subarray(1, 4).toString()).toBe('PNG');
  });

  it('fora da faixa da Anthropic não registra, não troca token nem chama', async () => {
    for (const url of ['/register', '/token', '/mcp']) {
      const res = await c.pub.inject({
        method: 'POST',
        url,
        headers: { 'x-forwarded-for': '203.0.113.9' },
        payload: {},
      });
      expect(res.statusCode).toBe(403);
    }
  });

  it('só aceita o retorno do claude.ai e exige PKCE', async () => {
    expect((await register(c, 'https://atacante.exemplo/volta')).statusCode).toBe(400);
    const clientId = (await register(c)).json().client_id as string;
    const res = await c.pub.inject({
      method: 'GET',
      url: `/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code`,
    });
    expect(res.statusCode).toBe(400);
  });

  it('sem sessão no app ninguém aprova', async () => {
    const res = await c.app.inject({
      method: 'POST',
      url: '/api/mcp/requests/qualquer/approve',
      headers: csrf,
      payload: { scope: 'write' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('código vale uma vez; refresh troca os dois tokens; repetir o antigo depois revoga', async () => {
    const { grant, tokens } = await connect(c, 'read');
    expect((await form(c, grant)).json().error).toBe('invalid_grant');
    const again = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
    const next = (await form(c, again)).json();
    expect(next.access_token).not.toBe(tokens.access_token);
    expect((await form(c, again)).json().error).toBe('invalid_grant');
    const list = await c.app.inject({ method: 'GET', url: '/api/mcp', cookies: c.cookie });
    expect(list.json()).toMatchObject({ enabled: true, url: `${PUBLIC}/mcp` });
    expect(JSON.stringify(list.json())).not.toContain('pedm_');
  });
});

describe('conector do Claude: o que ele faz', () => {
  let c: Ctx;
  let url: URL;
  let txId: string;
  const clients: Client[] = [];
  beforeAll(async () => {
    c = await build(null);
    await c.pub.listen({ host: '127.0.0.1', port: 0 });
    url = new URL(`http://127.0.0.1:${(c.pub.server.address() as { port: number }).port}/mcp`);
    const created = await c.app.inject({
      method: 'POST',
      url: '/api/transactions',
      headers: csrf,
      cookies: c.cookie,
      payload: { date: '2026-03-10', description: 'Feira Inventada', amountCents: 4321 },
    });
    txId = created.json().id as string;
  });
  afterAll(async () => {
    for (const client of clients) await client.close();
  });

  const open = async (scope: 'read' | 'write') => {
    const { tokens } = await connect(c, scope);
    const client = new Client({ name: 'teste', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    clients.push(client);
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]!.text;
    return { error: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
  };
  const detail = async () =>
    (
      await c.app.inject({ method: 'GET', url: `/api/transactions/${txId}`, cookies: c.cookie })
    ).json() as TxDetail;

  it('só leitura não enxerga as funções de alterar', async () => {
    const client = await open('read');
    const names = (await client.listTools()).tools.map((x) => x.name);
    expect(names).toContain('buscar_lancamentos');
    expect(names).not.toContain('alterar_lancamentos');
    expect(names).not.toContain('desfazer');
    await expect(client.callTool({ name: 'alterar_lancamentos', arguments: {} })).rejects.toThrow(
      'not found',
    );
  });

  it('atende o protocolo de 2025, que o Claude usa nos conectores', async () => {
    const { tokens } = await connect(c, 'read');
    const rpc = (method: string, params: unknown) =>
      fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'teste', version: '1' },
    });
    expect(init.status).toBe(200);
    expect(await init.text()).toContain('"protocolVersion":"2025-11-25"');
    expect(await (await rpc('tools/list', {})).text()).toContain('buscar_lancamentos');
  });

  it('todas as consultas respondem', async () => {
    const client = await open('read');
    const queries: [string, Record<string, unknown>][] = [
      ['cadastros', {}],
      ['resumo_do_periodo', { de: '2026-03' }],
      ['relatorio_por_categoria', { de: '2026-01', ate: '2026-03' }],
      ['buscar_lancamentos', { texto: 'Feira' }],
      ['ver_lancamento', { id: txId }],
      ['pendencias_de_revisao', {}],
      ['faturas', {}],
      ['parcelas', {}],
      ['assinaturas', {}],
      ['metas', {}],
      ['terceiros', {}],
      ['investimentos', {}],
    ];
    for (const [name, args] of queries) {
      const r = await call(client, name, args);
      expect(r.error, `${name}: ${r.text}`).toBe(false);
    }
    const found = await call(client, 'buscar_lancamentos', { texto: 'Feira' });
    expect(found.data.items[0]).toMatchObject({ description: 'Feira Inventada', amountReais: 43.21 });
  });

  it('investimentos: posição, rendimento e histórico de rentabilidade, em reais e com filtro de meses', async () => {
    // Números inventados.
    const text = [
      'Mês\tAjustada\tEfetiva\tCDI',
      'novembro 2026\t0.90\t0.90\t1.00',
      'outubro 2026\t0.70\t0.70\t1.00',
      'Mês\tRendeu\tSaldo Bruto\tSaldo Líquido',
      'novembro 2026\tR$ 900,00\tR$ 100.900,00\tR$ 90.000,00',
      'outubro 2026\tR$ 700,00\tR$ 100.000,00\tR$ 89.000,00',
    ].join('\n');
    const imp = await c.app.inject({
      method: 'POST',
      url: '/api/investments/returns/import',
      headers: csrf,
      cookies: c.cookie,
      payload: { text },
    });
    expect(imp.statusCode).toBe(200);
    const client = await open('read');
    const all = await call(client, 'investimentos', {});
    expect(all.error, all.text).toBe(false);
    expect(Object.keys(all.data)).toEqual(expect.arrayContaining(['posicao', 'rendimento', 'historico']));
    expect(all.data.historico).toHaveLength(2);
    const only = await call(client, 'investimentos', { visao: 'historico', desde: '2026-11' });
    expect(Object.keys(only.data)).toEqual(['historico']);
    expect(only.data.historico).toHaveLength(1);
    expect(only.data.historico[0]).toMatchObject({
      month: '2026-11',
      effectivePct: 0.9,
      cdiPct: 1,
      yieldReais: 900,
      grossReais: 100900,
      netReais: 90000,
    });
    const pos = await call(client, 'investimentos', { visao: 'posicao' });
    expect(Object.keys(pos.data)).toEqual(['posicao']);
  });

  it('categoriza, registra o Claude na auditoria e desfaz', async () => {
    const client = await open('write');
    const cats = (await call(client, 'cadastros')).data.categorias as { id: string }[];
    const changed = await call(client, 'alterar_lancamentos', {
      ids: [txId],
      categoriaId: cats[0]!.id,
      marcarRevisado: true,
    });
    expect(changed.data).toMatchObject({ alterados: 1 });
    let tx = await detail();
    expect(tx.categoryId).toBe(cats[0]!.id);
    expect(tx.history.some((h) => h.actor.startsWith('mcp:'))).toBe(true);
    const undone = await call(client, 'desfazer', { desfazerId: changed.data.desfazerId });
    expect(undone.data).toEqual({ desfeitos: 1 });
    tx = await detail();
    expect(tx.categoryId).toBeNull();
    // O que foi o usuário que mudou, o Claude não desfaz.
    const mine = await call(client, 'desfazer', { desfazerId: '1-999999' });
    expect(mine.error).toBe(true);
  });

  it('revogado no app, para na hora', async () => {
    const client = await open('read');
    const list = await c.app.inject({ method: 'GET', url: '/api/mcp', cookies: c.cookie });
    for (const g of list.json().grants as { id: string }[]) {
      await c.app.inject({
        method: 'DELETE',
        url: `/api/mcp/grants/${g.id}`,
        headers: csrf,
        cookies: c.cookie,
      });
    }
    await expect(client.listTools()).rejects.toThrow();
  });

  it('não entrega número de cartão, conta nem localização', () => {
    expect(forModel({ last4: '1234', places: [], amountCents: 100, months: [1], totalCents: 5 })).toEqual({
      amountReais: 1,
      months: [1],
      totalReais: 0.05,
    });
  });
});
