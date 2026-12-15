import { makeXlsx, serial } from '@ped/importers/testing';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  type CategoryTree,
  type Dashboard,
  type InstallmentPlans,
  type NotificationList,
  type TxPage,
} from '@ped/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './server';

let app: FastifyInstance;
let cookie: string;
let dir: string;
let cardId: string;
let accountId: string;

type Row = (string | number | null)[];
const line = (
  date: string,
  desc: string,
  value: number,
  x: { parcela?: string; adic?: boolean } = {},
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
  x.adic ? '****7777' : '****1234',
];
function fatura(head: string, due: string, total: number, lines: Row[]) {
  const rows: Record<number, Row> = {
    8: [null, head],
    9: [null, 'Cartão', null, null, null, null, 'Valor', null, 'Vencimento'],
    10: [null, 'Itau Uniclass Black - final 1234', null, null, null, null, total, null, serial(due)],
    14: [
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
    ],
  };
  lines.forEach((l, i) => (rows[15 + i] = l));
  return makeXlsx(rows);
}
const MARCO = fatura('Fatura Paga - Março/2026', '2026-03-05', 157.28, [
  line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', 100, { parcela: 'Parcela 2 de 5' }),
  line('2026-02-01', 'Netflix.comsao Paulobra', 39.9),
  line('2026-02-05', 'Drogaria', 12.38, { adic: true }),
  line('2026-02-20', 'Juros De Mora', 5),
  line('2026-02-03', 'Pagamento Efetuado', -900),
]);
const ABRIL = fatura('Fatura Aberta - Abril/2026', '2026-04-05', 139.9, [
  line('2026-01-10', 'Loja Parcelada        Rio De Janeir Br', 100, { parcela: 'Parcela 3 de 5' }),
  line('2026-03-01', 'Netflix.comsao Paulobra', 39.9),
]);
const trn = (date: string, amt: string, fit: string, memo: string) =>
  `<STMTTRN>\r\n<TRNTYPE>OTHER\r\n<DTPOSTED>${date}000000[-03:EST]\r\n<TRNAMT>${amt}\r\n<FITID>${fit}\r\n<MEMO>${memo}\r\n</STMTTRN>\r\n`;
const OFX = new TextEncoder().encode(
  `OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nCHARSET:1252\r\n\r\n<OFX>\r\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\r\n<CURDEF>BRL\r\n<BANKACCTFROM>\r\n<BANKID>0341\r\n<BRANCHID>0001\r\n<ACCTID>99999\r\n<ACCTTYPE>CHECKING\r\n</BANKACCTFROM>\r\n<BANKTRANLIST>\r\n<DTSTART>20260301000000[-03:EST]\r\n<DTEND>20260331000000[-03:EST]\r\n${trn('20260305', '5000.00', 'F1', 'REMUNERACAO SALARIO')}${trn('20260310', '-800.00', 'F2', 'PAG BOLETO CONDOMINIO')}</BANKTRANLIST>\r\n<LEDGERBAL>\r\n<BALAMT>1000.00\r\n<DTASOF>20260331000000[-03:EST]\r\n</LEDGERBAL>\r\n</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
);

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({ method, url, payload, headers: { [CSRF_HEADER]: '1', cookie } });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
async function upload(bytes: Uint8Array, name: string, qs = '') {
  const res = await app.inject({
    method: 'POST',
    url: `/api/imports${qs}`,
    payload: Buffer.from(bytes),
    headers: {
      [CSRF_HEADER]: '1',
      cookie,
      'content-type': 'application/octet-stream',
      [FILE_NAME_HEADER]: name,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
}
const dash = async (qs: string) => {
  const r = await call('GET', `/api/dashboard?${qs}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Dashboard;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ped-dash-'));
  app = await buildServer({ dataDir: dir });
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { password: 'senha-forte-123' },
    headers: { [CSRF_HEADER]: '1' },
  });
  cookie = `ped_session=${res.cookies.find((c) => c.name === 'ped_session')!.value}`;
  const holderId = (await call('POST', '/api/people', { name: 'Pedro', role: 'holder' })).body.id;
  await call('POST', '/api/people', { name: 'Ana Souza', role: 'dependent' });
  accountId = (
    await call('POST', '/api/accounts', {
      institutionName: 'Itaú',
      name: 'Conta corrente',
      kind: 'checking',
      ownerPersonId: holderId,
    })
  ).body.id;
  cardId = (
    await call('POST', '/api/cards', {
      institutionName: 'Itaú',
      name: 'Itau Uniclass Black',
      last4Main: '1234',
      dueDay: 5,
      closingDaysBeforeDue: 7,
      holderPersonId: holderId,
    })
  ).body.id;
  await upload(MARCO, 'marco.xlsx');
  await upload(ABRIL, 'abril.xlsx');
  await upload(OFX, 'conta.ofx', `?accountId=${accountId}`);
});
afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/dashboard', () => {
  it('despesas do mês por competência: titular, todos e o período anterior', async () => {
    const fev = await dash('from=2026-02&to=2026-02');
    expect(fev.spending).toEqual({
      totalCents: 14_490,
      cardCents: 14_490,
      dependentCents: 0,
      accountCents: 0,
    });
    const todos = await dash('from=2026-02&to=2026-02&person=all');
    expect(todos.spending.totalCents).toBe(15_728);
    expect(todos.spending.dependentCents).toBe(1_238);
    expect((await dash('from=2026-02&to=2026-02&person=dependent')).spending.totalCents).toBe(1_238);

    const mar = await dash('from=2026-03&to=2026-03');
    expect(mar.spending).toMatchObject({ totalCents: 93_990, cardCents: 13_990, accountCents: 80_000 });
    expect(mar.previousSpendingCents).toBe(14_490);
    expect(mar.incomeCents).toBe(500_000);
    expect(mar.balances).toEqual([
      {
        accountId,
        name: 'Conta corrente',
        institution: 'Itaú',
        investment: false,
        counted: true,
        balanceCents: 100_000,
        asOfDate: '2026-03-31',
        source: 'statement',
        adjustment: null,
      },
    ]);
    expect(mar.evolution).toHaveLength(12);
    expect(mar.evolution.at(-1)).toEqual({ month: '2026-03', spendingCents: 93_990 });
    expect(mar.evolution.at(-2)).toEqual({ month: '2026-02', spendingCents: 14_490 });
    expect(mar.byOrigin.map((o) => [o.kind, o.cents])).toEqual([
      ['account', 80_000],
      ['card', 13_990],
    ]);
  });

  it('saldo de um mês anterior ao extrato: volta desfazendo os lançamentos', async () => {
    const fev = await dash(`from=2026-02&to=2026-02&accountIds=${accountId}`);
    // 1.000,00 em 31/03 − salário de 5.000,00 + boleto de 800,00
    expect(fev.balances).toEqual([
      {
        accountId,
        name: 'Conta corrente',
        institution: 'Itaú',
        investment: false,
        counted: true,
        balanceCents: -320_000,
        asOfDate: '2026-02-28',
        source: 'statement',
        adjustment: null,
      },
    ]);
    expect(fev.balanceTotalCents).toBe(-320_000);
  });

  it('no dia do saldo do extrato, o que ainda não está em extrato (Pix capturado depois) também conta', async () => {
    const id = (
      await call('POST', '/api/transactions', {
        date: '2026-03-31',
        description: 'PIX recebido da outra conta',
        amountCents: 10_000,
        direction: 'credit',
        accountId,
        treatment: 'transfer',
      })
    ).body.id as string;
    const mar = await dash(`from=2026-03&to=2026-03&accountIds=${accountId}`);
    expect(mar.balances[0]).toMatchObject({
      balanceCents: 110_000,
      asOfDate: '2026-03-31',
      source: 'statement',
    });
    const v = (await call('GET', `/api/transactions/${id}`)).body.version as number;
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/transactions/${id}`,
          payload: { version: v },
          headers: { [CSRF_HEADER]: '1', cookie },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('pelo mês da fatura e filtrando só o cartão', async () => {
    const d = await dash(`from=2026-03&to=2026-03&view=statement&cardIds=${cardId}`);
    expect(d.spending).toMatchObject({ totalCents: 14_490, accountCents: 0 });
    expect(d.balances).toEqual([]);
    expect(d.incomeCents).toBe(0);
  });

  it('cartão: última fatura paga, previsão da aberta, futuras faturas e encargos', async () => {
    const d = await dash('from=2026-03&to=2026-03');
    const c = d.cards.find((x) => x.cardId === cardId)!;
    expect(c.lastClosed).toMatchObject({
      referenceMonth: '2026-03',
      totalCents: 15_728,
      holderCents: 14_490,
      dependentCents: 1_238,
      chargesCents: 500,
    });
    expect(c.open).toMatchObject({
      referenceMonth: '2026-04',
      postedCents: 13_990,
      installmentsCents: 10_000,
      estimateRemainingCents: 1_738,
      forecast: { totalCents: 15_728, holderCents: 14_490, dependentCents: 1_238 },
    });
    expect(d.future.slice(0, 4)).toEqual([
      { month: '2026-04', installmentsCents: 10_000, otherCents: 4_490 },
      { month: '2026-05', installmentsCents: 10_000, otherCents: 4_490 },
      { month: '2026-06', installmentsCents: 10_000, otherCents: 4_490 },
      { month: '2026-07', installmentsCents: 0, otherCents: 4_490 },
    ]);
    // As parcelas acabam dentro da janela de 6 meses: nada fica para depois.
    expect(d.futureInstallmentsAfterCents).toBe(0);
    expect(d.alerts.charges).toEqual([
      { cardId, cardName: 'Itau Uniclass Black', referenceMonth: '2026-03', cents: 500 },
    ]);
    expect(d.alerts.mismatches).toBe(0);
    // Futuras faturas pela pessoa do filtro: dependente só com os gastos do dependente; todos soma os dois.
    const dep = await dash('from=2026-03&to=2026-03&person=dependent');
    const all = await dash('from=2026-03&to=2026-03&person=all');
    expect(dep.future[1]).toEqual({ month: '2026-05', installmentsCents: 0, otherCents: 1_238 });
    expect(all.future[1]).toEqual({ month: '2026-05', installmentsCents: 10_000, otherCents: 5_728 });
  });

  it('o que é de terceiro sai da parte do titular e dos gastos; o total do banco continua', async () => {
    const before = (await dash('from=2026-03&to=2026-03')).cards.find((x) => x.cardId === cardId)!;
    const items = (await call('GET', `/api/transactions?statementId=${before.lastClosed!.statementId}`)).body
      .items as { id: string; version: number; kind: string; treatment: string; amountCents: number }[];
    const tx = items.find((i) => i.kind === 'purchase' && i.treatment === 'personal')!;
    const patch = async (treatment: string, version: number) =>
      (await call('PATCH', `/api/transactions/${tx.id}`, { version, treatment })).body.version as number;
    const v = await patch('third_party', tx.version);
    const d = await dash('from=2026-03&to=2026-03');
    const c = d.cards.find((x) => x.cardId === cardId)!;
    expect(c.lastClosed).toMatchObject({
      totalCents: 15_728,
      holderCents: 14_490 - tx.amountCents,
      dependentCents: 1_238,
      othersCents: tx.amountCents,
    });
    // Os gastos (competência de fevereiro) deixam de contar o lançamento, mesmo em "todos".
    expect((await dash('from=2026-02&to=2026-02&person=all')).spending.totalCents).toBe(
      15_728 - tx.amountCents,
    );
    // A lista de Transações também esconde por padrão e mostra com others=1.
    const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((i) => i.id);
    expect(ids(await call('GET', `/api/transactions?cardIds=${cardId}&limit=200`))).not.toContain(tx.id);
    expect(ids(await call('GET', `/api/transactions?cardIds=${cardId}&limit=200&others=1`))).toContain(tx.id);
    await patch('personal', v);
  });

  it('filtro de categoria vale para destaque e lista as subcategorias', async () => {
    const tree = (await call('GET', '/api/categories')).body as CategoryTree[];
    const parent = tree.find((c) => c.children.length)!;
    const sub = parent.children[0]!;
    const page = (await call('GET', '/api/transactions?limit=200&q=netflix')).body as TxPage;
    const tx = page.items[0]!;
    const r = await call('POST', `/api/transactions/${tx.id}/category`, {
      version: tx.version,
      categoryId: sub.id,
      scope: 'one',
    });
    expect(r.status).toBe(200);
    // Os outros do mesmo nome aprendem pelo histórico.
    const after = (await call('GET', '/api/transactions?limit=200&q=netflix')).body as TxPage;
    for (const i of after.items) expect(i.categoryId).toBe(sub.id);
    const all = await dash('from=2026-03&to=2026-03');
    expect(all.byCategory).toContainEqual({ id: parent.id, name: parent.name, cents: 3_990 });
    const f = await dash(`from=2026-03&to=2026-03&categoryIds=${parent.id}`);
    expect(f.spending.totalCents).toBe(3_990);
    expect(f.byCategory).toEqual([{ id: sub.id, name: sub.name, cents: 3_990 }]);
    expect(f.incomeCents).toBe(500_000);
  });

  it('compras parceladas em curso, com filtro por cartão', async () => {
    const r = (await call('GET', `/api/installments?cardIds=${cardId}`)).body as InstallmentPlans;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      cardId,
      total: 5,
      lastNumber: 3,
      remaining: 2,
      installmentCents: 10_000,
      remainingCents: 20_000,
      totalCents: 50_000,
      nextMonth: '2026-05',
      lastMonth: '2026-06',
      dependent: false,
    });
    expect(r.totalRemainingCents).toBe(20_000);
    // O lançamento aberto pela lista é a parcela 3.
    const tx = (await call('GET', `/api/transactions/${r.items[0]!.txId}`)).body as { installment: string };
    expect(tx.installment).toMatch(/^3/);
    const none = (await call('GET', '/api/installments?cardIds=outro')).body as InstallmentPlans;
    expect(none.items).toEqual([]);
  });

  it('saldo pelos lançamentos, zerar para acertar contas e desfazer o acerto', async () => {
    const ana = (
      await call('POST', '/api/accounts', { institutionName: 'Nubank', name: 'Conta Ana', kind: 'checking' })
    ).body.id as string;
    const manual = (date: string, cents: number, direction: 'debit' | 'credit') =>
      call('POST', '/api/transactions', {
        date,
        description: `mov ${date}`,
        amountCents: cents,
        direction,
        accountId: ana,
        treatment: 'transfer',
      });
    await manual('2026-05-02', 30_000, 'credit');
    await manual('2026-05-05', 10_000, 'debit');
    const bal = async () => (await dash(`from=2026-05&to=2026-05&accountIds=${ana}`)).balances[0]!;
    expect(await bal()).toMatchObject({ balanceCents: 20_000, asOfDate: '2026-05-05', source: 'movements' });

    expect((await call('POST', `/api/accounts/${ana}/balance`, { date: '2099-01-01' })).status).toBe(400);
    const adj = await call('POST', `/api/accounts/${ana}/balance`, { date: '2026-05-05' });
    expect(adj.status).toBe(201);
    await manual('2026-05-06', 5_000, 'debit');
    expect(await bal()).toMatchObject({
      balanceCents: -5_000,
      source: 'adjustment',
      adjustment: { id: adj.body.id, date: '2026-05-05' },
    });
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/accounts/${ana}/balance/${adj.body.id}`,
      headers: { [CSRF_HEADER]: '1', cookie },
    });
    expect(del.statusCode).toBe(200);
    expect(await bal()).toMatchObject({ balanceCents: 15_000, source: 'movements', adjustment: null });
  });

  it('conta de investimento não entra em receitas e despesas; evolução com janela própria', async () => {
    const inv = (
      await call('POST', '/api/accounts', { institutionName: 'Itaú', name: 'CDB', kind: 'investment' })
    ).body.id as string;
    const mov = (description: string, cents: number, direction: 'debit' | 'credit', treatment?: string) =>
      call('POST', '/api/transactions', {
        date: '2026-07-10',
        description,
        amountCents: cents,
        direction,
        accountId: inv,
        ...(treatment ? { treatment } : {}),
      });
    await mov('RENDIMENTO', 1_234, 'credit', 'income');
    await mov('IR', 300, 'debit', 'personal');
    const d = await dash(`from=2026-07&to=2026-07&accountIds=${inv}`);
    expect(d.incomeCents).toBe(0);
    expect(d.spending.totalCents).toBe(0);
    expect(d.balances[0]).toMatchObject({ balanceCents: 934, source: 'movements' });
    // A lista filtra pelo mesmo tratamento efetivo: o "Pessoal" da conta de investimento não aparece.
    const list = (q: string) =>
      call('GET', `/api/transactions?from=2026-07-01&to=2026-07-31&accountIds=${inv}${q}`);
    expect((await list('&treatments=personal')).body.items).toHaveLength(0);
    expect((await list('&treatments=investment')).body.items).toHaveLength(2);

    const e = await dash('from=2026-07&to=2026-07&evolutionTo=2026-12');
    expect(e.evolution.map((m) => m.month)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
  });

  it('conta fora do Início: some dos indicadores e do saldo, mas aparece quando filtrada', async () => {
    const hide = async (showOnHome: boolean) => {
      const acc = ((await call('GET', '/api/accounts')).body as { id: string; version: number }[]).find(
        (a) => a.id === accountId,
      )!;
      const r = await call('PATCH', `/api/accounts/${accountId}`, { showOnHome, version: acc.version });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    const before = await dash('from=2026-03&to=2026-03');
    expect(before.incomeCents).toBe(500_000);
    await hide(false);
    const hidden = await dash('from=2026-03&to=2026-03');
    expect(hidden.incomeCents).toBe(0);
    // Continua na lista do saldo expandido, mas fora das somas.
    const row = hidden.balances.find((b) => b.accountId === accountId)!;
    expect(row.counted).toBe(false);
    const own = before.balances.find((b) => b.accountId === accountId)!.balanceCents ?? 0;
    expect(hidden.balanceTotalCents).toBe(before.balanceTotalCents - own);
    const picked = await dash(`from=2026-03&to=2026-03&accountIds=${accountId}`);
    expect(picked.incomeCents).toBe(500_000);
    expect(picked.balances.map((b) => [b.accountId, b.counted])).toEqual([[accountId, true]]);
    await hide(true);
  });

  it('mês futuro: previsão com cartões, recorrente da conta e evolução estimada', async () => {
    const now = new Date();
    const ym = (add: number) => {
      const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() + add, 1));
      return d.toISOString().slice(0, 7);
    };
    const next = ym(1);
    // Marca a saída de R$ 800 da conta (março) como recorrente mensal.
    const list = (await call('GET', `/api/transactions?accountIds=${accountId}&direction=debit`)).body as {
      items: { id: string; amountCents: number }[];
    };
    const tx = list.items.find((i) => i.amountCents === 80_000)!;
    expect(
      (await call('POST', '/api/recurrences', { transactionId: tx.id, cadence: 'monthly' })).status,
    ).toBe(200);

    const d = await dash(`from=${next}&to=${next}`);
    expect(d.forecast?.months).toHaveLength(1);
    const f = d.forecast!.months[0]!;
    // Cartão: as parcelas já acabaram; fica a média dos demais gastos das faturas.
    expect(f).toMatchObject({
      month: next,
      installmentsCents: 0,
      recurringCents: 80_000,
    });
    expect(f.cardOtherCents).toBeGreaterThan(0);
    expect(f.totalCents).toBe(
      f.installmentsCents + f.cardOtherCents + f.recurringCents + f.accountOtherCents,
    );
    expect(d.forecast!.recurring).toEqual([
      expect.objectContaining({ name: expect.any(String), cents: 80_000, where: 'Conta corrente' }),
    ]);
    expect(d.forecast!.recurring[0]!.dates[0]!.startsWith(next)).toBe(true);
    expect(d.evolution.at(-1)).toEqual({ month: next, spendingCents: f.totalCents, estimated: true });
    expect(d.future).toHaveLength(6);
    // O mês atual e os passados não têm previsão; mais de 12 meses à frente, também não.
    expect((await dash(`from=${ym(0)}&to=${ym(0)}`)).forecast).toBeNull();
    expect((await dash(`from=${ym(13)}&to=${ym(13)}`)).forecast).toBeNull();
  });

  it('valida o período', async () => {
    expect((await call('GET', '/api/dashboard?from=2026-05&to=2026-03')).status).toBe(400);
    expect((await call('GET', '/api/dashboard?from=2026-13&to=2026-03')).status).toBe(400);
  });
});

describe('notificações do sino', () => {
  const list = async () => (await call('GET', '/api/notifications')).body as NotificationList;

  it('junta encargos, extrato parado e fatura que já fechou; marcar como lida', async () => {
    const before = await list();
    const kinds = before.items.map((i) => i.kind);
    expect(kinds).toContain('late_fee');
    const fee = before.items.find((i) => i.kind === 'late_fee')!;
    expect(fee.title).toBe('Encargos na fatura Mar/26 · Itau Uniclass Black');
    expect(fee.target).toEqual({ screen: 'bills', cardId });
    const acct = before.items.find((i) => i.key === `stale_import:accounts:${accountId}`)!;
    expect(acct.title).toBe('Extrato de Conta corrente desatualizado');
    expect(acct.detail).toMatch(/31\/03/);
    const card = before.items.find((i) => i.key === `stale_import:cards:${cardId}`)!;
    expect(card.title).toBe('Fatura Abr/26 · Itau Uniclass Black já fechou');
    // Os itens de encargos não aparecem também no grupo da revisão.
    expect(
      before.items.some(
        (i) => i.kind === 'review' && i.target.screen === 'review' && i.target.reason === 'late_fees',
      ),
    ).toBe(false);
    expect(before.unread).toBe(before.items.length);

    expect((await call('POST', '/api/notifications/read', { keys: [fee.key] })).body).toEqual({ marked: 1 });
    const mid = await list();
    expect(mid.unread).toBe(before.unread - 1);
    expect(mid.items.at(-1)!.key).toBe(fee.key);

    await call('POST', '/api/notifications/read', {});
    expect((await list()).unread).toBe(0);
  });

  it('assunto lido que muda volta a contar; o que não mudou continua lido', async () => {
    const pix = new TextDecoder()
      .decode(OFX)
      .replace(/<STMTTRN>[\s\S]*<\/STMTTRN>\r\n/, trn('20260320', '50.00', 'F3', 'PIX TRANSF FULANO 20/03'));
    await upload(new TextEncoder().encode(pix), 'conta-2.ofx', `?accountId=${accountId}`);
    const after = await list();
    const unread = after.items.filter((i) => !i.read).map((i) => i.key);
    expect(unread).toContain('review:review_reason:incoming_pix');
    // O saldo do extrato continua em 31/03: o aviso da conta não mudou e segue lido.
    expect(unread).not.toContain(`stale_import:accounts:${accountId}`);
    expect(unread).not.toContain(`stale_import:cards:${cardId}`);
    expect(after.items.find((i) => i.key === 'review:review_reason:incoming_pix')!.target).toEqual({
      screen: 'review',
      reason: 'incoming_pix',
    });
  });
});
