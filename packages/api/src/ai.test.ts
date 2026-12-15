import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type AiPayload,
  type AiStatus,
  type ReviewList,
  type TxPage,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeForAi, type AiBatches } from './ai';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let acct: string;

/** Respostas da "IA" por descrição enviada; o que não está aqui volta fora da lista. */
const ANSWERS: Record<string, object> = {
  'PAG*CAFETERIAFLOR': { category: 'Restaurantes', subcategory: 'Café e padaria', confidence: 0.95 },
  'DROGARIA SAO JOSE': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.6 },
  'LOJA XPTO': { category: 'Inexistente', subcategory: '', confidence: 0.99 },
  'FARMACIA BOA': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.5 },
  'FARMACIA NOVA': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.5 },
  'FARMACIA ALFA': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.5 },
  'FARMACIA BETA': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.5 },
  'FARMACIA GAMA': { category: 'Saúde', subcategory: 'Farmácia', confidence: 0.5 },
};
const sent: { custom_id: string; params: { messages: { content: string }[]; system?: unknown } }[] = [];
let ended = false;
let keyUsed = '';

const fake = (apiKey: string) => {
  keyUsed = apiKey;
  return {
    create: async (body: { requests: typeof sent }) => {
      sent.push(...body.requests);
      return { id: 'msgbatch_1' };
    },
    retrieve: async () => ({ processing_status: ended ? 'ended' : 'in_progress' }),
    results: async () =>
      (async function* () {
        for (const r of sent) {
          const { descricao } = JSON.parse(r.params.messages[0]!.content) as { descricao: string };
          const a = ANSWERS[descricao];
          yield a
            ? {
                custom_id: r.custom_id,
                result: {
                  type: 'succeeded',
                  message: {
                    content: [{ type: 'text', text: JSON.stringify(a) }],
                    usage: { input_tokens: 1000, output_tokens: 100 },
                  },
                },
              }
            : { custom_id: r.custom_id, result: { type: 'errored' } };
        }
      })(),
  } as unknown as AiBatches;
};

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (body: string) =>
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>11111\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
const ai = async () => (await call('GET', '/api/ai')).body as AiStatus;
const txByDesc = async (prefix: string) => {
  const list = (await call('GET', '/api/transactions?limit=200')).body as TxPage;
  return list.items.filter((x) => x.description.startsWith(prefix));
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-ai-'));
  app = await buildServer({ dataDir: dir, autoBackup: false, aiClient: fake });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id as string;
  acct = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder,
    })
  ).body.id as string;
  const up = await app.inject({
    method: 'POST',
    url: `/api/imports?accountId=${acct}`,
    payload: Buffer.from(
      ofx(
        trn('20260305', '-23.50', 'A1', 'PAG*CAFETERIAFLOR') +
          trn('20260312', '-18.00', 'A2', 'PAG*CAFETERIAFLOR') +
          trn('20260306', '-41.90', 'A3', 'DROGARIA SAO JOSE') +
          trn('20260307', '-99.00', 'A4', 'LOJA XPTO') +
          trn('20260308', '2500.00', 'A5', 'SALARIO EMPRESA'),
      ),
    ),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: 'extrato.ofx',
    },
  });
  expect(up.statusCode).toBe(201);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('categorização por IA', () => {
  it('normaliza a descrição: sem acento, sem data, números longos mascarados', () => {
    expect(normalizeForAi('Pag*Café  Flor 06/03 CPF 12345678900')).toBe('PAG*CAFE FLOR CPF #');
  });

  it('começa desligada, sem chave, e mostra o que seria enviado', async () => {
    // Gasto de terceiro (cartão de outra pessoa) não vai para a IA.
    const third = await call('POST', '/api/transactions', {
      direction: 'debit',
      amountCents: 5_000,
      date: '2026-03-09',
      description: 'LOJA DO TERCEIRO',
      accountId: acct,
      treatment: 'third_party',
    });
    expect(third.status).toBe(201);
    const s = await ai();
    expect(s).toMatchObject({
      enabled: false,
      hasKey: false,
      threshold: '0.9',
      pending: null,
      candidates: 3,
    });
    expect(s.preview).toContainEqual(expect.objectContaining({ descricao: 'PAG*CAFETERIAFLOR', valor: -18 }));
    expect((await call('PATCH', '/api/ai', { enabled: true })).status).toBe(422);
    expect((await call('POST', '/api/ai/run')).status).toBe(422);
    expect((await call('PUT', '/api/ai/key', { apiKey: 'chave-errada' })).status).toBe(400);
  });

  it('com chave e ligada, manda o lote e aplica pelo limite de confiança', async () => {
    const key = `sk-ant-api03-${'x'.repeat(30)}`;
    expect((await call('PUT', '/api/ai/key', { apiKey: key })).body.hasKey).toBe(true);
    expect((await call('PATCH', '/api/ai', { enabled: true, threshold: '0.8' })).status).toBe(200);
    // A chave nunca volta na API.
    expect(JSON.stringify(await ai())).not.toContain(key);

    const first = (await call('POST', '/api/ai/run')).body as AiStatus;
    expect(keyUsed).toBe(key);
    expect(first.pending).toMatchObject({ batchId: 'msgbatch_1', count: 3 });
    // Um pedido por estabelecimento (o salário, crédito, fica de fora); só descrição e valor.
    expect(sent.map((r) => JSON.parse(r.params.messages[0]!.content))).toEqual(
      expect.arrayContaining([
        // Com mais de um gasto: quantas vezes, a faixa de valores e os dias da semana.
        { descricao: 'PAG*CAFETERIAFLOR', valor: -18, vezes: 2, faixa: [-23.5, -18], dias: { quinta: 2 } },
        { descricao: 'DROGARIA SAO JOSE', valor: -41.9, dias: { sexta: 1 } },
        expect.objectContaining({ descricao: 'LOJA XPTO', valor: -99 }),
      ]),
    );
    expect(sent).toHaveLength(3);
    expect(JSON.stringify(sent[0]!.params.system)).toContain('Restaurantes: ');

    // Lote ainda rodando: nada muda.
    expect(((await call('POST', '/api/ai/run')).body as AiStatus).pending).not.toBeNull();
    ended = true;
    const done = (await call('POST', '/api/ai/run')).body as AiStatus;
    expect(done.pending).toBeNull();
    expect(done.lastRun).toMatchObject({ sent: 3, applied: 2, asked: 1, discarded: 1 });
    // 2 respostas válidas + 1 fora da lista: 3 × (1000 × 2 + 100 × 10) / 1e6.
    expect(done.monthCostUsd).toBeCloseTo(0.009, 6);

    // 95% ≥ 80%: os dois da cafeteria ficam com a categoria sugerida pela IA.
    const cafe = await txByDesc('PAG*CAFETERIAFLOR');
    expect(cafe).toHaveLength(2);
    for (const c of cafe) {
      expect(c).toMatchObject({
        categoryName: 'Restaurantes › Café e padaria',
        categoryStatus: 'suggested',
        categorySource: 'ai',
      });
    }
    // Fora da lista: descartada, sem categoria.
    expect((await txByDesc('LOJA XPTO'))[0]!.categoryId).toBeNull();
  });

  it('abaixo do limite vai para a revisão; aceitar grava como sua', async () => {
    const list = (await call('GET', '/api/reviews?reason=ai_category_suggestion')).body as ReviewList;
    expect(list.items).toHaveLength(1);
    const item = list.items[0]!;
    expect(item.transaction?.description).toBe('DROGARIA SAO JOSE');
    expect(item.detail).toMatchObject({ categoryName: 'Saúde › Farmácia', confidence: 0.6, count: 1 });
    expect((await txByDesc('DROGARIA'))[0]!.categoryId).toBeNull();

    const send = (body: object) => call('POST', `/api/reviews/${item.id}/ai-category`, body);
    expect((await send({ version: item.version + 1, accept: true })).status).toBe(409);
    expect((await send({ version: item.version, accept: true })).body).toEqual({ changed: 1 });
    expect((await txByDesc('DROGARIA'))[0]).toMatchObject({
      categoryName: 'Saúde › Farmácia',
      categoryStatus: 'confirmed',
      categorySource: 'user',
    });
    expect((await send({ version: item.version + 1, accept: true })).status).toBe(409);
    // "Aceitar todas": o que já foi decidido fica de fora.
    const all = (ids: string[]) => call('POST', '/api/reviews/ai-category/accept-all', { ids });
    expect((await all([item.id])).body).toEqual({ accepted: 0, changed: 0, skipped: 1 });
    expect((await all([])).status).toBe(400);
    // Já decidido, não volta no próximo lote.
    expect((await ai()).candidates).toBe(1);
  });

  it('sugestão aberta de lançamento que virou de terceiro sai sozinha da revisão', async () => {
    const up = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${acct}`,
      payload: Buffer.from(ofx(trn('20260315', '-30.00', 'A6', 'FARMACIA BOA'))),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato2.ofx',
      },
    });
    expect(up.statusCode).toBe(201);
    await call('POST', '/api/ai/run');
    await call('POST', '/api/ai/run');
    const open = async () =>
      ((await call('GET', '/api/reviews?reason=ai_category_suggestion')).body as ReviewList).items;
    expect((await open()).map((i) => i.transaction?.description)).toEqual(['FARMACIA BOA']);
    const tx = (await txByDesc('FARMACIA BOA'))[0]!;
    const patched = await call('PATCH', `/api/transactions/${tx.id}`, {
      version: tx.version,
      treatment: 'third_party',
    });
    expect(patched.status).toBe(200);
    // Já saiu na própria gravação: listar a revisão não muda mais a versão por baixo da folha aberta.
    const detail = async () =>
      (await call('GET', `/api/transactions/${tx.id}`)).body as { version: number; reviewStatus: string };
    const saved = await detail();
    expect(saved.reviewStatus).toBe('reviewed');
    expect(await open()).toHaveLength(0);
    expect((await detail()).version).toBe(saved.version);
  });

  it('sugestão aberta de lançamento que uma regra categorizou sai da revisão (backlog limpo)', async () => {
    const up = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${acct}`,
      payload: Buffer.from(ofx(trn('20260316', '-40.00', 'A7', 'FARMACIA NOVA'))),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato3.ofx',
      },
    });
    expect(up.statusCode).toBe(201);
    await call('POST', '/api/ai/run');
    await call('POST', '/api/ai/run');
    const open = async () =>
      ((await call('GET', '/api/reviews?reason=ai_category_suggestion')).body as ReviewList).items;
    expect((await open()).map((i) => i.transaction?.description)).toEqual(['FARMACIA NOVA']);
    let tx = (await txByDesc('FARMACIA NOVA'))[0]!;
    expect(tx.reviewStatus).toBe('pending');
    const cats = (await call('GET', '/api/categories')).body as { id: string }[];
    const rule = await call('POST', '/api/rules', {
      name: 'farmácia nova',
      conditions: { field: 'description', op: 'contains', value: 'farmacia nova' },
      actions: [{ type: 'set_category', categoryId: cats[0]!.id }],
    });
    expect(rule.status).toBe(201);
    expect(await open()).toHaveLength(0);
    tx = (await txByDesc('FARMACIA NOVA'))[0]!;
    expect(tx).toMatchObject({ categorySource: 'rule', reviewStatus: 'reviewed' });
  });

  it('ação em massa: aceitar e recusar sugestões selecionadas; o que não se aplica fica', async () => {
    const up = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${acct}`,
      payload: Buffer.from(
        ofx(
          trn('20260317', '-25.00', 'A8', 'FARMACIA ALFA') + trn('20260318', '-35.00', 'A9', 'FARMACIA BETA'),
        ),
      ),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato4.ofx',
      },
    });
    expect(up.statusCode).toBe(201);
    await call('POST', '/api/ai/run');
    await call('POST', '/api/ai/run');
    const open = async () =>
      ((await call('GET', '/api/reviews?reason=ai_category_suggestion')).body as ReviewList).items;
    const items = await open();
    const id = (d: string) => items.find((i) => i.transaction?.description === d)!.id;
    const [alfa, beta] = [id('FARMACIA ALFA'), id('FARMACIA BETA')];
    const bulk = (action: string, ids: string[]) => call('POST', '/api/reviews/bulk', { action, ids });

    // "Resolver" não vale para sugestão da IA: nada muda.
    expect((await bulk('resolve', [alfa, beta])).body).toEqual({ done: 0, skipped: 2, changed: 0 });
    expect((await bulk('ai_reject', [alfa])).body).toEqual({ done: 1, skipped: 0, changed: 0 });
    expect((await txByDesc('FARMACIA ALFA'))[0]!.categoryId).toBeNull();
    expect((await bulk('ai_accept', [alfa, beta])).body).toEqual({ done: 1, skipped: 1, changed: 1 });
    expect((await txByDesc('FARMACIA BETA'))[0]).toMatchObject({
      categoryName: 'Saúde › Farmácia',
      categorySource: 'user',
    });
    expect(await open()).toHaveLength(0);
    expect((await bulk('dismiss', [alfa, beta])).body).toEqual({ done: 0, skipped: 2, changed: 0 });
    expect((await bulk('dismiss', [])).status).toBe(400);
    expect((await bulk('apagar', [alfa])).status).toBe(400);
  });

  it('o lote leva os gastos parecidos que você categorizou e o que você recusou; repetir a recusa encerra', async () => {
    // FARMACIA ALFA foi recusada (Saúde › Farmácia); FARMACIA BETA você aceitou; FARMACIA NOVA, regra sua.
    ended = false;
    sent.length = 0;
    await call('POST', '/api/ai/run');
    const alfa = sent
      .map((r) => JSON.parse(r.params.messages[0]!.content) as AiPayload)
      .find((p) => p.descricao === 'FARMACIA ALFA')!;
    expect(alfa.recusadas).toEqual(['Saúde › Farmácia']);
    expect(alfa.exemplos?.map((e) => e.descricao)).toEqual(
      expect.arrayContaining(['FARMACIA BETA', 'FARMACIA NOVA']),
    );
    expect(alfa.exemplos?.find((e) => e.descricao === 'FARMACIA BETA')?.categoria).toBe('Saúde › Farmácia');
    // Nada parecido com a loja: vai sem exemplos.
    const loja = sent
      .map((r) => JSON.parse(r.params.messages[0]!.content) as AiPayload)
      .find((p) => p.descricao === 'LOJA XPTO')!;
    expect(loja.exemplos).toBeUndefined();
    expect(JSON.stringify(sent[0]!.params.system)).toContain('recusadas');

    // A "IA" repete a categoria recusada: descartada, sem nova revisão; com duas recusas, não volta mais.
    ended = true;
    await call('POST', '/api/ai/run');
    expect((await txByDesc('FARMACIA ALFA'))[0]!.categoryId).toBeNull();
    const open = ((await call('GET', '/api/reviews?reason=ai_category_suggestion')).body as ReviewList).items;
    expect(open.find((i) => i.transaction?.description === 'FARMACIA ALFA')).toBeUndefined();
    expect((await ai()).preview.map((p) => p.descricao)).not.toContain('FARMACIA ALFA');
  });

  it('refazer as sugestões pendentes: descarta sem contar como recusa e manda de novo', async () => {
    const up = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${acct}`,
      payload: Buffer.from(ofx(trn('20260320', '-25.00', 'A20', 'FARMACIA GAMA'))),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato-gama.ofx',
      },
    });
    expect(up.statusCode).toBe(201);
    await call('POST', '/api/ai/run');
    await call('POST', '/api/ai/run');
    const before = (await ai()).openSuggestions;
    expect(before).toBeGreaterThan(0);
    const n = sent.length;
    const redo = await call('POST', '/api/ai/redo');
    expect(redo.status).toBe(200);
    // Mandou de novo tudo o que esperava na Revisão, sem "recusadas".
    const again = sent.slice(n).map((r) => JSON.parse(r.params.messages[0]!.content) as AiPayload);
    expect(again.map((p) => p.descricao)).toContain('FARMACIA GAMA');
    expect(again.find((p) => p.descricao === 'FARMACIA GAMA')).not.toHaveProperty('recusadas');
    expect((redo.body as AiStatus).openSuggestions).toBe(0);
    // Com lote em andamento, espera.
    expect((await call('POST', '/api/ai/redo')).status).toBe(409);
    await call('POST', '/api/ai/run');
    expect((await ai()).openSuggestions).toBe(before);
  });

  it('apagar a chave desliga a IA', async () => {
    const s = (await call('DELETE', '/api/ai/key')).body as AiStatus;
    expect(s).toMatchObject({ hasKey: false, enabled: false });
  });
});
