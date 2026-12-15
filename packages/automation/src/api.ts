import type {
  AutomationPlan,
  AutomationRunUpdate,
  AutomationTrigger,
  DeviceImportResult,
  InvestmentPositionResult,
  InvestmentPositionUpload,
} from './contract.js';

/** O que o robô precisa do servidor (seção 9, marco 3.0). */
export interface AutomationApi {
  getPlan(): Promise<AutomationPlan>;
  startRun(trigger: AutomationTrigger): Promise<string>;
  updateRun(runId: string, update: AutomationRunUpdate): Promise<void>;
  uploadFile(fileName: string, bytes: Uint8Array): Promise<DeviceImportResult>;
  /** Posição dos investimentos lida na tela do banco (somas já conferidas). */
  uploadInvestments(position: InvestmentPositionUpload): Promise<InvestmentPositionResult>;
}

/** Erro de chamada ao servidor: só método, rota e status HTTP (nunca corpo de resposta). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    route: string,
  ) {
    super(`servidor respondeu ${status} em ${route}`);
    this.name = 'ApiError';
  }
}

export interface HttpApiOptions {
  /** Origem do servidor, ex.: https://grana.example.com:8443 */
  baseUrl: string;
  /** Token do aparelho (kind `desktop`). */
  token: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export function createHttpApi(options: HttpApiOptions): AutomationApi {
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = new URL(options.baseUrl);
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
    throw new Error('o servidor precisa estar em https');
  }
  const timeoutMs = options.timeoutMs ?? 60_000;

  async function call(
    method: string,
    route: string,
    body?: string | Blob,
    headers: Record<string, string> = {},
  ) {
    const response = await doFetch(new URL(route, base), {
      method,
      body,
      headers: { authorization: `Bearer ${options.token}`, 'x-ped-request': '1', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (!response.ok) throw new ApiError(response.status, `${method} ${route}`);
    return response;
  }
  const json = { 'content-type': 'application/json' };

  return {
    async getPlan() {
      return (await (await call('GET', '/api/device/automation/plan')).json()) as AutomationPlan;
    },
    async startRun(trigger) {
      const response = await call('POST', '/api/device/automation/runs', JSON.stringify({ trigger }), json);
      const { id } = (await response.json()) as { id: string };
      return id;
    },
    async updateRun(runId, update) {
      await call(
        'PATCH',
        `/api/device/automation/runs/${encodeURIComponent(runId)}`,
        JSON.stringify(update),
        json,
      );
    },
    async uploadInvestments(position) {
      const response = await call(
        'POST',
        '/api/device/automation/investments',
        JSON.stringify(position),
        json,
      );
      return (await response.json()) as InvestmentPositionResult;
    },
    async uploadFile(fileName, bytes) {
      const response = await call('POST', '/api/device/imports', new Blob([new Uint8Array(bytes)]), {
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(fileName),
      });
      return (await response.json()) as DeviceImportResult;
    },
  };
}
