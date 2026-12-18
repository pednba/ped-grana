import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type ImportBatchInfo,
  type ImportSummary,
  type ReviewList,
  type StatementInfo,
} from '@ped/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let accountId: string;
let cardId: string;

const HEAD = [
  '',
  'Data',
  'Lançamento',
  'Parcelamento',
  'Valor',
  '',
  'Titularidade',
  'Nome',
  'Tipo do cartão',
  'Número do cartão',
];
type Row = (string | number | null)[];
const line = (
  date: string,
  desc: string,
  value: number,
  x: { parcela?: string; adic?: boolean; final?: string } = {},
): Row => [
  null,
  serial(date),
  desc,
  x.parcela ?? null,
  value,
  null,
  x.adic ? 'Adicional' : 'Titular',
  x.adic ? 'ANA SOUZA' : 'PEDRO',
  'Físico',
  `****${x.final ?? '1234'}`,
];
function fatura(month: string, due: string, total: number, lines: Row[], last4 = '1234') {
  const rows: Record<number, Row> = {
    8: [null, `Fatura Paga - ${month}`],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, `Itau Uniclass Black - final ${last4}`, null, null, null, null, total, null, serial(due)],
    14: HEAD,
  };
  lines.forEach((l, i) => (rows[15 + i] = l));
  return makeXlsx(rows);
}
const MARCO = fatura('Março/2026', '2026-03-05', 152.28, [
  line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', 100, { parcela: 'Parcela 2 de 5' }),
  line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-02-05', 'Drogaria', 12.38, { adic: true, final: '7777' }),
  line('2026-02-03', 'Pagamento Efetuado', -900),
]);
const ABRIL = fatura('Abril/2026', '2026-04-05', 100, [
  line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', 100, { parcela: 'Parcela 3 de 5' }),
  line('2026-03-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-03-02', 'Netflix.comsao Paulobra', -39.9),
  line('2026-03-05', 'Pagamento Efetuado', -1000),
]);

const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const ofx = (start: string, end: string, bal: string, body: string) =>
  new TextEncoder().encode(
    `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>99999\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>${start}000000[-03:EST]\r\n<DTEND>${end}000000[-03:EST]\r\n${body}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>${bal}\r\n<DTASOF>${end}000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
  );
// Saldo de abertura 1000,00 em 28/02: +3000 −12,50 −1000 = 2987,50.
const OFX1 = ofx(
  '20260301',
  '20260310',
  '2987.50',
  trn('20260302', '3000.00', 'F1', 'REMUNERACAO SALARIO') +
    trn('20260303', '-12.50', 'F2', 'PIX QRS PADARIA 03/03') +
    trn('20260305', '-1000.00', 'F3', 'FATURA PAGA Itau Uniclas'),
);
// Sobrepõe o anterior (F3 repetido) e traz um lançamento novo: 2987,50 − 50 = 2937,50.
const OFX2 = ofx(
  '20260305',
  '20260315',
  '2937.50',
  trn('20260305', '-1000.00', 'F3', 'FATURA PAGA Itau Uniclas') +
    trn('20260312', '-50.00', 'F4', 'PIX TRANSF FULANO 12/03'),
);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-imp-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holder = await call('POST', '/api/people', { name: 'Pedro', role: 'holder' });
  await call('POST', '/api/people', { name: 'Ana Souza', role: 'dependent' });
  accountId = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holder.body.id,
      openingBalanceCents: 100000,
      openingBalanceDate: '2026-02-28',
    })
  ).body.id;
  cardId = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holder.body.id,
      paymentAccountId: accountId,
    })
  ).body.id;
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.json() };
}
async function upload(url: string, bytes: Uint8Array, name = 'arquivo.xlsx') {
  const res = await app.inject({
    method: 'POST',
    url,
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: encodeURIComponent(name),
    },
  });
  return { status: res.statusCode, body: res.json() as ImportSummary & { error?: string } };
}
const statements = async () => (await call('GET', '/api/statements')).body as StatementInfo[];
const history = async () => (await call('GET', '/api/imports')).body as ImportBatchInfo[];

describe('importação de fatura', () => {
  it('pré-visualiza sem gravar nada', async () => {
    const { status, body } = await upload('/api/imports/preview', MARCO, 'fatura março.xlsx');
    expect(status).toBe(200);
    expect(body).toMatchObject({
      committed: false,
      format: 'itau-card-xlsx',
      fileName: 'fatura março.xlsx',
      duplicateOf: null,
      card: { id: cardId, referenceMonth: '2026-03', status: 'paid' },
      totals: { bankCents: 15228, computedCents: 15228, integrity: 'ok' },
      counts: { lines: 4, new: 4, known: 0 },
      newPlastics: [{ last4: '7777', kind: 'additional' }],
    });
    expect(body.lines.find((l) => l.description === 'Drogaria')).toMatchObject({ person: 'Ana Souza' });
    expect(await statements()).toEqual([]);
    expect(await history()).toEqual([]);
  });

  it('recusa arquivo ilegível, vazio ou de cartão não cadastrado', async () => {
    expect((await upload('/api/imports/preview', new TextEncoder().encode('oi'))).status).toBe(422);
    expect((await upload('/api/imports/preview', new Uint8Array())).status).toBe(400);
    const other = fatura('Março/2026', '2026-03-05', 1, [line('2026-02-01', 'X', 1)], '4321');
    const r = await upload('/api/imports/preview', other);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatch(/4321/);
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/imports/preview',
      payload: Buffer.from(MARCO),
      headers: { cookie, 'content-type': 'application/octet-stream' },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('confirma, recusa o mesmo arquivo e encadeia a fatura seguinte', async () => {
    const r1 = await upload('/api/imports', MARCO);
    expect(r1.status).toBe(201);
    expect(r1.body.reviews).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'unknown_plastic' })]),
    );
    expect((await upload('/api/imports', MARCO)).status).toBe(409);
    expect((await upload('/api/imports/preview', MARCO)).body.duplicateOf?.batchId).toBe(r1.body.batchId);

    const r2 = await upload('/api/imports', ABRIL);
    expect(r2.status).toBe(201);
    expect(r2.body.totals).toMatchObject({ bankCents: 10000, computedCents: 10000, integrity: 'ok' });
    const parcela = r2.body.lines.find((l) => l.installment === '3/5');
    expect(parcela?.status).toBe('new');
    const estorno = r2.body.lines.find((l) => l.amountCents === -3990);
    expect(estorno).toMatchObject({ review: null });
    expect(estorno?.link).toBeTruthy();

    const sts = await statements();
    expect(sts.map((s) => [s.referenceMonth, s.integrity, s.bankTotalCents, s.computedTotalCents])).toEqual([
      ['2026-04', 'ok', 10000, 10000],
      ['2026-03', 'ok', 15228, 15228],
    ]);
  });

  it('compra no adicional segue o dono do plástico: Dependente, Terceiro e, sem dono, Terceiro', async () => {
    const drogaria = async () => {
      const page = (await call('GET', '/api/transactions?limit=200&q=drogaria&others=1')).body as {
        items: { id: string; treatment: string; personId: string | null }[];
      };
      return page.items[0]!;
    };
    const people = (await call('GET', '/api/people')).body as { id: string; name: string; version: number }[];
    const ana = people.find((p) => p.name === 'Ana Souza')!;
    expect(await drogaria()).toMatchObject({ treatment: 'dependent', personId: ana.id });

    expect(
      (await call('PATCH', `/api/people/${ana.id}`, { version: ana.version, role: 'third_party' })).status,
    ).toBe(200);
    expect((await drogaria()).treatment).toBe('third_party');

    const cards = (await call('GET', '/api/cards')).body as {
      id: string;
      plastics: { id: string; last4: string; version: number }[];
    }[];
    const adic = cards.find((c) => c.id === cardId)!.plastics.find((p) => p.last4 === '7777')!;
    const anaNow = ((await call('GET', '/api/people')).body as { id: string; version: number }[]).find(
      (p) => p.id === ana.id,
    )!;
    await call('PATCH', `/api/people/${ana.id}`, { version: anaNow.version, role: 'holder' });
    expect((await drogaria()).treatment).toBe('personal');
    await call('PATCH', `/api/plastics/${adic.id}`, { version: adic.version, personId: null });
    expect((await drogaria()).treatment).toBe('third_party');
  });
});

describe('importação do extrato OFX', () => {
  it('pede a conta antes de gravar e depois a reconhece sozinha', async () => {
    const p = await upload('/api/imports/preview', OFX1, 'extrato.ofx');
    expect(p.body.account).toMatchObject({ needsChoice: true, id: null });
    expect(p.body.account?.candidates.map((c) => c.id)).toContain(accountId);
    expect(p.body.lines.map((l) => l.kind)).toEqual(['salary', 'pix_out', 'card_payment']);
    expect((await upload('/api/imports', OFX1)).status).toBe(422);

    const c = await upload(`/api/imports?accountId=${accountId}`, OFX1);
    expect(c.status).toBe(201);
    expect(c.body.balance).toMatchObject({ status: 'ok', previousCents: 100000, ledgerCents: 298750 });
    expect(c.body.lines.find((l) => l.kind === 'card_payment')?.link).toMatch(/conciliado/);

    const c2 = await upload('/api/imports', OFX2);
    expect(c2.status).toBe(201);
    expect(c2.body.account).toMatchObject({ id: accountId, needsChoice: false });
    expect(c2.body.counts).toMatchObject({ lines: 2, new: 1, known: 1 });
    expect(c2.body.balance).toMatchObject({ status: 'ok', previousCents: 298750, expectedCents: 293750 });

    // Extrato de outra conta bancária: a conta já ligada aparece marcada e, escolhida, troca de vínculo.
    const other = new TextEncoder().encode(
      new TextDecoder().decode(OFX2).replace('<ACCTID>99999', '<ACCTID>7777777777'),
    );
    const p2 = await upload('/api/imports/preview', other, 'outro.ofx');
    expect(p2.body.account?.candidates.find((c) => c.id === accountId)).toMatchObject({ linked: true });
    const c3 = await upload(`/api/imports/preview?accountId=${accountId}`, other, 'outro.ofx');
    expect(c3.status).toBe(200);
    expect(c3.body.account).toMatchObject({ id: accountId, needsChoice: false });
  });

  it('lançamento do mesmo dia do extrato anterior, feito depois dele, entra na conferência do saldo', async () => {
    // O extrato anterior (OFX2) tem saldo de 15/03; um Pix da tarde do mesmo dia só aparece no extrato seguinte.
    const OFX3 = ofx(
      '20260305',
      '20260316',
      '2930.50',
      trn('20260312', '-50.00', 'F4', 'PIX TRANSF FULANO 12/03') +
        trn('20260315', '-7.00', 'F5', 'PIX QRS CICRANO TESTE 15/03'),
    );
    const r = await upload('/api/imports', OFX3);
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ new: 1, known: 1 });
    expect(r.body.balance).toMatchObject({ status: 'ok', previousCents: 293750, expectedCents: 293050 });
  });

  it('FITID conhecido com conteúdo diferente vai para revisão, sem sobrescrever', async () => {
    const changed = ofx(
      '20260305',
      '20260305',
      '0',
      trn('20260305', '-1001.00', 'F3', 'FATURA PAGA Itau Uniclas'),
    );
    const r = await upload('/api/imports', changed);
    expect(r.status).toBe(201);
    expect(r.body.counts).toMatchObject({ changed: 1, new: 0 });
    expect(r.body.reviews).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'content_changed' })]),
    );
    // Na fila, o item mostra o lançamento já importado e a versão nova do banco.
    const q = await call('GET', '/api/reviews?reason=content_changed');
    const item = (q.body as ReviewList).items[0]!;
    expect(item.transaction).toMatchObject({ description: expect.stringMatching(/FATURA PAGA/) });
    expect(item.detail).toMatchObject({ now: { date: '2026-03-05', amountCents: -100100 } });
    expect((item.detail as { before: { amountCents: number } }).before.amountCents).not.toBe(-100100);
  });
});

describe('desfazer', () => {
  it('só a importação mais recente de cada alvo, e libera o arquivo para nova importação', async () => {
    const h = await history();
    // Extrato: só o lote mais recente da conta pode ser desfeito.
    const ofxs = h.filter((b) => b.parser === 'ofx');
    expect(ofxs.map((b) => [b.target, b.undoable])).toEqual([
      ['Conta corrente', true],
      ['Conta corrente', false],
      ['Conta corrente', false],
      ['Conta corrente', false],
    ]);
    expect(
      (await call('POST', `/api/imports/${ofxs[2]!.id}/undo`, { version: ofxs[2]!.version })).status,
    ).toBe(409);

    const [abril] = h.filter((b) => b.parser === 'itau-card-xlsx');
    expect(abril!.undoable).toBe(true);
    expect(
      (await call('POST', `/api/imports/${abril!.id}/undo`, { version: abril!.version + 1 })).status,
    ).toBe(409);
    expect((await call('POST', `/api/imports/${abril!.id}/undo`, { version: abril!.version })).status).toBe(
      200,
    );

    const sts = await statements();
    expect(sts.find((s) => s.referenceMonth === '2026-04')).toMatchObject({
      transactions: 0,
      computedTotalCents: 0,
    });
    expect((await history()).find((b) => b.id === abril!.id)?.status).toBe('rolled_back');
    // O mesmo arquivo pode voltar, e as linhas aparecem como novas.
    const again = await upload('/api/imports', ABRIL);
    expect(again.status).toBe(201);
    expect(again.body.counts).toMatchObject({ new: 4, known: 0 });
  });

  it('linha de importação desfeita que volta com outro texto entra como lançamento (não só "conteúdo mudou")', async () => {
    const acc = (
      await call('POST', '/api/accounts', {
        institutionName: 'Banco Teste',
        name: 'Conta reserva',
        kind: 'checking',
      })
    ).body.id as string;
    const file = (memo: string) =>
      new TextEncoder().encode(
        new TextDecoder()
          .decode(ofx('20260310', '20260310', '0', trn('20260310', '4658.02', 'R1', memo)))
          .replace('<ACCTID>99999', '<ACCTID>5555'),
      );
    const first = await upload(`/api/imports?accountId=${acc}`, file('PIX RECEBIDO FULANO'), 'a.ofx');
    expect(first.body.counts).toMatchObject({ new: 1 });
    const batch = (await history()).find((b) => b.id === first.body.batchId)!;
    expect((await call('POST', `/api/imports/${batch.id}/undo`, { version: batch.version })).status).toBe(
      200,
    );

    const v2 = file('PIX RECEBIDO FULANO BELTRANO');
    const again = await upload(`/api/imports?accountId=${acc}`, v2, 'b.ofx');
    expect(again.body.counts).toMatchObject({ new: 1, changed: 0 });
    const found = (await call('GET', '/api/transactions?q=4658,02')).body as {
      items: { description: string }[];
    };
    expect(found.items.map((i) => i.description)).toEqual(['PIX RECEBIDO FULANO BELTRANO']);
    // Outro arquivo com a mesma linha (só o saldo do arquivo muda) não duplica.
    const v3 = new TextEncoder().encode(new TextDecoder().decode(v2).replace('<BALAMT>0', '<BALAMT>4658.02'));
    expect((await upload(`/api/imports?accountId=${acc}`, v3, 'c.ofx')).body.counts).toMatchObject({
      new: 0,
      known: 1,
    });
  });
});
