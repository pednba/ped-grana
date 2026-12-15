/**
 * Saldos de investimento lidos pelo robô (marco 3.4): a "Posição consolidada" do Itaú chega com uma linha por
 * aplicação; cada conta de investimento do app diz quais aplicações formam o seu saldo (`bank_products_json`).
 *
 * - A posição inteira fica em `bank_positions` (histórico, para acompanhar a evolução depois).
 * - Cada conta ligada ganha um saldo (`account_balances`) com a data de hoje e o lote `automation` da leitura:
 *   nada é apagado nem sobrescrito, e o lote diz de onde veio (auditoria com o ator `device:<id>`).
 * - Nos logs, só contagens: nenhum nome de aplicação nem valor.
 */
import { today as todayOf, ulid } from '@ped/core';
import { schema, withActor, type Db } from '@ped/db';
import type { InvestmentPositionResult, InvestmentPositionUpload, LatestBankPosition } from '@ped/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { HttpError } from './errors';
import { fold, POSITION_PARSER } from './imports/common';

const { accounts, accountBalances, bankPositions, importBatches, institutions } = schema;

/** Lista de aplicações gravada na conta (JSON `string[]`); qualquer coisa inválida vale como nenhuma. */
export function bankProductsOf(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const isItau = (i: { name: string; code: string | null }) =>
  i.code === '341' || fold(i.name).startsWith('itau');

/** Contas de investimento do Itaú ativas, com as aplicações ligadas. */
export function itauInvestmentAccounts(db: Db) {
  return db
    .select({ account: accounts, inst: institutions })
    .from(accounts)
    .innerJoin(institutions, eq(institutions.id, accounts.institutionId))
    .where(and(eq(accounts.kind, 'investment'), eq(accounts.active, true), isNull(accounts.deletedAt)))
    .all()
    .filter((r) => isItau(r.inst))
    .map((r) => ({ ...r.account, products: bankProductsOf(r.account.bankProductsJson) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Data (AAAA-MM-DD) da última posição lida, ou null. */
export function lastPositionDate(db: Db, institution = 'itau'): string | null {
  return (
    db
      .select({ d: bankPositions.asOfDate })
      .from(bankPositions)
      .where(eq(bankPositions.institution, institution))
      .orderBy(desc(bankPositions.asOfDate), desc(bankPositions.id))
      .get()?.d ?? null
  );
}

export function recordInvestmentPosition(
  db: Db,
  deviceId: string,
  upload: InvestmentPositionUpload,
  now: Date = new Date(),
): InvestmentPositionResult {
  const sum = upload.positions.reduce((s, p) => s + p.cents, 0);
  if (sum !== upload.totalCents) throw new HttpError(422, 'a soma das aplicações não confere com o total');
  const asOfDate = todayOf('America/Sao_Paulo', now);
  const byProduct = new Map<string, number>();
  for (const p of upload.positions) byProduct.set(p.product, (byProduct.get(p.product) ?? 0) + p.cents);

  const positionId = ulid();
  const batchId = ulid();
  let accountsUpdated = 0;
  const linked = new Set<string>();
  withActor(db, `device:${deviceId}`, (tx) => {
    tx.insert(importBatches)
      .values({
        id: batchId,
        source: 'automation',
        parser: POSITION_PARSER,
        parserVersion: '1',
        status: 'committed',
        statsJson: JSON.stringify({ positions: upload.positions.length }),
      })
      .run();
    tx.insert(bankPositions)
      .values({
        id: positionId,
        institution: upload.institution,
        asOfDate,
        totalCents: upload.totalCents,
        payloadJson: JSON.stringify(upload.positions),
        importBatchId: batchId,
      })
      .run();
    for (const account of itauInvestmentAccounts(tx)) {
      const mine = account.products.filter((p) => byProduct.has(p));
      for (const p of mine) linked.add(p);
      // Nenhuma aplicação da conta na tela (resgatada ou renomeada): não inventa saldo zero; a tela mostra.
      if (mine.length === 0) continue;
      tx.insert(accountBalances)
        .values({
          id: ulid(),
          accountId: account.id,
          asOfDate,
          balanceCents: mine.reduce((s, p) => s + byProduct.get(p)!, 0),
          sourceImportBatchId: batchId,
        })
        .run();
      accountsUpdated++;
    }
  });
  return {
    positionId,
    accountsUpdated,
    unlinked: [...byProduct.keys()].filter((p) => !linked.has(p)).length,
  };
}

export function latestPosition(db: Db): LatestBankPosition | null {
  const row = db
    .select()
    .from(bankPositions)
    .orderBy(desc(bankPositions.asOfDate), desc(bankPositions.id))
    .get();
  if (!row) return null;
  const owner = new Map<string, string>();
  for (const a of itauInvestmentAccounts(db)) for (const p of a.products) owner.set(p, a.id);
  const positions = JSON.parse(row.payloadJson) as LatestBankPosition['positions'];
  return {
    id: row.id,
    institution: row.institution,
    asOfDate: row.asOfDate,
    totalCents: row.totalCents,
    readAt: row.createdAt,
    positions: positions.map((p) => ({
      group: p.group,
      product: p.product,
      cents: p.cents,
      accountId: owner.get(p.product) ?? null,
    })),
  };
}
