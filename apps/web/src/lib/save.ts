import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

type Method = 'POST' | 'PATCH' | 'DELETE';

/** Grava e recarrega as listas afetadas. `error` já vem com a mensagem do servidor. */
export function useSave(invalidate: string[][], onDone?: () => void) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({ method, path, body }: { method: Method; path: string; body?: unknown }) =>
      api<unknown>(path, { method, body }),
    onSuccess: async () => {
      await Promise.all(invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
      onDone?.();
    },
  });
  return {
    run: (method: Method, path: string, body?: unknown) => m.mutate({ method, path, body }),
    pending: m.isPending,
    error: m.error?.message ?? null,
    reset: m.reset,
  };
}
