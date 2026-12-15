import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Sem servidor padrão no código (o endereço é privado, como no Android): vem de `PED_SERVER_URL` ou do
 * `serverUrl` em settings.json. Vazio = não configurado; o app avisa e fecha.
 */
export const DEFAULT_SERVER_URL = '';

export interface Schedule {
  enabled: boolean;
  /** Hora local (0–23) a partir da qual a busca diária pode rodar. */
  hour: number;
}

export interface Settings {
  serverUrl: string;
  schedule: Schedule;
  /** Dia local (AAAA-MM-DD) da última execução, para rodar no máximo uma vez por dia. */
  lastRunDay: string | null;
  /** Último resultado: status, ou `status:motivo` (ex.: `needs_human:login_timeout`). */
  lastStatus: string | null;
  /** Domínios extras do banco liberados para o robô (além de itau.com.br). */
  extraAllowedHosts: string[];
  /** Abrir junto com o Windows (direto na bandeja). */
  openAtLogin: boolean;
  /**
   * O banco recusou a senha (ou o acesso está bloqueado): login automático pausado, e a busca diária não
   * roda, até o acesso ser salvo de novo em "Acesso ao Itaú…". Nunca uma segunda tentativa sozinho.
   */
  loginPaused: boolean;
  /**
   * Dia em que a busca com a tela bloqueada parou no login (o banco pediu você): nesse dia não tenta mais
   * bloqueado, só quando você estiver no computador.
   */
  needsPresenceDay: string | null;
}

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: DEFAULT_SERVER_URL,
  schedule: { enabled: false, hour: 8 },
  lastRunDay: null,
  lastStatus: null,
  extraAllowedHosts: [],
  openAtLogin: false,
  loginPaused: false,
  needsPresenceDay: null,
};

export function parseServerUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function parseSchedule(value: unknown): Schedule | null {
  if (!value || typeof value !== 'object') return null;
  const { enabled, hour } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean' || typeof hour !== 'number') return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  return { enabled, hour };
}

const HOST = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Lê as configurações; qualquer campo inválido volta ao padrão. */
export function loadSettings(file: string): Settings {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    // primeiro uso ou arquivo corrompido
  }
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    serverUrl: parseServerUrl(raw.serverUrl) ?? DEFAULT_SETTINGS.serverUrl,
    schedule: parseSchedule(raw.schedule) ?? DEFAULT_SETTINGS.schedule,
    lastRunDay: day(raw.lastRunDay),
    lastStatus: typeof raw.lastStatus === 'string' && raw.lastStatus.length <= 60 ? raw.lastStatus : null,
    extraAllowedHosts: Array.isArray(raw.extraAllowedHosts)
      ? raw.extraAllowedHosts.filter((h): h is string => typeof h === 'string' && HOST.test(h))
      : [],
    openAtLogin: raw.openAtLogin === true,
    loginPaused: raw.loginPaused === true,
    needsPresenceDay: day(raw.needsPresenceDay),
  };
}

export function saveSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const partial = `${file}.tmp`;
  writeFileSync(partial, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  renameSync(partial, file);
}
