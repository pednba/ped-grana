import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type PlaceVisit,
  type TimelinePreview,
  type TimelineStatus,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';
import { localDay, parseTimeline, type PlacesFetch } from './timeline';
import type { AiStatus, TimelinePlacesResult } from '@ped/shared';

// Lugares e coordenadas inventados.
const ANDROID = [
  {
    startTime: '2026-03-03T09:10:00.000-03:00',
    endTime: '2026-03-03T09:50:00.000-03:00',
    visit: {
      hierarchyLevel: '0',
      probability: '0.91',
      topCandidate: {
        placeID: 'PLACE_FEIRA',
        semanticType: 'Unknown',
        placeLocation: 'geo:-10.100000,-20.200000',
      },
    },
  },
  // Região em volta da visita: fica de fora.
  {
    startTime: '2026-03-03T09:00:00.000-03:00',
    endTime: '2026-03-03T10:00:00.000-03:00',
    visit: { hierarchyLevel: '1', topCandidate: { placeID: 'PLACE_BAIRRO' } },
  },
  { startTime: '2026-03-03T10:00:00.000-03:00', endTime: '2026-03-03T10:20:00.000-03:00', activity: {} },
  { timelinePath: [{ point: 'geo:-10.1,-20.2', durationMinutesOffsetFromStartTime: '1' }] },
];
const IOS = {
  semanticSegments: [
    {
      startTime: '2026-03-04T23:30:00.000-03:00',
      endTime: '2026-03-05T00:40:00.000-03:00',
      visit: {
        hierarchyLevel: 0,
        probability: 0.8,
        topCandidate: {
          placeId: 'PLACE_BAR',
          semanticType: 'UNKNOWN',
          placeLocation: { latLng: '-10.3°, -20.4°' },
        },
      },
    },
    // Repetida no arquivo: conta uma vez.
    {
      startTime: '2026-03-04T23:30:00.000-03:00',
      endTime: '2026-03-05T00:40:00.000-03:00',
      visit: { topCandidate: { placeId: 'PLACE_BAR' } },
    },
  ],
  rawSignals: [{ position: { LatLng: '-10.3°, -20.4°' } }],
  userLocationProfile: { frequentPlaces: [] },
};
const TAKEOUT = {
  timelineObjects: [
    {
      placeVisit: {
        location: {
          latitudeE7: -101000000,
          longitudeE7: -202000000,
          placeId: 'PLACE_PADARIA',
          name: 'Padaria Inventada',
          address: 'Rua Tal, 1',
        },
        duration: { startTimestamp: '2026-03-06T02:00:00Z', endTimestamp: '2026-03-06T02:30:00Z' },
        visitConfidence: 90,
      },
    },
    { activitySegment: { distance: 100 } },
  ],
};
const buf = (v: unknown) => Buffer.from(JSON.stringify(v));

describe('leitura da Linha do tempo', () => {
  it('dia local: o do texto com fuso; em UTC, o de São Paulo', () => {
    expect(localDay('2026-03-04T23:30:00.000-03:00')).toBe('2026-03-04');
    expect(localDay('2026-03-06T02:00:00Z')).toBe('2026-03-05');
    expect(localDay('ontem')).toBeNull();
  });

  it('Android: só as visitas de nível 0, com lugar e coordenadas', () => {
    expect(parseTimeline(buf(ANDROID))).toEqual([
      {
        startTime: '2026-03-03T09:10:00.000-03:00',
        endTime: '2026-03-03T09:50:00.000-03:00',
        day: '2026-03-03',
        placeId: 'PLACE_FEIRA',
        semanticType: 'Unknown',
        name: null,
        address: null,
        lat: -10.1,
        lng: -20.2,
        probability: 0.91,
      },
    ]);
  });

  it('iPhone: sem repetir a mesma visita; Takeout antigo traz nome e endereço', () => {
    const ios = parseTimeline(buf(IOS));
    expect(ios).toHaveLength(1);
    expect(ios[0]).toMatchObject({ placeId: 'PLACE_BAR', day: '2026-03-04', lat: -10.3, lng: -20.4 });
    expect(parseTimeline(buf(TAKEOUT))[0]).toMatchObject({
      placeId: 'PLACE_PADARIA',
      name: 'Padaria Inventada',
      address: 'Rua Tal, 1',
      day: '2026-03-05',
      lat: -10.1,
      lng: -20.2,
      probability: 0.9,
    });
  });

  it('arquivo que não é da Linha do tempo é recusado', () => {
    expect(() => parseTimeline(Buffer.from('não é json'))).toThrow(/JSON/);
    expect(() => parseTimeline(buf({ outra: 'coisa' }))).toThrow(/visitas/);
  });
});

describe('importação da Linha do tempo', () => {
  let app: FastifyInstance;
  let cookie: string;
  let dir: string;

  // Google falso: conhece a feira; o bar fechou.
  const asked: { placeId: string; key: string }[] = [];
  const fakePlaces: PlacesFetch = async (placeId, key) => {
    asked.push({ placeId, key });
    if (key === 'CHAVE-RECUSADA-XXXXXXXXXXXX')
      throw Object.assign(new Error('o Google recusou a chave'), { statusCode: 422 });
    return placeId === 'PLACE_FEIRA'
      ? { name: 'Feira da Praça', address: 'Rua Inventada, 1', kind: 'Feira livre' }
      : null;
  };

  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) {
    const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  }
  const preview = async (v: unknown) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/timeline/preview',
      payload: buf(v),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'Linha%20do%20Tempo.json',
      },
    });
    return { status: res.statusCode, body: res.json() as TimelinePreview };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ped-timeline-'));
    app = await buildServer({ dataDir: dir, autoBackup: false, placesFetch: fakePlaces });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { password: 'senha-forte-123' },
      headers: { [CSRF_HEADER]: '1' },
    });
    cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('resumo antes de gravar; confirmar grava; de novo, só o que é novo', async () => {
    const p = await preview(ANDROID);
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ visits: 1, from: '2026-03-03', to: '2026-03-03', places: 1, already: 0 });
    // Nada gravado só com o resumo.
    expect(((await call('GET', '/api/timeline')).body as TimelineStatus).visits).toBe(0);
    const ok = await call('POST', '/api/timeline/confirm', { token: p.body.token });
    expect(ok.body).toMatchObject({ added: 1, status: { visits: 1 } });
    // O mesmo resumo não grava duas vezes.
    expect((await call('POST', '/api/timeline/confirm', { token: p.body.token })).status).toBe(410);

    const merged = { semanticSegments: [...IOS.semanticSegments, ANDROID[0]] };
    const p2 = await preview(merged);
    expect(p2.body).toMatchObject({ visits: 2, already: 1 });
    expect((await call('POST', '/api/timeline/confirm', { token: p2.body.token })).body).toMatchObject({
      added: 1,
      status: { visits: 2, from: '2026-03-03', to: '2026-03-04' },
    });

    const day = (await call('GET', '/api/timeline/day/2026-03-04')).body as PlaceVisit[];
    expect(day.map((v) => v.placeId)).toEqual(['PLACE_BAR']);
    expect((await call('GET', '/api/timeline/day/ontem')).status).toBe(400);
    expect((await preview({ outra: 1 })).status).toBe(422);
  });

  it('nome dos lugares: com a chave, busca uma vez por lugar; a IA só recebe com a opção ligada', async () => {
    expect((await call('POST', '/api/timeline/places/fetch')).status).toBe(422);
    expect((await call('PUT', '/api/timeline/places-key', { apiKey: 'curta' })).status).toBe(400);
    const key = 'AIzaFAKE-CHAVE-DE-TESTE-0000';
    const st = (await call('PUT', '/api/timeline/places-key', { apiKey: key })).body as TimelineStatus;
    expect(st).toMatchObject({ hasPlacesKey: true, placesNamed: 0, placesPending: 2, useInAi: false });

    const r = (await call('POST', '/api/timeline/places/fetch')).body as TimelinePlacesResult;
    expect(r).toMatchObject({ fetched: 1, notFound: 1, status: { placesNamed: 1, placesPending: 0 } });
    expect(asked.map((a) => a.key)).toEqual([key, key]);
    // Já buscados: não pergunta de novo.
    await call('POST', '/api/timeline/places/fetch');
    expect(asked).toHaveLength(2);
    const day = (await call('GET', '/api/timeline/day/2026-03-03')).body as PlaceVisit[];
    expect(day[0]).toMatchObject({
      name: 'Feira da Praça',
      kind: 'Feira livre',
      address: 'Rua Inventada, 1',
    });

    // Um gasto sem categoria no dia da feira.
    const holder = (await call('POST', '/api/people', { name: 'Fulano', role: 'holder' })).body.id as string;
    const acct = (
      await call('POST', '/api/accounts', {
        institutionName: 'Banco Inventado',
        name: 'Conta',
        kind: 'checking',
        ownerPersonId: holder,
      })
    ).body.id as string;
    expect(
      (
        await call('POST', '/api/transactions', {
          direction: 'debit',
          amountCents: 4_050,
          date: '2026-03-03',
          description: 'PIX QRS FEIRA PRACA',
          accountId: acct,
        })
      ).status,
    ).toBe(201);
    const payload = async () =>
      ((await call('GET', '/api/ai')).body as AiStatus).preview.find((p) => p.descricao.includes('FEIRA'));
    expect((await payload())?.lugares).toBeUndefined();
    expect((await call('PUT', '/api/timeline/settings', { useInAi: true })).body).toMatchObject({
      useInAi: true,
    });
    expect((await payload())?.lugares).toEqual({
      diasComRegistro: 1,
      onde: [{ lugar: 'Feira da Praça (Feira livre)', dias: 1 }],
    });
    // O banco cola o dia no nome: os dois dias são o mesmo gasto.
    await call('POST', '/api/transactions', {
      direction: 'debit',
      amountCents: 3_000,
      date: '2026-03-10',
      description: 'PIX QRS FEIRA PRACA10 03',
      accountId: acct,
    });
    const all = ((await call('GET', '/api/ai')).body as AiStatus).preview.filter((p) =>
      p.descricao.includes('FEIRA'),
    );
    expect(all.map((p) => [p.descricao, p.vezes])).toEqual([['PIX QRS FEIRA PRACA', 2]]);

    // A chave não sai na exportação.
    const exp = (await app.inject({ method: 'GET', url: '/api/export/json', headers: { cookie } })).body;
    expect(exp).not.toContain(key);
  });

  it('a localização não vai para o log imutável; apagar tira só as visitas', async () => {
    const del = await call('DELETE', '/api/timeline');
    expect((del.body as TimelineStatus).visits).toBe(0);
    const exp = (
      await app.inject({ method: 'GET', url: '/api/export/json', headers: { cookie } })
    ).json() as { tables: Record<string, Record<string, unknown>[]> };
    const audit = exp.tables.audit_log!.filter((r) => r.entity === 'place_visits');
    // Só resumos (quantas, de quando a quando), nunca lugar nem coordenadas.
    expect(audit.map((r) => [r.action, r.actor])).toEqual([
      ['insert', 'user'],
      ['insert', 'user'],
      ['delete', 'user'],
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/PLACE_|-10\.1/);
    expect(exp.tables.place_visits).toEqual([]);
    expect(exp.tables.places).toEqual([]);
  });
});
