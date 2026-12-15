/**
 * Linha do tempo do Google (parte 3 da IA): você exporta a Linha do tempo no celular e importa o arquivo em
 * Mais › Dados. Primeiro vem um resumo (quantas visitas, de quando a quando); só ao confirmar as visitas são
 * gravadas, no banco cifrado. Do arquivo fica só onde e quando você esteve parado: trajetos, sinais brutos
 * e o perfil de deslocamento são descartados na leitura.
 *
 * Formatos aceitos:
 * - Android (exportado do aparelho): lista de segmentos com `visit.topCandidate.placeID` e
 *   `placeLocation: "geo:lat,lng"`.
 * - iPhone e Android mais novo: `{ semanticSegments: [...] }` com `placeId` e `latLng: "lat°, lng°"`.
 * - Takeout antigo ("Semantic Location History"): `{ timelineObjects: [{ placeVisit }] }`, com nome e
 *   endereço do lugar.
 * Visitas de nível acima de 0 (a região em volta de outra visita) ficam de fora.
 */
import { randomUUID } from 'node:crypto';
import { ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import {
  PLACES_PER_RUN,
  TIMELINE_MAX_BYTES,
  timelineConfirmBody,
  timelinePlacesKeyBody,
  timelineSettingsBody,
  type TimelinePlacesResult,
  type PlaceVisit,
  type TimelinePreview,
  type TimelineStatus,
  type TimelineSummary,
} from '@ped/shared';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { HttpError } from './errors';

const { placeVisits: pv, places, auditLog, settings, secrets } = schema;
const PLACES_SECRET = 'timeline.places_key';
const SETTINGS_KEY = 'timeline';

/** Uma linha de resumo no log (sem as visitas: a localização não vai para o log imutável). */
function auditSummary(tx: Db, action: 'insert' | 'delete', info: object): void {
  tx.insert(auditLog)
    .values({
      entity: 'place_visits',
      entityId: 'timeline',
      action,
      beforeJson: action === 'delete' ? JSON.stringify(info) : null,
      afterJson: action === 'insert' ? JSON.stringify(info) : null,
      actor: 'user',
    })
    .run();
}
const TZ = 'America/Sao_Paulo';
const TOKEN_TTL_MS = 15 * 60 * 1000;

export type ParsedVisit = Omit<PlaceVisit, 'id' | 'kind'> & { probability: number | null };

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Dia local do horário: o do próprio texto quando ele traz o fuso; em UTC ("Z"), o de São Paulo. */
export function localDay(iso: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) return null;
  if (/[+-]\d{2}:?\d{2}$/.test(iso)) return iso.slice(0, 10);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
}

/** "geo:-22.9,-43.1", "-22.9°, -43.1°" ou { latLng }. */
function latLng(v: unknown): { lat: number | null; lng: number | null } {
  const raw =
    typeof v === 'string' ? v : v && typeof v === 'object' ? (v as { latLng?: unknown }).latLng : null;
  if (typeof raw !== 'string') return { lat: null, lng: null };
  const m = /(-?\d+(?:\.\d+)?)\D+?(-?\d+(?:\.\d+)?)/.exec(raw.replace(/^geo:/, ''));
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : { lat: null, lng: null };
}

function fromSegment(seg: unknown): ParsedVisit | null {
  if (!seg || typeof seg !== 'object') return null;
  const s = seg as { startTime?: unknown; endTime?: unknown; visit?: unknown };
  if (!s.visit || typeof s.visit !== 'object') return null;
  const visit = s.visit as { hierarchyLevel?: unknown; probability?: unknown; topCandidate?: unknown };
  if ((num(visit.hierarchyLevel) ?? 0) > 0) return null;
  const top = (visit.topCandidate ?? {}) as Record<string, unknown>;
  const startTime = str(s.startTime);
  const endTime = str(s.endTime) ?? startTime;
  const day = startTime ? localDay(startTime) : null;
  if (!startTime || !endTime || !day) return null;
  return {
    startTime,
    endTime,
    day,
    placeId: str(top.placeId) ?? str(top.placeID),
    semanticType: str(top.semanticType),
    name: null,
    address: null,
    ...latLng(top.placeLocation),
    probability: num(visit.probability) ?? num(top.probability),
  };
}

function fromTakeout(obj: unknown): ParsedVisit | null {
  const v = (obj as { placeVisit?: unknown } | null)?.placeVisit as
    | { location?: Record<string, unknown>; duration?: Record<string, unknown>; visitConfidence?: unknown }
    | undefined;
  if (!v) return null;
  const loc = v.location ?? {};
  const startTime = str(v.duration?.startTimestamp);
  const endTime = str(v.duration?.endTimestamp) ?? startTime;
  const day = startTime ? localDay(startTime) : null;
  if (!startTime || !endTime || !day) return null;
  const e7 = (x: unknown) => {
    const n = num(x);
    return n === null ? null : n / 1e7;
  };
  const conf = num(v.visitConfidence);
  return {
    startTime,
    endTime,
    day,
    placeId: str(loc.placeId),
    semanticType: str(loc.semanticType),
    name: str(loc.name),
    address: str(loc.address),
    lat: e7(loc.latitudeE7),
    lng: e7(loc.longitudeE7),
    probability: conf === null ? null : conf > 1 ? conf / 100 : conf,
  };
}

/** Lê o arquivo e devolve só as visitas (sem repetir a mesma visita), em ordem de início. */
export function parseTimeline(file: Buffer): ParsedVisit[] {
  let data: unknown;
  try {
    data = JSON.parse(file.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new HttpError(422, 'o arquivo não é um JSON da Linha do tempo');
  }
  const out: ParsedVisit[] = [];
  const take = (v: ParsedVisit | null) => v && out.push(v);
  if (Array.isArray(data)) data.forEach((s) => take(fromSegment(s)));
  else if (data && typeof data === 'object') {
    const o = data as { semanticSegments?: unknown; timelineObjects?: unknown };
    if (Array.isArray(o.semanticSegments)) o.semanticSegments.forEach((s) => take(fromSegment(s)));
    if (Array.isArray(o.timelineObjects)) o.timelineObjects.forEach((s) => take(fromTakeout(s)));
  }
  const seen = new Set<string>();
  const unique = out.filter((v) => {
    const k = `${v.startTime}|${v.placeId ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!unique.length)
    throw new HttpError(
      422,
      'não achei visitas no arquivo: exporte a Linha do tempo pelo app do Google Maps',
    );
  return unique.sort((a, b) => a.startTime.localeCompare(b.startTime));
}

function summarize(visits: { day: string; placeId: string | null; name: string | null }[]): TimelineSummary {
  return {
    visits: visits.length,
    from: visits.reduce<string | null>((m, v) => (m === null || v.day < m ? v.day : m), null),
    to: visits.reduce<string | null>((m, v) => (m === null || v.day > m ? v.day : m), null),
    places: new Set(visits.map((v) => v.placeId).filter(Boolean)).size,
    named: visits.filter((v) => v.name).length,
  };
}

/** Usar os lugares do dia no lote da IA (desligado até a pessoa ligar). */
export function timelineUseInAi(db: Db): boolean {
  const row = db.select().from(settings).where(eq(settings.key, SETTINGS_KEY)).get();
  return row ? (JSON.parse(row.valueJson) as { useInAi?: boolean }).useInAi === true : false;
}

const placesKey = (db: Db) =>
  db.select().from(secrets).where(eq(secrets.key, PLACES_SECRET)).get()?.value ?? null;

/** Lugares sem nome (nem no arquivo nem buscado ainda), dos mais visitados para os menos. */
function unnamedPlaces(db: Db, limit?: number): string[] {
  const q = db
    .select({ placeId: pv.placeId })
    .from(pv)
    .leftJoin(places, eq(places.placeId, pv.placeId))
    .where(and(isNotNull(pv.placeId), isNull(pv.name), isNull(places.placeId)))
    .groupBy(pv.placeId)
    .orderBy(desc(sql`count(*)`), asc(pv.placeId));
  return (limit ? q.limit(limit).all() : q.all()).map((r) => r.placeId!);
}

export function timelineStatus(db: Db): TimelineStatus {
  const r = db
    .select({
      visits: sql<number>`count(*)`,
      from: sql<string | null>`min(${pv.day})`,
      to: sql<string | null>`max(${pv.day})`,
      places: sql<number>`count(distinct ${pv.placeId})`,
      named: sql<number>`count(${pv.name})`,
      importedAt: sql<string | null>`max(${pv.createdAt})`,
    })
    .from(pv)
    .get();
  return {
    visits: r?.visits ?? 0,
    from: r?.from ?? null,
    to: r?.to ?? null,
    places: r?.places ?? 0,
    named: r?.named ?? 0,
    importedAt: r?.importedAt ?? null,
    hasPlacesKey: !!placesKey(db),
    placesNamed:
      db
        .select({ n: sql<number>`count(*)` })
        .from(places)
        .where(eq(places.found, true))
        .get()?.n ?? 0,
    placesPending: unnamedPlaces(db).length,
    useInAi: timelineUseInAi(db),
  };
}

/** Visitas de um dia, em ordem. */
export function visitsOn(db: Db, day: string): PlaceVisit[] {
  return db
    .select({
      id: pv.id,
      startTime: pv.startTime,
      endTime: pv.endTime,
      day: pv.day,
      placeId: pv.placeId,
      semanticType: pv.semanticType,
      name: sql<string | null>`coalesce(${pv.name}, ${places.name})`,
      address: sql<string | null>`coalesce(${pv.address}, ${places.address})`,
      kind: places.kind,
      lat: pv.lat,
      lng: pv.lng,
    })
    .from(pv)
    .leftJoin(places, eq(places.placeId, pv.placeId))
    .where(eq(pv.day, day))
    .orderBy(asc(pv.startTime))
    .all();
}

/** Casa e trabalho não dizem nada do gasto. */
const PRIVATE_TYPES = /HOME|WORK/i;

/**
 * Para a IA: por dia, os lugares com nome onde a pessoa esteve ("Vanzi Supermercado (Supermercado)"), sem
 * casa e trabalho, no máximo `perDay` por dia. Vazio se a opção está desligada.
 */
export function placesByDay(db: Db, perDay = 20): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!timelineUseInAi(db)) return out;
  for (const r of db
    .select({
      day: pv.day,
      type: pv.semanticType,
      name: sql<string | null>`coalesce(${pv.name}, ${places.name})`,
      kind: places.kind,
    })
    .from(pv)
    .leftJoin(places, eq(places.placeId, pv.placeId))
    .orderBy(asc(pv.startTime))
    .all()) {
    if (!r.name || PRIVATE_TYPES.test(r.type ?? '')) continue;
    const label = r.kind && r.kind !== r.name ? `${r.name} (${r.kind})` : r.name;
    const list = out.get(r.day) ?? [];
    if (!list.includes(label) && list.length < perDay) list.push(label);
    out.set(r.day, list);
  }
  return out;
}

export interface PlaceInfo {
  name: string | null;
  address: string | null;
  kind: string | null;
}
/** Busca um lugar no Google; null = o Google não conhece (mais) esse lugar. Erros da chave viram HttpError. */
export type PlacesFetch = (placeId: string, apiKey: string) => Promise<PlaceInfo | null>;

export const googlePlacesFetch: PlacesFetch = async (placeId, apiKey) => {
  let r: Response;
  try {
    r = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=pt-BR&regionCode=BR`,
      {
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'displayName,formattedAddress,primaryTypeDisplayName',
        },
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch {
    throw new HttpError(502, 'o Google não respondeu: tente de novo');
  }
  if (r.ok) {
    const j = (await r.json()) as {
      displayName?: { text?: string };
      formattedAddress?: string;
      primaryTypeDisplayName?: { text?: string };
    };
    return {
      name: str(j.displayName?.text),
      address: str(j.formattedAddress),
      kind: str(j.primaryTypeDisplayName?.text),
    };
  }
  const body = await r.text().catch(() => '');
  if (r.status === 404 || (r.status === 400 && !/API.?KEY/i.test(body))) return null;
  if (r.status === 400 || r.status === 401 || r.status === 403)
    throw new HttpError(
      422,
      'o Google recusou a chave: confira se ela está certa e se a Places API (New) está ativada no projeto',
    );
  if (r.status === 429) throw new HttpError(429, 'o Google limitou as buscas por agora: tente mais tarde');
  throw new HttpError(502, 'o Google não respondeu: tente de novo');
};

export function registerTimeline(
  app: FastifyInstance,
  db: () => Db,
  auth: preHandlerHookHandler,
  fetchPlace: PlacesFetch = googlePlacesFetch,
): void {
  let fetching = false;
  const pending = new Map<string, { visits: ParsedVisit[]; expires: number }>();
  const opts = { preHandler: auth };
  const existing = () =>
    new Set(
      db()
        .select({ s: pv.startTime, p: pv.placeId })
        .from(pv)
        .all()
        .map((r) => `${r.s}|${r.p ?? ''}`),
    );

  app.get('/api/timeline', opts, async () => timelineStatus(db()));

  app.get<{ Params: { day: string } }>('/api/timeline/day/:day', opts, async (req) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.day)) throw new HttpError(400, 'dia inválido');
    return visitsOn(db(), req.params.day);
  });

  /** Lê o arquivo e mostra o resumo; nada é gravado ainda. */
  app.post(
    '/api/timeline/preview',
    { preHandler: auth, bodyLimit: TIMELINE_MAX_BYTES },
    async (req): Promise<TimelinePreview> => {
      if (!Buffer.isBuffer(req.body))
        throw new HttpError(415, 'envie o arquivo como application/octet-stream');
      const visits = parseTimeline(req.body);
      const now = Date.now();
      for (const [k, v] of pending) if (v.expires < now) pending.delete(k);
      pending.clear(); // um arquivo por vez: o resumo novo substitui o anterior
      const token = randomUUID();
      pending.set(token, { visits, expires: now + TOKEN_TTL_MS });
      const have = existing();
      return {
        ...summarize(visits),
        token,
        already: visits.filter((v) => have.has(`${v.startTime}|${v.placeId ?? ''}`)).length,
      };
    },
  );

  /** Grava as visitas do resumo confirmado; as que já estavam ficam como estão. */
  app.post('/api/timeline/confirm', opts, async (req) => {
    const { token } = timelineConfirmBody.parse(req.body);
    const p = pending.get(token);
    if (!p || p.expires < Date.now()) throw new HttpError(410, 'o resumo expirou: escolha o arquivo de novo');
    pending.delete(token);
    const have = existing();
    const fresh = p.visits.filter((v) => !have.has(`${v.startTime}|${v.placeId ?? ''}`));
    withActor(db(), 'user', (tx) => {
      for (let i = 0; i < fresh.length; i += 500)
        tx.insert(pv)
          .values(fresh.slice(i, i + 500).map((v) => ({ id: ulid(), ...v })))
          .onConflictDoNothing()
          .run();
      const sum = summarize(fresh);
      auditSummary(tx, 'insert', { visits: sum.visits, from: sum.from, to: sum.to });
    });
    return { added: fresh.length, status: timelineStatus(db()) };
  });

  /** Apaga as visitas importadas (só elas: lançamentos não são tocados). */
  app.delete('/api/timeline', opts, async () => {
    const before = timelineStatus(db());
    withActor(db(), 'user', (tx) => {
      tx.delete(pv).run();
      tx.delete(places).run();
      auditSummary(tx, 'delete', { visits: before.visits, from: before.from, to: before.to });
    });
    return timelineStatus(db());
  });

  /** Chave da Places API (fica em `secrets`: cifrada, fora da auditoria e da exportação). null remove. */
  app.put('/api/timeline/places-key', opts, async (req) => {
    const { apiKey } = timelinePlacesKeyBody.parse(req.body);
    if (apiKey === null) db().delete(secrets).where(eq(secrets.key, PLACES_SECRET)).run();
    else
      db()
        .insert(secrets)
        .values({ key: PLACES_SECRET, value: apiKey })
        .onConflictDoUpdate({
          target: secrets.key,
          set: { value: apiKey, updatedAt: new Date().toISOString() },
        })
        .run();
    return timelineStatus(db());
  });

  app.put('/api/timeline/settings', opts, async (req) => {
    const body = timelineSettingsBody.parse(req.body);
    const valueJson = JSON.stringify(body);
    withActor(db(), 'user', (tx) =>
      tx
        .insert(settings)
        .values({ key: SETTINGS_KEY, valueJson })
        .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt: new Date().toISOString() } })
        .run(),
    );
    return timelineStatus(db());
  });

  /**
   * Busca no Google o nome dos lugares que ainda não têm, até PLACES_PER_RUN por vez, dos mais visitados
   * para os menos. O que foi buscado fica gravado mesmo se o Google parar no meio.
   */
  app.post('/api/timeline/places/fetch', opts, async (): Promise<TimelinePlacesResult> => {
    const key = placesKey(db());
    if (!key) throw new HttpError(422, 'cadastre a chave da Places API primeiro');
    if (fetching) throw new HttpError(409, 'a busca de nomes já está em andamento');
    fetching = true;
    let fetched = 0;
    let notFound = 0;
    try {
      const ids = unnamedPlaces(db(), PLACES_PER_RUN);
      let next = 0;
      let failure: unknown = null;
      const worker = async () => {
        while (failure === null && next < ids.length) {
          const placeId = ids[next++]!;
          let info: PlaceInfo | null;
          try {
            info = await fetchPlace(placeId, key);
          } catch (e) {
            failure ??= e;
            return;
          }
          db()
            .insert(places)
            .values({ placeId, ...(info ?? { name: null, address: null, kind: null }), found: !!info })
            .onConflictDoNothing()
            .run();
          if (info) fetched++;
          else notFound++;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (failure !== null) throw failure;
    } finally {
      fetching = false;
    }
    return { fetched, notFound, status: timelineStatus(db()) };
  });
}
