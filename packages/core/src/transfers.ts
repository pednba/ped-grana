/**
 * Pareamento de transferências entre contas próprias (documento interno 2.6): mesmo valor absoluto, sentidos
 * opostos, contas diferentes do mesmo titular e até 2 dias úteis de diferença. Só pareia quando a escolha é
 * única dos dois lados; o resto fica para o usuário.
 */
import { businessDaysBetween, type LocalDate } from './dates';

export const TRANSFER_MAX_BUSINESS_DAYS = 2;

export interface TransferLeg {
  id: string;
  accountId: string;
  /** Titular da conta; null = desconhecido (casa com qualquer titular). */
  ownerId: string | null;
  direction: 'debit' | 'credit';
  amountCents: number;
  date: LocalDate;
  /** O tratamento já diz "transferência" por regra ou decisão do usuário (contraparte conhecida). */
  known: boolean;
}

export interface TransferPair {
  outId: string;
  inId: string;
  /** Candidato único e contraparte conhecida ⇒ confirmado sem perguntar. */
  sure: boolean;
}

export function isTransferCandidate(a: TransferLeg, b: TransferLeg): boolean {
  return (
    a.direction !== b.direction &&
    a.amountCents === b.amountCents &&
    a.accountId !== b.accountId &&
    (a.ownerId === null || b.ownerId === null || a.ownerId === b.ownerId) &&
    Math.abs(businessDaysBetween(a.date, b.date)) <= TRANSFER_MAX_BUSINESS_DAYS
  );
}

/**
 * Pares sem ambiguidade: a saída tem uma só entrada candidata e essa entrada tem só ela como saída.
 * `blocked` são pares "out|in" que o usuário já recusou.
 */
export function pairTransfers(
  legs: readonly TransferLeg[],
  blocked: ReadonlySet<string> = new Set(),
): TransferPair[] {
  const outs = legs.filter((l) => l.direction === 'debit');
  const ins = legs.filter((l) => l.direction === 'credit');
  const ok = (o: TransferLeg, i: TransferLeg) => !blocked.has(`${o.id}|${i.id}`) && isTransferCandidate(o, i);
  const pairs: TransferPair[] = [];
  for (const o of outs) {
    const cands = ins.filter((i) => ok(o, i));
    if (cands.length !== 1) continue;
    const i = cands[0]!;
    if (outs.filter((x) => ok(x, i)).length !== 1) continue;
    pairs.push({ outId: o.id, inId: i.id, sure: o.known || i.known });
  }
  return pairs;
}
