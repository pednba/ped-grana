/**
 * Datas de negócio como texto ISO `YYYY-MM-DD` (documento interno 2.1), sem fuso: toda conta é feita em UTC.
 * Calendário de dias úteis bancários com os feriados nacionais (2.4.4: o vencimento desliza nos feriados).
 */
export type LocalDate = string;
/** `YYYY-MM` */
export type YearMonth = string;

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toUtc(d: LocalDate): Date {
  const m = RE.exec(d);
  if (!m) throw new SyntaxError(`data inválida: ${d}`);
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (date.getUTCDate() !== Number(m[3])) throw new RangeError(`data inexistente: ${d}`);
  return date;
}

function fromUtc(date: Date): LocalDate {
  return date.toISOString().slice(0, 10);
}

export function makeDate(year: number, month: number, day: number): LocalDate {
  return fromUtc(new Date(Date.UTC(year, month - 1, day)));
}

export function isValidDate(d: string): boolean {
  try {
    toUtc(d);
    return true;
  } catch {
    return false;
  }
}

export function addDays(d: LocalDate, days: number): LocalDate {
  const date = toUtc(d);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Soma meses mantendo o dia, limitado ao último dia do mês (31/01 + 1 mês = 28 ou 29/02). */
export function addMonthsToDate(d: LocalDate, months: number): LocalDate {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return makeDate(ny, nm, Math.min(day, daysInMonth(ny, nm)));
}

export function monthOf(d: LocalDate): YearMonth {
  return d.slice(0, 7);
}

export function addMonths(ym: YearMonth, months: number): YearMonth {
  return monthOf(addMonthsToDate(`${ym}-01`, months));
}

/** Diferença em dias (b − a). */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

/** 0 = domingo … 6 = sábado */
export function weekday(d: LocalDate): number {
  return toUtc(d).getUTCDay();
}

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year: number): LocalDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return makeDate(year, month, day);
}

const cache = new Map<number, Map<LocalDate, string>>();

/** Feriados em que não há expediente bancário (calendário nacional da Febraban). */
export function bankHolidays(year: number): Map<LocalDate, string> {
  let out = cache.get(year);
  if (out) return out;
  const p = easter(year);
  const list: [LocalDate, string][] = [
    [makeDate(year, 1, 1), 'Confraternização Universal'],
    [addDays(p, -48), 'Carnaval'],
    [addDays(p, -47), 'Carnaval'],
    [addDays(p, -2), 'Sexta-feira Santa'],
    [makeDate(year, 4, 21), 'Tiradentes'],
    [makeDate(year, 5, 1), 'Dia do Trabalho'],
    [addDays(p, 60), 'Corpus Christi'],
    [makeDate(year, 9, 7), 'Independência'],
    [makeDate(year, 10, 12), 'Nossa Senhora Aparecida'],
    [makeDate(year, 11, 2), 'Finados'],
    [makeDate(year, 11, 15), 'Proclamação da República'],
    [makeDate(year, 12, 25), 'Natal'],
  ];
  // Feriado nacional desde a Lei 14.759/2023.
  if (year >= 2024) list.push([makeDate(year, 11, 20), 'Dia Nacional de Zumbi e da Consciência Negra']);
  out = new Map(list);
  cache.set(year, out);
  return out;
}

export function isBusinessDay(d: LocalDate): boolean {
  const w = weekday(d);
  return w !== 0 && w !== 6 && !bankHolidays(Number(d.slice(0, 4))).has(d);
}

/** O próprio dia, se útil; senão o próximo dia útil. */
export function nextBusinessDay(d: LocalDate): LocalDate {
  let cur = d;
  while (!isBusinessDay(cur)) cur = addDays(cur, 1);
  return cur;
}

/** Dias úteis entre a e b, sem contar a e contando b (a ≤ b); negativo se b < a. */
export function businessDaysBetween(a: LocalDate, b: LocalDate): number {
  if (b < a) return -businessDaysBetween(b, a);
  let n = 0;
  for (let cur = addDays(a, 1); cur <= b; cur = addDays(cur, 1)) if (isBusinessDay(cur)) n++;
  return n;
}

/** Data de hoje no fuso informado (padrão: horário de Brasília). */
export function today(timeZone = 'America/Sao_Paulo', now: Date = new Date()): LocalDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
