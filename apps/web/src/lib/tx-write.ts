import type { TxDetail } from '@ped/shared';
import type { QueryClient } from '@tanstack/react-query';
import { api, HttpError } from './api';
import { K } from './queries';

/** Fila por lançamento: uma gravação só começa quando a anterior terminou e o detalhe foi recarregado. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Grava num lançamento aberto sem tropeçar nas próprias gravações (revisão automática, "Aplicar a todos"…).
 * Vai com a versão mais nova que a tela conhece; se o servidor disser que mudou e o que mudou não foram os
 * campos desta gravação, tenta de novo uma vez. Alteração no mesmo campo continua sendo conflito.
 */
export function writeTx<T>(
  qc: QueryClient,
  tx: TxDetail,
  fields: (keyof TxDetail)[],
  send: (version: number) => Promise<T>,
): Promise<T> {
  const key = [...K.transactions, 'detail', tx.id];
  const run = async () => {
    const cached = qc.getQueryData<TxDetail>(key);
    const seen = cached && cached.version > tx.version ? cached : tx;
    // Também na falha: a folha não pode continuar mostrando (e mandando) a versão velha.
    try {
      return await send(seen.version);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 409)) throw e;
      const fresh = await api<TxDetail>(`/api/transactions/${tx.id}`);
      const same = [...fields, 'deleted' as const].every(
        (f) => JSON.stringify(fresh[f]) === JSON.stringify(seen[f]),
      );
      if (fresh.version === seen.version || !same) throw e;
      return await send(fresh.version);
    } finally {
      await qc.invalidateQueries({ queryKey: key });
    }
  };
  const next = (queues.get(tx.id) ?? Promise.resolve()).then(run, run);
  queues.set(tx.id, next);
  return next;
}

/** Campos do lançamento que um PATCH mexe (nomes como aparecem no detalhe). */
export function patchedFields(body: object): (keyof TxDetail)[] {
  const names: Record<string, keyof TxDetail> = { reviewed: 'reviewStatus', tagIds: 'tags' };
  return Object.keys(body)
    .filter((k) => k !== 'version')
    .map((k) => names[k] ?? (k as keyof TxDetail));
}
