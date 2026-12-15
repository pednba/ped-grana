import { CSRF_HEADER, FILE_NAME_HEADER, type ApiError } from '@ped/shared';
import { t } from './i18n';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    // Mensagens do servidor vêm em português; as fixas têm tradução em src/i18n/en/api.ts.
    super(t(body.error));
  }
}

/** Evento disparado quando a sessão expira; o App volta para a tela de desbloqueio. */
export const LOCKED_EVENT = 'ped:locked';

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  return handle<T>(
    path,
    await fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        [CSRF_HEADER]: '1',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    }),
  );
}

/** Envia um arquivo cru (sem multipart): o servidor detecta o formato pelo conteúdo. */
export async function uploadFile<T>(path: string, file: Blob, fileName: string): Promise<T> {
  return handle<T>(
    path,
    await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        [CSRF_HEADER]: '1',
        'content-type': 'application/octet-stream',
        [FILE_NAME_HEADER]: encodeURIComponent(fileName),
      },
      body: file,
    }),
  );
}

/** Baixa um arquivo da API (ex.: da caixa de entrada) para passar pelo fluxo de importação. */
export async function downloadFile(path: string, fileName: string): Promise<File> {
  const res = await fetch(path, { credentials: 'same-origin', headers: { [CSRF_HEADER]: '1' } });
  if (!res.ok) return handle<never>(path, res);
  return new File([await res.blob()], fileName);
}

async function handle<T>(path: string, res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({ error: 'resposta inválida do servidor' }))) as unknown;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) window.dispatchEvent(new Event(LOCKED_EVENT));
    throw new HttpError(res.status, data as ApiError);
  }
  return data as T;
}
