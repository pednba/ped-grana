import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type IncomingPixResult,
  type ReviewList,
  type RuleInfo,
  type TransferLegInfo,
  type TransferList,
  type TxDetail,
  type TxPage,
} from '@ped/shared';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let acctA: string;
let acctB: string;

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (acct: string, body: string) =>
  new TextEncoder().encode(
    `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>${acct}\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>0.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
  );

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-transfers-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  const acct = async (name: string) =>
    (
      await call('POST', '/api/accounts', {
        institutionName: 'Itaú',
        name,
        kind: 'checking',
        ownerPersonId: holder,
      })
    ).body.id as string;
  acctA = await acct('Conta A');
  acctB = await acct('Conta B');
  // Conta A: TED e Pix para mim mesmo, e um Pix recebido de terceiro. Conta B: as entradas correspondentes.
  const a = await upload(
    acctA,
    ofx(
      '11111',
      trn('20260302', '-500.00', 'A1', 'TED 341 0001 PEDRO P') +
        trn('20260306', '-200.00', 'A2', 'PIX TRANSF PEDRO P 06/03') +
        trn('20260310', '80.00', 'A3', 'PIX TRANSF FULANO 10/03') +
        trn('20260311', '45.00', 'A4', 'PIX TRANSF BELTRANO 11/03') +
        trn('20260312', '30.00', 'A5', 'PIX TRANSF CICLANO 12/03'),
    ),
  );
  expect(a.status).toBe(201);
  const b = await upload(
    acctB,
    ofx(
      '22222',
      trn('20260303', '500.00', 'B1', 'TED PEDRO P') +
        trn('20260309', '200.00', 'B2', 'PIX TRANSF PEDRO P 09/03'),
    ),
  );
  expect(b.status).toBe(201);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function upload(accountId: string, bytes: Uint8Array) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/imports?accountId=${accountId}`,
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: encodeURIComponent('extrato.ofx'),
    },
  });
  return { status: res.statusCode, body: res.json() };
}
const transfers = async () => (await call('GET', '/api/transfers')).body as TransferList;
const txs = async () => ((await call('GET', '/api/transactions?limit=100')).body as TxPage).items;
const txBy = async (desc: string) => (await txs()).find((t) => t.description.startsWith(desc))!;
const detail = async (id: string) => (await call('GET', `/api/transactions/${id}`)).body as TxDetail;
const reviews = async (reason?: string) =>
  (await call('GET', `/api/reviews?limit=500${reason ? `&reason=${reason}` : ''}`)).body as ReviewList;

describe('pareamento de transferências próprias', () => {
  it('sugere os pares sem ambiguidade entre contas do mesmo titular', async () => {
    const list = await transfers();
    const pairs = list.suggested.map((s) => [s.out.description, s.in.description, s.out.where, s.in.where]);
    expect(pairs).toContainEqual(['TED 341 0001 PEDRO P', 'TED PEDRO P', 'Conta A', 'Conta B']);
    // Pix 06/03 → 09/03: 06 é sexta; 09 é segunda (1 dia útil).
    expect(pairs.map((p) => p[0])).toContain('PIX TRANSF PEDRO P 06/03');
    const ted = list.suggested.find((s) => s.out.description.startsWith('TED'))!;
    const open = (await reviews('possible_own_transfer')).items.filter(
      (i) => i.transaction?.id === ted.out.id,
    );
    expect(open).toHaveLength(1);
    expect(open[0]!.detail).toEqual({ linkId: ted.id });
  });

  it('confirmar deixa as duas pernas como transferência e fecha a revisão', async () => {
    const ted = (await transfers()).suggested.find((s) => s.out.description.startsWith('TED'))!;
    expect((await call('POST', `/api/transfers/${ted.id}/confirm`, { version: 999 })).status).toBe(409);
    expect((await call('POST', `/api/transfers/${ted.id}/confirm`, { version: ted.version })).status).toBe(
      200,
    );
    for (const id of [ted.out.id, ted.in.id]) {
      const d = await detail(id);
      expect(d.treatment).toBe('transfer');
      expect(d.treatmentSource).toBe('user');
    }
    expect((await reviews()).items.some((i) => i.transaction?.id === ted.out.id)).toBe(false);
    const list = await transfers();
    expect(list.confirmed.map((c) => c.id)).toContain(ted.id);
  });

  it('Pix recebido como transferência própria com regra confirma a sugestão pendente', async () => {
    const pixIn = await txBy('PIX TRANSF PEDRO P 09/03');
    const item = (await reviews('incoming_pix')).items.find((i) => i.transaction?.id === pixIn.id)!;
    const res = await call('POST', `/api/reviews/${item.id}/incoming-pix`, {
      version: item.version,
      choice: 'own_transfer',
      rule: true,
    });
    expect(res.status).toBe(200);
    const r = res.body as IncomingPixResult;
    expect(r.ruleId).toBeTruthy();
    expect(r.linkId).toBeTruthy();
    const list = await transfers();
    const link = list.confirmed.find((c) => c.id === r.linkId)!;
    expect(link.out.description).toBe('PIX TRANSF PEDRO P 06/03');
    expect(link.matchedBy).toBe('rule');
    expect((await detail(link.out.id)).treatment).toBe('transfer');
    const rules = (await call('GET', '/api/rules')).body as RuleInfo[];
    expect(rules.find((x) => x.id === r.ruleId)?.name).toBe('Minha conta: "PEDRO P"');
  });

  it('as outras decisões do Pix recebido: receita com regra, reembolso e estorno', async () => {
    const items = (await reviews('incoming_pix')).items;
    const of = (desc: string) => items.find((i) => i.transaction?.description.startsWith(desc))!;

    const fulano = of('PIX TRANSF FULANO');
    const inc = await call('POST', `/api/reviews/${fulano.id}/incoming-pix`, {
      version: fulano.version,
      choice: 'income',
      rule: true,
    });
    expect(inc.status).toBe(200);
    expect((await detail(fulano.transaction!.id)).treatment).toBe('income');

    // Reembolso exige uma despesa reembolsável ou de terceiro.
    const beltrano = of('PIX TRANSF BELTRANO');
    expect(
      (
        await call('POST', `/api/reviews/${beltrano.id}/incoming-pix`, {
          version: beltrano.version,
          choice: 'reimbursement',
        })
      ).status,
    ).toBe(400);
    const expense = (
      await call('POST', '/api/transactions', {
        date: '2026-03-08',
        description: 'Jantar dividido',
        amountCents: 9000,
        direction: 'debit',
        accountId: acctA,
        treatment: 'reimbursable',
      })
    ).body.id as string;
    const personal = (
      await call('POST', '/api/transactions', {
        date: '2026-03-08',
        description: 'Mercado',
        amountCents: 4500,
        direction: 'debit',
        accountId: acctA,
      })
    ).body.id as string;
    expect(
      (
        await call('POST', `/api/reviews/${beltrano.id}/incoming-pix`, {
          version: beltrano.version,
          choice: 'reimbursement',
          relatedId: personal,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call('POST', `/api/reviews/${beltrano.id}/incoming-pix`, {
          version: beltrano.version,
          choice: 'reimbursement',
          relatedId: expense,
        })
      ).status,
    ).toBe(200);
    const b = await detail(beltrano.transaction!.id);
    expect(b.treatment).toBe('reimbursable');
    expect(b.related?.id).toBe(expense);

    const ciclano = of('PIX TRANSF CICLANO');
    expect(
      (
        await call('POST', `/api/reviews/${ciclano.id}/incoming-pix`, {
          version: ciclano.version,
          choice: 'refund',
          rule: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/api/reviews/${ciclano.id}/incoming-pix`, {
          version: ciclano.version,
          choice: 'refund',
        })
      ).status,
    ).toBe(200);
    expect((await detail(ciclano.transaction!.id)).treatment).toBe('personal');
    expect((await reviews('incoming_pix')).items).toHaveLength(0);
  });

  it('recusar não volta a sugerir; vínculo manual resolve o que aguarda contraparte', async () => {
    // Saída manual marcada como transferência, sem a outra perna: fica aguardando.
    const out = (
      await call('POST', '/api/transactions', {
        date: '2026-03-20',
        description: 'Transferência para poupança',
        amountCents: 7000,
        direction: 'debit',
        accountId: acctA,
        treatment: 'transfer',
      })
    ).body.id as string;
    expect((await transfers()).waiting.map((w) => w.id)).toContain(out);

    // A entrada aparece; com contraparte conhecida (tratamento do usuário) o par é confirmado sozinho.
    const inn = (
      await call('POST', '/api/transactions', {
        date: '2026-03-20',
        description: 'Entrada poupança',
        amountCents: 7000,
        direction: 'credit',
        accountId: acctB,
      })
    ).body.id as string;
    let list = await transfers();
    // "Entrada poupança" é kind "other": entra no pareamento; a saída é conhecida ⇒ confirmado.
    const auto = list.confirmed.find((c) => c.out.id === out)!;
    expect(auto.in.id).toBe(inn);
    expect((await detail(inn)).treatment).toBe('transfer');

    // Recusa: os dois voltam a aguardar e o par não volta, mesmo com nova reconciliação.
    expect((await call('POST', `/api/transfers/${auto.id}/reject`, { version: auto.version })).status).toBe(
      200,
    );
    const rule = await call('POST', '/api/rules', {
      name: 'qualquer',
      conditions: { field: 'description', op: 'contains', value: 'nada-casa-aqui' },
      actions: [{ type: 'require_review' }],
    });
    expect(rule.status).toBe(201);
    list = await transfers();
    expect([...list.suggested, ...list.confirmed].some((c) => c.out.id === out)).toBe(false);
    expect(list.waiting.map((w) => w.id)).toEqual(expect.arrayContaining([out, inn]));

    // Candidatos e vínculo manual (reaproveita o vínculo recusado).
    const cands = (await call('GET', `/api/transactions/${out}/transfer-candidates`))
      .body as TransferLegInfo[];
    expect(cands.map((c) => c.id)).toContain(inn);
    expect((await call('POST', '/api/transfers', { outId: inn, inId: out })).status).toBe(422);
    const manual = await call('POST', '/api/transfers', { outId: out, inId: inn });
    expect(manual.status).toBe(201);
    expect(manual.body.id).toBe(auto.id);
    expect((await call('POST', '/api/transfers', { outId: out, inId: inn })).status).toBe(409);
    list = await transfers();
    expect(list.confirmed.find((c) => c.id === auto.id)?.matchedBy).toBe('user');
    expect(list.waiting.map((w) => w.id)).not.toContain(out);
  });
});

describe('Pix recebidos em lote', () => {
  it('marca os escolhidos como receita e pula os já revisados', async () => {
    const up = await upload(
      acctA,
      ofx(
        '11111',
        trn('20260320', '10.00', 'L1', 'PIX TRANSF ALFA 20/03') +
          trn('20260321', '20.00', 'L2', 'PIX TRANSF BETA 21/03') +
          trn('20260322', '30.00', 'L3', 'PIX TRANSF GAMA 22/03'),
      ),
    );
    expect(up.status).toBe(201);
    const open = (await reviews('incoming_pix')).items;
    const of = (d: string) => open.find((i) => i.transaction?.description.startsWith(d))!;
    const ids = [of('PIX TRANSF ALFA').id, of('PIX TRANSF BETA').id];
    const r = await call('POST', '/api/reviews/incoming-pix/bulk-income', { ids: [...ids, ids[0]] });
    expect(r.body).toEqual({ decided: 2, skipped: 0 });
    expect((await detail(of('PIX TRANSF ALFA').transaction!.id)).treatment).toBe('income');
    const left = (await reviews('incoming_pix')).items.map((i) => i.transaction?.description);
    expect(left.some((d) => d?.startsWith('PIX TRANSF GAMA'))).toBe(true);
    expect(left.some((d) => d?.startsWith('PIX TRANSF ALFA'))).toBe(false);
    const again = await call('POST', '/api/reviews/incoming-pix/bulk-income', { ids });
    expect(again.body).toEqual({ decided: 0, skipped: 2 });
  });
});

describe('transferência para você mesmo e confirmação em lote', () => {
  it('contraparte com o nome do titular vira transferência e confirma o par sem perguntar', async () => {
    const people = (await call('GET', '/api/people')).body as { id: string; name: string; version: number }[];
    const me = people.find((p) => p.name === 'Pedro')!;
    expect(
      (await call('PATCH', `/api/people/${me.id}`, { version: me.version, name: 'Pedro Paulo Reis Cunha' }))
        .status,
    ).toBe(200);
    expect(
      (
        await upload(
          acctA,
          ofx(
            '11111',
            trn('20260320', '-700.00', 'S1', 'PIX TRANSF Pedro Paulo Reis Cu 20/03') +
              trn('20260323', '-50.00', 'S2', 'PIX TRANSF Pedro Paulo Reis Cunha (Open Finance) 23/03') +
              trn('20260324', '-60.00', 'S3', 'PIX TRANSF Pedro Paulo Pereira C 24/03') +
              trn('20260325', '-300.00', 'S4', 'PIX TRANSF ZEZINHO 25/03') +
              trn('20260326', '-90.00', 'S5', 'PIX TRANSF ZEZINHO 26/03'),
          ),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await upload(
          acctB,
          ofx(
            '22222',
            trn('20260320', '700.00', 'T1', 'PIX TRANSF PEDRO P 20/03') +
              trn('20260325', '300.00', 'T2', 'PIX TRANSF ZEZINHO 25/03') +
              trn('20260326', '90.00', 'T3', 'PIX TRANSF ZEZINHO 26/03'),
          ),
        )
      ).status,
    ).toBe(201);
    const list = await transfers();
    const pair = list.confirmed.find((c) => c.out.description.includes('Reis Cu 20/03'))!;
    expect(pair.matchedBy).toBe('rule');
    for (const id of [pair.out.id, pair.in.id]) expect((await detail(id)).treatment).toBe('transfer');
    // Sem a outra perna importada continua sendo para você mesmo; nome parecido de outra pessoa, não.
    expect((await txBy('PIX TRANSF Pedro Paulo Reis Cunha (Open')).treatment).toBe('transfer');
    expect((await txBy('PIX TRANSF Pedro Paulo Pereira')).treatment).not.toBe('transfer');
  });

  it('"Confirmar todas" confirma as sugestões e pula as que mudaram', async () => {
    const sug = (await transfers()).suggested.filter((s) => s.out.description.includes('ZEZINHO'));
    expect(sug).toHaveLength(2);
    const res = await call('POST', '/api/transfers/confirm-bulk', {
      items: [
        { id: sug[0]!.id, version: sug[0]!.version },
        { id: sug[1]!.id, version: 999 },
      ],
    });
    expect(res.body).toEqual({ confirmed: 1, skipped: 1 });
    expect((await detail(sug[0]!.out.id)).treatment).toBe('transfer');
    expect((await detail(sug[1]!.out.id)).treatment).not.toBe('transfer');
  });

  it('nome cadastrado com inicial reconhece o nome por extenso do outro banco', async () => {
    const people = (await call('GET', '/api/people')).body as { id: string; name: string; version: number }[];
    const me = people.find((p) => p.name === 'Pedro Paulo Reis Cunha')!;
    expect(
      (await call('PATCH', `/api/people/${me.id}`, { version: me.version, name: 'Pedro Paulo R Cunha' }))
        .status,
    ).toBe(200);
    expect(
      (await upload(acctA, ofx('11111', trn('20260527', '-33163.56', 'U1', 'PIX TRANSF PEDRO P27 05'))))
        .status,
    ).toBe(201);
    expect(
      (
        await upload(
          acctB,
          ofx(
            '22222',
            trn(
              '20260527',
              '33163.56',
              'V1',
              'Transferência recebida pelo Pix - PEDRO PAULO REIS CUNHA - •••.123.456-•• - ITAÚ UNIBANCO S.A.',
            ) +
              trn(
                '20260528',
                '-80.00',
                'V2',
                'Transferência enviada pelo Pix - PEDRO PAULO PEREIRA CUNHA - •••.654.321-•• - BANCO X',
              ),
          ),
        )
      ).status,
    ).toBe(201);
    const pair = (await transfers()).confirmed.find((c) => c.out.description.includes('PEDRO P27'))!;
    expect(pair.matchedBy).toBe('rule');
    for (const id of [pair.out.id, pair.in.id]) expect((await detail(id)).treatment).toBe('transfer');
    expect((await txBy('Transferência enviada pelo Pix - PEDRO PAULO PEREIRA')).treatment).not.toBe(
      'transfer',
    );
  });

  it('nome do titular cortado pelo banco nas duas pernas: par único confirmado sem perguntar', async () => {
    expect(
      (
        await upload(
          acctA,
          ofx(
            '11111',
            trn('20260604', '-1234.56', 'W1', 'PIX TRANSF PEDRO P04 06') +
              trn('20260605', '-77.00', 'W2', 'PIX TRANSF PEDRO X05 06'),
          ),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await upload(
          acctB,
          ofx(
            '22222',
            trn('20260604', '1234.56', 'X1', 'PIX TRANSF PEDRO P04 06') +
              trn('20260605', '77.00', 'X2', 'PIX TRANSF PEDRO X05 06'),
          ),
        )
      ).status,
    ).toBe(201);
    const list = await transfers();
    const pair = list.confirmed.find((c) => c.out.amountCents === 123456)!;
    expect(pair.matchedBy).toBe('rule');
    for (const id of [pair.out.id, pair.in.id]) {
      expect((await detail(id)).treatment).toBe('transfer');
      expect((await reviews()).items.some((i) => i.transaction?.id === id)).toBe(false);
    }
    // "PEDRO X" não é começo do nome do titular: fica só sugerido.
    expect(list.suggested.some((s) => s.out.description.includes('PEDRO X05'))).toBe(true);
  });
});
