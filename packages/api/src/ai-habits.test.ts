import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type AiHabitAnswerResult,
  type AiHabits,
  type TxPage,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiBatches, AiMessages } from './ai';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let acct: string;

/** O que a "IA" recebeu nas perguntas e nos lotes. */
const asked: { system: string; content: string }[] = [];
const batchSystems: string[] = [];

const fakeAsk = () =>
  ({
    create: async (params: { system: string; messages: { content: string }[] }) => {
      const content = params.messages[0]!.content;
      asked.push({ system: params.system, content });
      const groups = JSON.parse(content) as { id: string; descricao: string }[];
      const id = (d: string) => groups.find((g) => g.descricao === d)?.id ?? 'g0';
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              perguntas: [
                {
                  pergunta: 'O que é a ACADEMIA FORTE?',
                  motivo: '2 pagamentos de R$ 120,00 por mês.',
                  grupos: [id('ACADEMIA FORTE')],
                  opcoes: [
                    { texto: 'Minha academia', categoria: 'Saúde', subcategoria: 'Farmácia' },
                    { texto: 'Não sei', categoria: '', subcategoria: '' },
                    { texto: 'Inventada', categoria: 'Inexistente', subcategoria: '' },
                  ],
                },
                {
                  pergunta: 'O que é a LOJA ABC?',
                  motivo: '1 compra.',
                  grupos: [id('LOJA ABC')],
                  opcoes: [
                    { texto: 'Presente', categoria: 'Restaurantes', subcategoria: '' },
                    { texto: 'Outra coisa', categoria: '', subcategoria: '' },
                  ],
                },
                {
                  pergunta: 'O que é o POSTO Y?',
                  motivo: '1 gasto.',
                  grupos: [id('POSTO Y')],
                  opcoes: [
                    { texto: 'Combustível', categoria: '', subcategoria: '' },
                    { texto: 'Outra coisa', categoria: '', subcategoria: '' },
                  ],
                },
                {
                  pergunta: 'Gasto que não existe?',
                  motivo: '-',
                  grupos: ['g99'],
                  opcoes: [
                    { texto: 'a', categoria: '', subcategoria: '' },
                    { texto: 'b', categoria: '', subcategoria: '' },
                  ],
                },
              ],
            }),
          },
        ],
        usage: { input_tokens: 2000, output_tokens: 500 },
      };
    },
  }) as unknown as AiMessages;

const fakeBatches = () =>
  ({
    create: async (body: { requests: { params: { system: unknown } }[] }) => {
      batchSystems.push(JSON.stringify(body.requests[0]!.params.system));
      return { id: 'msgbatch_h' };
    },
    retrieve: async () => ({ processing_status: 'in_progress' }),
    results: async () => (async function* () {})(),
  }) as unknown as AiBatches;

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (body: string) =>
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>22222\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260430000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260430000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
const habits = async () => (await call('GET', '/api/ai/habits')).body as AiHabits;
const txByDesc = async (prefix: string) => {
  const list = (await call('GET', '/api/transactions?limit=200')).body as TxPage;
  return list.items.filter((x) => x.description.startsWith(prefix));
};
/** A geração roda em segundo plano: espera terminar. */
async function settled(): Promise<AiHabits> {
  for (let i = 0; i < 50; i++) {
    const h = await habits();
    if (!h.generatingSince) return h;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('a geração não terminou');
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-habits-'));
  app = await buildServer({ dataDir: dir, autoBackup: false, aiClient: fakeBatches, aiAsk: fakeAsk });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = (await call('POST', '/api/people', { name: 'Fulano', role: 'holder' })).body.id as string;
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
        trn('20260305', '-120.00', 'H1', 'ACADEMIA FORTE') +
          trn('20260405', '-120.00', 'H2', 'ACADEMIA FORTE') +
          trn('20260310', '-777.00', 'H3', 'LOJA ABC'),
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

describe('perguntas sobre hábitos', () => {
  it('sem chave não gera', async () => {
    expect((await call('POST', '/api/ai/habits/generate')).status).toBe(422);
    expect(await habits()).toMatchObject({ questions: [], profile: [], generatingSince: null });
  });

  it('manda os gastos sem categoria agrupados e guarda só as perguntas válidas', async () => {
    expect((await call('PUT', '/api/ai/key', { apiKey: `sk-ant-${'x'.repeat(30)}` })).status).toBe(200);
    const started = (await call('POST', '/api/ai/habits/generate')).body as AiHabits;
    expect(started.generatingSince).toBeTruthy();
    const h = await settled();

    // Vão a descrição normalizada e os números do grupo; as descrições originais ficam aqui.
    const sentGroups = JSON.parse(asked[0]!.content) as Record<string, unknown>[];
    // O mais recente vem antes, mesmo valendo menos (LOJA ABC é de março, ACADEMIA FORTE vai até abril).
    expect(sentGroups.map((g) => g.descricao)).toEqual(['ACADEMIA FORTE', 'LOJA ABC']);
    expect(sentGroups[0]).toMatchObject({ vezes: 2, total: 240, meses: 2 });
    expect(sentGroups[0]).not.toHaveProperty('raws');
    expect(asked[0]!.system).toContain('Saúde: ');

    expect(h.lastError).toBeNull();
    expect(h.questions.map((q) => q.pergunta)).toEqual(['O que é a ACADEMIA FORTE?', 'O que é a LOJA ABC?']);
    const [gym] = h.questions;
    expect(gym!).toMatchObject({ count: 2, totalCents: 24_000, raws: ['ACADEMIA FORTE'] });
    expect(gym!.opcoes.map((o) => o.categoryName)).toEqual(['Saúde › Farmácia', null, null]);
  });

  it('responder com categoria cria a regra, categoriza o passado e entra no "Sobre mim" do lote', async () => {
    const gym = (await habits()).questions[0]!;
    const r = (await call('POST', `/api/ai/habits/${gym.id}/answer`, { option: 0 }))
      .body as AiHabitAnswerResult;
    expect(r.changed).toBe(2);
    expect(r.ruleId).toBeTruthy();
    expect(r.habits.questions).toHaveLength(1);
    expect(r.habits.profile[0]).toMatchObject({
      pergunta: 'O que é a ACADEMIA FORTE?',
      resposta: 'Minha academia (Saúde › Farmácia)',
    });
    for (const x of await txByDesc('ACADEMIA FORTE')) expect(x.categorySource).toBe('rule');

    const rules = (await call('GET', '/api/rules')).body as { id: string; name: string }[];
    expect(rules.find((x) => x.id === r.ruleId)?.name).toBe('Resposta à IA: O que é a ACADEMIA FORTE?');

    // Responder de novo a mesma pergunta: já saiu da lista.
    expect((await call('POST', `/api/ai/habits/${gym.id}/answer`, { option: 0 })).status).toBe(404);

    // O próximo lote leva o que você respondeu.
    expect((await call('PATCH', '/api/ai', { enabled: true })).status).toBe(200);
    expect((await call('POST', '/api/ai/run')).status).toBe(200);
    expect(batchSystems[0]).toContain('Minha academia (Saúde › Farmácia)');
  });

  it('resposta escrita só entra no "Sobre mim"; pular e apagar', async () => {
    const shop = (await habits()).questions[0]!;
    expect((await call('POST', `/api/ai/habits/${shop.id}/answer`, {})).status).toBe(400);
    const r = (await call('POST', `/api/ai/habits/${shop.id}/answer`, { text: 'Presentes de aniversário' }))
      .body as AiHabitAnswerResult;
    expect(r).toMatchObject({ changed: 0, ruleId: null });
    expect((await txByDesc('LOJA ABC'))[0]!.categoryId).toBeNull();
    expect(r.habits.profile.map((p) => p.resposta)).toEqual([
      'Minha academia (Saúde › Farmácia)',
      'Presentes de aniversário',
    ]);

    // Gastos novos: de terceiro, um já decidido por você em outro lançamento e um que vale perguntar.
    const up = await app.inject({
      method: 'POST',
      url: `/api/imports?accountId=${acct}`,
      payload: Buffer.from(
        ofx(
          trn('20260411', '-50.00', 'H4', 'PADARIA PAO') +
            trn('20260412', '-30.00', 'H5', 'BAR DO ZE') +
            trn('20260413', '-31.00', 'H6', 'BAR DO ZE') +
            trn('20260414', '-90.00', 'H7', 'POSTO Y'),
        ),
      ),
      headers: {
        [CSRF_HEADER]: '1',
        cookie,
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: 'extrato2.ofx',
      },
    });
    expect(up.statusCode).toBe(201);
    const other = (await call('POST', '/api/people', { name: 'Beltrano', role: 'third_party' })).body
      .id as string;
    const bakery = (await txByDesc('PADARIA PAO'))[0]!;
    expect(
      (await call('PATCH', `/api/transactions/${bakery.id}`, { version: bakery.version, personId: other }))
        .status,
    ).toBe(200);
    const cats = (await call('GET', '/api/categories')).body as { id: string; name: string }[];
    const bar = (await txByDesc('BAR DO ZE'))[0]!;
    expect(
      (
        await call('PATCH', `/api/transactions/${bar.id}`, {
          version: bar.version,
          categoryId: cats.find((c) => c.name === 'Restaurantes')!.id,
        })
      ).status,
    ).toBe(200);

    // Gera de novo: vai só o que ainda vale perguntar; o que já foi respondido vai no "Sobre mim".
    await call('POST', '/api/ai/habits/generate');
    const h = await settled();
    expect(asked[1]!.system).toContain('Presentes de aniversário');
    expect((JSON.parse(asked[1]!.content) as { descricao: string }[]).map((g) => g.descricao)).toEqual([
      'POSTO Y',
    ]);
    expect(h.questions.map((q) => q.pergunta)).toEqual(['O que é o POSTO Y?']);

    // Pulada não volta: a próxima rodada fica sem nada para perguntar (e nem chama a IA).
    const skip = await call('POST', `/api/ai/habits/${h.questions[0]!.id}/skip`);
    expect((skip.body as AiHabits).questions).toHaveLength(0);
    await call('POST', '/api/ai/habits/generate');
    const none = await settled();
    expect(none.questions).toHaveLength(0);
    expect(none.nothingToAsk).toBe(true);
    expect(asked).toHaveLength(2);

    const del = await call('DELETE', `/api/ai/habits/profile/${h.profile[1]!.id}`);
    expect((del.body as AiHabits).profile.map((p) => p.resposta)).toEqual([
      'Minha academia (Saúde › Farmácia)',
    ]);
  });

  it('contar algo sem a IA perguntar: entra no "Sobre mim" sem pergunta', async () => {
    expect((await call('POST', '/api/ai/habits/profile', { text: '  ' })).status).toBe(400);
    const r = await call('POST', '/api/ai/habits/profile', {
      text: 'Gastos pequenos às terças são da feira (Hortifrúti)',
    });
    expect(r.status).toBe(200);
    expect((r.body as AiHabits).profile.at(-1)).toMatchObject({
      pergunta: '',
      resposta: 'Gastos pequenos às terças são da feira (Hortifrúti)',
    });
  });
});
