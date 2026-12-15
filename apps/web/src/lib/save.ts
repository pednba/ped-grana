import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

type Method = 'POST' | 'PATCH' | 'DELETE';

/** Grava e recarrega as listas afetadas. `error` já vem com a mensagem do servidor. */
export function useSave(
  invalidate: string[][],
  onDone?: () => void,
  /** Envolve o envio (ex.: fila e versão do lançamento, em tx-write). */
  through?: (body: unknown, send: (body: unknown) => Promise<unknown>) => Promise<unknown>,
) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({ method, path, body }: { method: Method; path: string; body?: unknown }) => {
      const send = (b: unknown) => api<unknown>(path, { method, body: b });
      return through ? through(body, send) : send(body);
    },
    onSuccess: async () => {
      await Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
      onDone?.();
    },
    // Falhou (ex.: conflito de versão): recarrega, para a próxima tentativa sair com o que está gravado.
    onError: () => Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  return {
    run: (method: Method, path: string, body?: unknown) => m.mutate({ method, path, body }),
    pending: m.isPending,
    error: m.error?.message ?? null,
    reset: m.reset,
  };
}
