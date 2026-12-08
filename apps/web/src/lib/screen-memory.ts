/**
 * Onde o usuário estava (aba, filtros do Início e de Transações), guardado no armazenamento local para
 * sobreviver quando o Android descarta a página em segundo plano (troca de app, falta de memória) e ela
 * recarrega do zero. Guarda só escolhas de tela — ids de filtro, mês, texto da busca —, nunca lançamentos
 * ou valores; vale por 12 horas e some ao bloquear o app.
 */
const KEY = 'ped:screen';
const TTL_MS = 12 * 60 * 60 * 1000;

type Stored = { at: number; data: Record<string, unknown> };

function read(): Record<string, unknown> {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null;
    if (!s || typeof s.at !== 'number' || Date.now() - s.at > TTL_MS) return {};
    return s.data ?? {};
  } catch {
    return {};
  }
}

export function loadScreen<T>(name: string): T | undefined {
  return read()[name] as T | undefined;
}

export function saveScreen(name: string, value: unknown): void {
  try {
    const data = { ...read(), [name]: value };
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data } satisfies Stored));
  } catch {
    // Armazenamento cheio ou bloqueado: fica só na memória.
  }
}

export function clearScreen(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nada a fazer
  }
}
