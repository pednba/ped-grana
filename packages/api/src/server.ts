import { materializeCaptures } from './captured';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { openDb, schema, seedCategories, type Db } from '@ped/db';
import { eq } from 'drizzle-orm';
import {
  authState,
  BACKUP_MAX_BYTES,
  BACKUP_PASSWORD_HEADER,
  CSRF_HEADER,
  deviceUnlockBody,
  type DeviceUnlockKey,
  passwordBody,
  TURNSTILE_ORIGIN,
  turnstileConfigBody,
  wipeBody,
  type TurnstileStatus,
  type BackupList,
} from '@ped/shared';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUTO_EVERY_MS,
  backupPath,
  createBackup,
  verifyBackup,
  exportCsvZip,
  exportJson,
  listBackups,
  logDataEvent,
  prepareRestore,
} from './backup';
import {
  dismissClassifiedAi,
  dismissTransferAi,
  registerAi,
  type AiAskFactory,
  type AiClientFactory,
} from './ai';
import { McpAuth } from './mcp-auth';
import { buildMcpPublic, registerMcpAdmin, type McpOptions } from './mcp';
import { registerAndroidApk } from './android';
import { DeviceKeys } from './device-keys';
import { registerDevices, reparseCaptures } from './devices';
import { registerAutomation } from './automation';
import { registerDesktopUpdate } from './desktop-update';
import { registerDrive } from './drive';
import { registerLead3t } from './lead3t';
import { registerBulkUndo } from './bulk-undo';
import { registerTimeline, type PlacesFetch } from './timeline';
import { Turnstile, TurnstileVerifyError } from './turnstile';
import { HttpError, installErrorHandler } from './errors';
import { createKeyring, keyringExists, unlockKeyring, WrongPasswordError } from './keyring';
import { registerImports } from './imports/routes';
import { registerRegistry } from './registry';
import { applyHistory, registerCategorize } from './categorize';
import { reclassifyBankMemos, reclassifyFeeCardPayments } from './reclassify';
import { applyPlasticPeople } from './plastic-people';
import { closeClassifiedPix, pairOwnTransfers } from './transfer-pairing';
import { detectCardPayments } from './card-payments';
import { registerReviews } from './reviews';
import { registerRules } from './rules';
import { registerThirdParties } from './third-parties';
import { registerTransfers } from './transfers';
import { registerDashboard } from './dashboard';
import { registerRecurrences, syncRecurrences } from './recurrences';
import { registerGoals } from './goals';
import { registerInvestmentReturns } from './investment-returns';
import { registerInvestmentYield } from './investment-yield';
import { registerReports } from './reports';
import { registerNotifications } from './notifications';
import { attachmentsDirOf, registerAttachments } from './attachments';
import { registerRuleSuggestions } from './learning';
import { registerTransactions } from './transactions';
import { Sessions, Throttle } from './sessions';

export interface ServerOptions {
  /** Pasta com ped.db e keyring.json (fora do repositório). */
  dataDir: string;
  /** Build da UI (apps/web/dist). Opcional em testes. */
  webDir?: string;
  migrationsFolder?: string;
  idleMinutes?: number;
  /** false só em desenvolvimento local via http. */
  secureCookies?: boolean;
  logger?: boolean;
  /** TLS próprio (certificado do domínio), quando não há `tailscale serve` na frente. */
  https?: { key: Buffer; cert: Buffer };
  /** Pasta dos backups automáticos (padrão: <dataDir>/backups). Pode ser uma pasta sincronizada. */
  backupDir?: string;
  /** Backup automático diário enquanto o banco está aberto (padrão: ligado). */
  autoBackup?: boolean;
  /** Cliente da API da Anthropic (categorização por IA); trocado por um falso nos testes. */
  aiClient?: AiClientFactory;
  /** Busca de lugares no Google (testes trocam por uma falsa). */
  placesFetch?: PlacesFetch;
  /** Chamada direta à API (perguntas sobre hábitos); trocada por uma falsa nos testes. */
  aiAsk?: AiAskFactory;
  /** Conector do Claude (MCP); sem isto, nada dele existe. O servidor público fica em `app.mcpPublic`. */
  mcp?: McpOptions;
  /** Endereço do Lead3T para o conector (padrão: o de produção). */
  lead3tUrl?: string;
}

const COOKIE = 'ped_session';

declare module 'fastify' {
  interface FastifyInstance {
    mcpPublic?: FastifyInstance;
  }
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const idleMinutes = opts.idleMinutes ?? 15;
  const sessions = new Sessions(idleMinutes * 60_000);
  const throttle = new Throttle();
  mkdirSync(opts.dataDir, { recursive: true, mode: 0o700 });
  const keyringPath = join(opts.dataDir, 'keyring.json');
  const dbPath = join(opts.dataDir, 'ped.db');
  const backupDir = opts.backupDir ?? join(opts.dataDir, 'backups');
  const inboxDir = join(opts.dataDir, 'inbox');
  let db: Db | null = null;
  const turnstile = new Turnstile(join(opts.dataDir, 'turnstile.json'));
  const deviceKeys = new DeviceKeys(join(opts.dataDir, 'device-keys.json'));

  const app = Fastify({
    ...(opts.https ? { https: opts.https } : {}),
    // Nunca registra corpo, cookies ou headers de autenticação (seção 5, Logs).
    logger: opts.logger
      ? {
          redact: [
            'req.headers.cookie',
            'req.headers.authorization',
            'req.headers["x-file-name"]',
            `req.headers["${BACKUP_PASSWORD_HEADER}"]`,
            'res.headers["set-cookie"]',
          ],
          serializers: {
            // A volta do Google traz o código de autorização na URL: registra só o caminho.
            req: (req: {
              method: string;
              url: string;
              host?: string;
              ip?: string;
              socket?: { remotePort?: number };
            }) => ({
              method: req.method,
              url: req.url.startsWith('/api/drive/callback') ? '/api/drive/callback' : req.url,
              host: req.host,
              remoteAddress: req.ip,
              remotePort: req.socket?.remotePort,
            }),
          },
        }
      : false,
    bodyLimit: 1024 * 1024,
    trustProxy: '127.0.0.1',
  });

  installErrorHandler(app);
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", TURNSTILE_ORIGIN],
        frameSrc: [TURNSTILE_ORIGIN],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
  });

  const setSession = (reply: FastifyReply) =>
    reply.setCookie(COOKIE, sessions.create(), {
      httpOnly: true,
      secure: opts.secureCookies ?? true,
      sameSite: 'strict',
      path: '/',
    });

  // Toda requisição que altera estado precisa do header próprio (formulários de outros sites não conseguem enviar).
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers[CSRF_HEADER] !== '1') {
      return reply.code(403).send({ error: 'requisição recusada' });
    }
  });

  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!db || !sessions.touch(req.cookies[COOKIE])) {
      return reply.code(401).send({ error: 'sessão expirada' });
    }
  };

  const guarded = async (req: FastifyRequest, reply: FastifyReply, run: () => Promise<void>) => {
    const ip = req.ip;
    const wait = throttle.retryAfterSeconds(ip);
    if (wait > 0) return reply.code(429).send({ error: 'muitas tentativas', retryAfterSeconds: wait });
    const parsed = passwordBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'dados inválidos' });
    }
    try {
      await run.call(null);
      throttle.success(ip);
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        throttle.fail(ip);
        return reply.code(401).send({ error: 'senha incorreta' });
      }
      throw e;
    }
  };

  app.get('/api/health', async () => ({ status: 'ok' }));

  app.get('/api/auth/state', async (req) =>
    authState.parse({
      initialized: keyringExists(keyringPath),
      authenticated: !!db && sessions.touch(req.cookies[COOKIE]),
      idleMinutes,
      turnstileSiteKey: turnstile.keys()?.siteKey,
    }),
  );

  app.post('/api/auth/setup', async (req, reply) => {
    if (keyringExists(keyringPath)) return reply.code(409).send({ error: 'a senha já foi criada' });
    if (existsSync(dbPath))
      return reply.code(409).send({ error: 'existe um banco sem chaveiro; restaure o backup' });
    return guarded(req, reply, async () => {
      const { password } = passwordBody.parse(req.body);
      const key = await createKeyring(keyringPath, password);
      db = openDb({ path: dbPath, key, migrationsFolder: opts.migrationsFolder });
      seedCategories(db);
      setImmediate(autoBackup);
      setSession(reply);
      reply.send({ ok: true });
    });
  });

  app.post('/api/auth/unlock', async (req, reply) => {
    if (!keyringExists(keyringPath)) return reply.code(409).send({ error: 'crie a senha primeiro' });
    if (turnstile.keys()) {
      const token = (req.body as { turnstileToken?: unknown } | null)?.turnstileToken;
      try {
        if (!(await turnstile.verify(typeof token === 'string' ? token : undefined, req.ip, req.hostname)))
          return reply.code(403).send({ error: 'confirme a verificação de segurança e tente de novo' });
      } catch (e) {
        if (!(e instanceof TurnstileVerifyError)) throw e;
        return reply.code(503).send({ error: 'não foi possível falar com a Cloudflare; tente de novo' });
      }
    }
    return guarded(req, reply, async () => {
      const { password } = passwordBody.parse(req.body);
      const key = await unlockKeyring(keyringPath, password);
      // Abre o banco na primeira vez; depois disso a senha só autentica a sessão.
      db ??= openDb({ path: dbPath, key, migrationsFolder: opts.migrationsFolder });
      key.fill(0);
      setImmediate(autoBackup);
      setImmediate(backfillHistory);
      setImmediate(() => void ai.tick());
      setSession(reply);
      reply.send({ ok: true });
    });
  });

  // Entrada pelo app Android com biometria: o segredo do aparelho abre o envelope da chave do banco (ver
  // device-keys.ts). Sem Turnstile: o segredo tem 256 bits e só existe num aparelho pareado.
  app.post('/api/auth/device-unlock', async (req, reply) => {
    const ip = req.ip;
    const wait = throttle.retryAfterSeconds(ip);
    if (wait > 0) return reply.code(429).send({ error: 'muitas tentativas', retryAfterSeconds: wait });
    const v = deviceUnlockBody.safeParse(req.body);
    const key = v.success ? deviceKeys.unwrap(v.data.deviceId, v.data.secret) : null;
    if (!v.success || !key) {
      throttle.fail(ip);
      return reply.code(401).send({ error: 'biometria não reconhecida; entre com a senha' });
    }
    try {
      db ??= openDb({ path: dbPath, key, migrationsFolder: opts.migrationsFolder });
    } finally {
      key.fill(0);
    }
    const dev = db
      .select({ revokedAt: schema.devices.revokedAt })
      .from(schema.devices)
      .where(eq(schema.devices.id, v.data.deviceId))
      .get();
    if (!dev || dev.revokedAt) {
      deviceKeys.remove(v.data.deviceId);
      return reply.code(401).send({ error: 'aparelho revogado; entre com a senha' });
    }
    throttle.success(ip);
    req.log.info({ event: 'device_unlock', deviceId: v.data.deviceId }, 'entrada por biometria');
    setImmediate(autoBackup);
    setImmediate(backfillHistory);
    setImmediate(() => void ai.tick());
    setSession(reply);
    return reply.send({ ok: true });
  });

  /** Ativa a biometria neste aparelho: confirma a senha (que abre a chave do banco) e devolve o segredo. */
  app.post<{ Params: { id: string } }>(
    '/api/devices/:id/unlock-key',
    { preHandler: requireAuth },
    async (req, reply) => {
      const dev = db!
        .select({ revokedAt: schema.devices.revokedAt })
        .from(schema.devices)
        .where(eq(schema.devices.id, req.params.id))
        .get();
      if (!dev || dev.revokedAt) throw new HttpError(404, 'aparelho não encontrado ou revogado');
      return guarded(req, reply, async () => {
        const { password } = passwordBody.parse(req.body);
        const key = await unlockKeyring(keyringPath, password);
        const secret = deviceKeys.add(req.params.id, key);
        key.fill(0);
        logDataEvent(opts.dataDir, 'device_unlock_on', { deviceId: req.params.id });
        reply.send({ secret } satisfies DeviceUnlockKey);
      });
    },
  );
  app.delete<{ Params: { id: string } }>(
    '/api/devices/:id/unlock-key',
    { preHandler: requireAuth },
    async (req) => {
      if (deviceKeys.remove(req.params.id))
        logDataEvent(opts.dataDir, 'device_unlock_off', { deviceId: req.params.id });
      return { ok: true };
    },
  );

  app.post('/api/auth/lock', async (req, reply) => {
    sessions.destroy(req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true });
  });

  registerRegistry(app, () => db!, requireAuth);
  registerImports(app, () => db!, requireAuth, inboxDir);
  registerTransactions(app, () => db!, requireAuth);
  registerRules(app, () => db!, requireAuth);
  registerCategorize(app, () => db!, requireAuth);
  registerReviews(app, () => db!, requireAuth);
  registerTransfers(app, () => db!, requireAuth);
  registerThirdParties(app, () => db!, requireAuth);
  registerDashboard(app, () => db!, requireAuth);
  registerNotifications(app, () => db!, requireAuth);
  registerRecurrences(app, () => db!, requireAuth);
  registerGoals(app, () => db!, requireAuth);
  registerBulkUndo(app, () => db!, requireAuth);
  registerTimeline(app, () => db!, requireAuth, opts.placesFetch);
  const mcpAuth = opts.mcp ? new McpAuth(() => db, `${opts.mcp.publicUrl}/mcp`) : null;
  registerMcpAdmin(app, mcpAuth, opts.mcp, requireAuth);
  if (mcpAuth) {
    const mcpPublic = await buildMcpPublic(mcpAuth, () => db, opts.mcp!, !!opts.logger);
    app.decorate('mcpPublic', mcpPublic);
    app.addHook('onClose', async () => mcpPublic.close());
  }
  registerReports(app, () => db!, requireAuth);
  registerInvestmentYield(app, () => db!, requireAuth);
  registerInvestmentReturns(app, () => db!, requireAuth);
  registerRuleSuggestions(app, () => db!, requireAuth);
  registerAttachments(app, () => db!, requireAuth, opts.dataDir);
  registerDevices(app, () => db, requireAuth, deviceKeys);
  registerAutomation(app, () => db, requireAuth, inboxDir);
  registerDesktopUpdate(app, () => db, join(opts.dataDir, 'desktop', 'app'));
  registerAndroidApk(app, requireAuth, opts.dataDir);

  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir, wildcard: false });
    // Política de privacidade: pública (sem login), também usada na tela de consentimento do Google.
    app.get('/privacidade', (_req, reply) => reply.sendFile('privacidade.html'));
    app.get('/privacy', (_req, reply) => reply.sendFile('privacy.html'));
    // SPA: rotas desconhecidas fora de /api devolvem o index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'não encontrado' });
    });
  }

  const drive = registerDrive(app, () => db, requireAuth, backupDir, opts.dataDir);
  const lead3t = registerLead3t(app, () => db, requireAuth, opts.dataDir, opts.lead3tUrl);

  // Backup automático: confere de hora em hora; cria um se o último automático tem mais de 24 h.
  function autoBackup() {
    if (!db || opts.autoBackup === false) return;
    const last = listBackups(backupDir).find((b) => b.kind === 'auto');
    if (last && Date.now() - Date.parse(last.createdAt) < AUTO_EVERY_MS) return;
    try {
      const b = createBackup(db, keyringPath, backupDir, 'auto');
      drive.afterBackup(b.name);
      app.log.info({ event: 'backup', kind: 'auto', sizeBytes: b.sizeBytes }, 'backup automático criado');
      // Prova de que ele abre: cópia temporária, checagem de integridade e contagens (nada é trocado).
      const check = verifyBackup(db, keyringPath, backupDir, b.name);
      app.log[check.status === 'ok' ? 'info' : 'error'](
        { event: 'backup_check', status: check.status },
        'backup automático conferido',
      );
    } catch (e) {
      app.log.error({ event: 'backup', err: (e as Error).message }, 'falha no backup automático');
    }
  }
  // Transferências para você mesmo e histórico do mesmo nome nos lançamentos antigos (uma vez por abertura).
  let historyDone = false;
  function backfillHistory() {
    if (!db || historyDone) return;
    historyDone = true;
    try {
      const reclassified = reclassifyBankMemos(db) + reclassifyFeeCardPayments(db);
      const plastics = applyPlasticPeople(db);
      const bills = detectCardPayments(db);
      const paired = pairOwnTransfers(db);
      const reparsed = reparseCaptures(db);
      const booked = materializeCaptures(db);
      const changed = applyHistory(db);
      // Pendências que a regra (ou você) já resolveu saem da revisão: limpa também o backlog antigo.
      const settled = closeClassifiedPix(db) + dismissClassifiedAi(db) + dismissTransferAi(db);
      if (changed || paired || bills || reclassified || booked || reparsed || plastics || settled)
        app.log.info(
          { event: 'history', changed, paired, bills, reclassified, booked, reparsed, plastics, settled },
          'histórico e transferências aplicados',
        );
    } catch (e) {
      historyDone = false;
      app.log.error({ event: 'history', err: (e as Error).message }, 'falha ao aplicar o histórico');
    }
    recurrencesNow();
    lead3t.kick();
  }
  // Recorrências (4.2): na abertura e logo depois de importações, capturas e edições de lançamentos.
  function recurrencesNow() {
    if (!db) return;
    try {
      const r = syncRecurrences(db);
      if (r.created || r.linked) app.log.info({ event: 'recurrences', ...r }, 'recorrências atualizadas');
    } catch (e) {
      app.log.error({ event: 'recurrences', err: (e as Error).message }, 'falha nas recorrências');
    }
  }
  let recurrenceTimer: NodeJS.Timeout | null = null;
  const RECURRENCE_TRIGGERS = [
    '/api/imports',
    '/api/captures',
    '/api/automation',
    '/api/device/imports',
    '/api/transactions',
  ];
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'GET' || reply.statusCode >= 400 || req.url.startsWith('/api/imports/preview')) return;
    if (!RECURRENCE_TRIGGERS.some((p) => req.url.startsWith(p))) return;
    if (recurrenceTimer) clearTimeout(recurrenceTimer);
    recurrenceTimer = setTimeout(() => {
      recurrenceTimer = null;
      recurrencesNow();
      // Conector Lead3T: depois que os pares entre contas próprias já foram reconhecidos.
      lead3t.kick();
    }, 1500);
    recurrenceTimer.unref();
  });
  const timer = setInterval(autoBackup, 3600_000);
  timer.unref();

  // Categorização por IA (opcional): busca o lote pendente e manda o próximo quando há lançamento sem categoria.
  const ai = registerAi(app, () => db, requireAuth, opts.aiClient, opts.aiAsk);
  const aiTimer = setInterval(() => void ai.tick(), 600_000);
  aiTimer.unref();

  const auth = { preHandler: requireAuth };
  app.get('/api/backups', auth, async (): Promise<BackupList> => ({
    dir: backupDir,
    items: listBackups(backupDir),
    autoEveryHours: AUTO_EVERY_MS / 3600_000,
  }));
  app.post('/api/backups', auth, async (_req, reply) => {
    const b = createBackup(db!, keyringPath, backupDir, 'manual');
    logDataEvent(opts.dataDir, 'backup', { kind: 'manual', name: b.name });
    drive.afterBackup(b.name);
    return reply.code(201).send({ ...b, check: verifyBackup(db!, keyringPath, backupDir, b.name) });
  });
  app.post<{ Params: { name: string } }>('/api/backups/:name/check', auth, async (req) =>
    verifyBackup(db!, keyringPath, backupDir, req.params.name),
  );
  app.get<{ Params: { name: string } }>('/api/backups/:name', auth, async (req, reply) => {
    // Valida o nome antes de usá-lo no header (só ped-grana-AAAAMMDD-HHMMSS-tipo.pedbak).
    const path = backupPath(backupDir, req.params.name);
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${req.params.name}"`)
      .header('cache-control', 'no-store')
      .send(readFileSync(path));
  });

  // Restauração: o arquivo vai no corpo, a senha da época do backup num header. Com o app já criado, exige
  // sessão; na instalação nova (sem senha), dá para restaurar direto da tela inicial.
  app.post(
    '/api/backups/restore',
    {
      bodyLimit: BACKUP_MAX_BYTES,
      preHandler: async (req, reply) => {
        if (keyringExists(keyringPath)) return requireAuth(req, reply);
      },
    },
    async (req, reply) => {
      if (!Buffer.isBuffer(req.body))
        throw new HttpError(415, 'envie o arquivo como application/octet-stream');
      const file = req.body;
      const raw = req.headers[BACKUP_PASSWORD_HEADER];
      let password = '';
      try {
        password = typeof raw === 'string' ? decodeURIComponent(raw) : '';
      } catch {
        /* senha mal codificada: tratada como vazia */
      }
      if (!password) throw new HttpError(400, 'informe a senha do backup');
      const ip = req.ip;
      const wait = throttle.retryAfterSeconds(ip);
      if (wait > 0) return reply.code(429).send({ error: 'muitas tentativas', retryAfterSeconds: wait });
      let prepared;
      try {
        prepared = await prepareRestore(file, password, opts.dataDir, opts.migrationsFolder);
        throttle.success(ip);
      } catch (e) {
        if (e instanceof WrongPasswordError) {
          throttle.fail(ip);
          return reply.code(401).send({ error: 'senha do backup incorreta' });
        }
        throw e;
      }
      // Cópia de segurança do estado atual antes de trocar (dá para voltar atrás restaurando-a).
      let safety: string | null = null;
      if (db) safety = createBackup(db, keyringPath, backupDir, 'safety').name;
      else if (existsSync(dbPath)) throw new HttpError(409, 'desbloqueie o app antes de restaurar');
      db?.$client.close();
      db = null;
      historyDone = false;
      for (const f of [`${dbPath}-wal`, `${dbPath}-shm`]) rmSync(f, { force: true });
      renameSync(prepared.tmpPath, dbPath);
      // Comprovantes: os do backup substituem os atuais (que ficaram na cópia de segurança acima).
      rmSync(attachmentsDirOf(opts.dataDir), { recursive: true, force: true });
      renameSync(prepared.attachmentsTmpDir, attachmentsDirOf(opts.dataDir));
      writeFileSync(`${keyringPath}.tmp`, prepared.keyring, { mode: 0o600 });
      renameSync(`${keyringPath}.tmp`, keyringPath);
      sessions.clear();
      deviceKeys.clear();
      drive.reset();
      logDataEvent(opts.dataDir, 'restore', { backupCreatedAt: prepared.createdAt, safetyBackup: safety });
      app.log.info({ event: 'restore', backupCreatedAt: prepared.createdAt }, 'backup restaurado');
      return reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true, createdAt: prepared.createdAt });
    },
  );

  const stamp = () => new Date().toISOString().slice(0, 10);
  app.get('/api/export/json', auth, async (_req, reply) => {
    logDataEvent(opts.dataDir, 'export', { format: 'json' });
    return reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="ped-grana-${stamp()}.json"`)
      .header('cache-control', 'no-store')
      .send(exportJson(db!));
  });
  app.get('/api/export/csv', auth, async (_req, reply) => {
    logDataEvent(opts.dataDir, 'export', { format: 'csv' });
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="ped-grana-${stamp()}-csv.zip"`)
      .header('cache-control', 'no-store')
      .send(Buffer.from(exportCsvZip(db!)));
  });

  // Apagar tudo: senha + frase de confirmação. Remove banco, chaveiro e caixa de entrada; os backups só
  // quando pedido. O app volta à tela de criar senha.
  // Proteção do login (Cloudflare Turnstile). Ativar exige um token gerado com as chaves novas: se elas
  // não funcionarem neste domínio, nada muda e ninguém fica trancado fora.
  const turnstileStatus = (): TurnstileStatus => {
    const k = turnstile.keys();
    return { enabled: !!k, siteKey: k?.siteKey ?? null };
  };
  app.get('/api/security/turnstile', auth, async () => turnstileStatus());
  app.put('/api/security/turnstile', auth, async (req, reply) => {
    const v = turnstileConfigBody.parse(req.body);
    let ok: boolean;
    try {
      ok = await turnstile.verify(v.token, req.ip, req.hostname, v.secretKey);
    } catch (e) {
      if (!(e instanceof TurnstileVerifyError)) throw e;
      return reply.code(503).send({ error: 'não foi possível falar com a Cloudflare; tente de novo' });
    }
    if (!ok)
      return reply
        .code(422)
        .send({ error: 'a Cloudflare recusou: confira a Secret key e se este domínio está no widget' });
    turnstile.save({ siteKey: v.siteKey, secretKey: v.secretKey });
    logDataEvent(opts.dataDir, 'turnstile_on');
    return turnstileStatus();
  });
  app.delete('/api/security/turnstile', auth, async () => {
    turnstile.clear();
    logDataEvent(opts.dataDir, 'turnstile_off');
    return turnstileStatus();
  });

  app.post('/api/data/wipe', auth, async (req, reply) => {
    const v = wipeBody.parse(req.body);
    const ip = req.ip;
    const wait = throttle.retryAfterSeconds(ip);
    if (wait > 0) return reply.code(429).send({ error: 'muitas tentativas', retryAfterSeconds: wait });
    try {
      (await unlockKeyring(keyringPath, v.password)).fill(0);
      throttle.success(ip);
    } catch (e) {
      if (e instanceof WrongPasswordError) {
        throttle.fail(ip);
        return reply.code(401).send({ error: 'senha incorreta' });
      }
      throw e;
    }
    db?.$client.close();
    db = null;
    historyDone = false;
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, keyringPath]) rmSync(f, { force: true });
    turnstile.clear();
    deviceKeys.clear();
    rmSync(inboxDir, { recursive: true, force: true });
    rmSync(attachmentsDirOf(opts.dataDir), { recursive: true, force: true });
    if (v.deleteBackups) rmSync(backupDir, { recursive: true, force: true });
    sessions.clear();
    drive.reset();
    logDataEvent(opts.dataDir, 'wipe', { deleteBackups: v.deleteBackups });
    app.log.warn({ event: 'wipe', deleteBackups: v.deleteBackups }, 'todos os dados foram apagados');
    return reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true });
  });

  app.addHook('onClose', async () => {
    clearInterval(timer);
    clearInterval(aiTimer);
    lead3t.stop();
    if (recurrenceTimer) clearTimeout(recurrenceTimer);
    db?.$client.close();
    db = null;
    historyDone = false;
  });

  return app;
}
