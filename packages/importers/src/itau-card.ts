/**
 * Fatura de cartão do Itaú em Excel (documento interno 2.4.1 e 2.4.4).
 *
 * Valores: `amountCents` vem com o sinal da planilha (positivo = débito, negativo = crédito). Datas em
 * AAAA-MM-DD. A planilha não traz o fechamento; quem importa usa a regra do cartão ou o histórico.
 */
import { parseInstallmentMarker, type LocalDate, type YearMonth } from '@ped/core';
import { excelDate, FormatError, readFirstSheet, toCents, type CellValue, type Sheet } from './xlsx';

export type CardLineKind =
  | 'purchase'
  | 'installment'
  | 'refund'
  | 'partial_refund'
  | 'iof'
  | 'iof_refund'
  | 'fee'
  | 'interest'
  | 'annual_fee'
  | 'card_payment'
  | 'credit_adjustment';

export type PlasticKind = 'physical' | 'additional' | 'virtual_recurring' | 'virtual_temporary';

export interface CardLine {
  /** Linha da planilha (para mensagens de revisão). */
  row: number;
  purchaseDate: LocalDate;
  description: string;
  installment: { number: number; total: number } | null;
  amountCents: number;
  foreign: { currency: string; amountCents: number; rate: number } | null;
  holder: 'titular' | 'adicional' | null;
  holderName: string | null;
  plasticKind: PlasticKind | null;
  plasticLast4: string | null;
  kind: CardLineKind;
}

export interface CardStatementFile {
  format: 'itau-card-xlsx';
  status: 'open' | 'paid';
  referenceMonth: YearMonth;
  cardName: string;
  cardLast4: string;
  /** Valor do cabeçalho (na fatura aberta, o valor parcial). */
  totalCents: number;
  /** "Você pagou R$ X de …" — presente nas faturas pagas. */
  paidCents: number | null;
  dueDate: LocalDate;
  lines: CardLine[];
  /** Soma das linhas, exceto pagamentos: deve ser igual a `totalCents`. */
  computedTotalCents: number;
  integrity: 'ok' | 'mismatch';
}

const MONTHS = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const fold = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

const text = (v: CellValue | undefined) =>
  v === undefined
    ? ''
    : String(v)
        .replace(/\u00a0/g, ' ')
        .trim();

/** "R$ 9.101,92" → 910192 */
export function brlTextToCents(s: string): number {
  const m = /(-?)\s*R\$\s*([\d.]+,\d{2})/.exec(s.replace(/\u00a0/g, ' '));
  if (!m) throw new FormatError('valor em reais não reconhecido');
  const c = Number(m[2]!.replace(/\./g, '').replace(',', ''));
  return m[1] ? -c : c;
}

/** "USD 12,34 \n(cotação R$ 5,69)" */
export function parseForeign(s: string): CardLine['foreign'] {
  const m = /([A-Z]{3})\s*([\d.]+,\d{2})[\s\S]*?cota[cç][aã]o\s*R\$\s*([\d.]+,\d+)/i.exec(
    s.replace(/\u00a0/g, ' '),
  );
  if (!m) return null;
  return {
    currency: m[1]!.toUpperCase(),
    amountCents: Number(m[2]!.replace(/\./g, '').replace(',', '')),
    rate: Number(m[3]!.replace(/\./g, '').replace(',', '.')),
  };
}

const PAYMENT = /^pagamento (efetuado|com saldo|debito automatico)/;

/** Tipo da linha pelo rótulo e pelo sinal. Os créditos são refinados depois, no vínculo com a compra. */
export function classifyCardLine(
  description: string,
  amountCents: number,
  installment: boolean,
): CardLineKind {
  const d = fold(description);
  if (PAYMENT.test(d)) return 'card_payment';
  if (/^estorno (custo de )?iof/.test(d)) return 'iof_refund';
  if (/^iof\b/.test(d)) return 'iof';
  if (/^(juros|encargos de financiamento)/.test(d)) return 'interest';
  if (/^(multa|encargos de atraso)/.test(d)) return 'fee';
  if (/^anuidade/.test(d)) return 'annual_fee';
  if (/^controle de saldo/.test(d)) return 'credit_adjustment';
  if (/^cancelamento parcial/.test(d)) return 'partial_refund';
  if (amountCents < 0) return 'refund';
  return installment ? 'installment' : 'purchase';
}

function plasticKind(tipo: string, holder: CardLine['holder']): PlasticKind | null {
  const t = fold(tipo);
  if (t.startsWith('virtual rec')) return 'virtual_recurring';
  if (t.startsWith('virtual temp')) return 'virtual_temporary';
  if (t.startsWith('fisico')) return holder === 'adicional' ? 'additional' : 'physical';
  return null;
}

function findHeader(sheet: Sheet): { row: number; cols: Record<string, string> } {
  for (const [r, cells] of sheet) {
    const byLabel: Record<string, string> = {};
    for (const [col, v] of cells) byLabel[fold(text(v))] = col;
    if (byLabel['data'] && byLabel['lancamento'] && byLabel['valor']) return { row: r, cols: byLabel };
  }
  throw new FormatError('cabeçalho dos lançamentos não encontrado');
}

export function isItauCardXlsx(sheet: Sheet): boolean {
  for (const [, cells] of sheet) {
    for (const v of cells.values()) if (/^Fatura (Paga|Aberta|Fechada)\s*-/i.test(text(v))) return true;
  }
  return false;
}

export function parseItauCardXlsx(bytes: Uint8Array): CardStatementFile {
  return parseItauCardSheet(readFirstSheet(bytes));
}

export function parseItauCardSheet(sheet: Sheet): CardStatementFile {
  const header = findHeader(sheet);
  let status: CardStatementFile['status'] | null = null;
  let referenceMonth: YearMonth | null = null;
  let cardName = '';
  let cardLast4 = '';
  let totalCents: number | null = null;
  let paidCents: number | null = null;
  let dueDate: LocalDate | null = null;

  for (const [r, cells] of sheet) {
    if (r >= header.row) break;
    for (const v of cells.values()) {
      const s = text(v);
      const st = /^Fatura (Paga|Aberta|Fechada)\s*-\s*([^/]+)\/(\d{4})$/i.exec(s);
      if (st) {
        status = fold(st[1]!) === 'aberta' ? 'open' : 'paid';
        const m = MONTHS.indexOf(fold(st[2]!));
        if (m < 0) throw new FormatError('mês da fatura não reconhecido');
        referenceMonth = `${st[3]}-${String(m + 1).padStart(2, '0')}`;
      }
      const card = /^(.*?)\s*-\s*final\s+(\d{4})$/i.exec(s);
      if (card) {
        cardName = card[1]!;
        cardLast4 = card[2]!;
        // valor e vencimento ficam na mesma linha, nas colunas rotuladas na linha de cima
        const labels = sheet.get(r - 1);
        for (const [lc, lv] of labels ?? []) {
          const label = fold(text(lv));
          const value = cells.get(lc);
          if (value === undefined) continue;
          if (label.startsWith('valor')) totalCents = toCents(value);
          if (label.startsWith('vencimento'))
            dueDate = typeof value === 'number' ? excelDate(value) : brDate(text(value));
        }
      }
      if (/^Voc[eê] pagou/i.test(s)) paidCents = brlTextToCents(s);
    }
  }
  if (!status || !referenceMonth) throw new FormatError('situação/mês da fatura não encontrados');
  if (!cardLast4) throw new FormatError('final do cartão não encontrado');
  if (totalCents === null) throw new FormatError('valor da fatura não encontrado');
  if (!dueDate) throw new FormatError('vencimento não encontrado');

  const c = header.cols;
  const col = (name: string) => c[name];
  const lines: CardLine[] = [];
  for (const [r, cells] of sheet) {
    if (r <= header.row) continue;
    const dateCell = cells.get(col('data')!);
    const valueCell = cells.get(col('valor')!);
    if (typeof dateCell !== 'number' || valueCell === undefined) continue; // subtotal, rodapé
    const description = text(cells.get(col('lancamento')!));
    const amountCents = toCents(valueCell);
    const parcel = text(cells.get(col('parcelamento') ?? ''));
    const pm = /parcela\s+(\d+)\s+de\s+(\d+)/i.exec(parcel);
    const installment = pm
      ? { number: Number(pm[1]), total: Number(pm[2]) }
      : parseInstallmentMarker(description);
    const titularidade = fold(text(cells.get(col('titularidade') ?? '')));
    const holder = titularidade === 'titular' ? 'titular' : titularidade === 'adicional' ? 'adicional' : null;
    const foreignText = [...cells.entries()].find(
      ([k, v]) => typeof v === 'string' && /cota[cç][aã]o/i.test(v) && k !== col('lancamento'),
    )?.[1];
    const last4 = /(\d{4})\s*$/.exec(text(cells.get(col('numero do cartao') ?? '')))?.[1] ?? null;
    lines.push({
      row: r,
      purchaseDate: excelDate(dateCell),
      description,
      installment,
      amountCents,
      foreign: typeof foreignText === 'string' ? parseForeign(foreignText) : null,
      holder,
      holderName: text(cells.get(col('nome') ?? '')) || null,
      plasticKind: plasticKind(text(cells.get(col('tipo do cartao') ?? '')), holder),
      plasticLast4: last4,
      kind: classifyCardLine(description, amountCents, installment !== null),
    });
  }
  const computedTotalCents = lines
    .filter((l) => l.kind !== 'card_payment')
    .reduce((s, l) => s + l.amountCents, 0);
  return {
    format: 'itau-card-xlsx',
    status,
    referenceMonth,
    cardName,
    cardLast4,
    totalCents,
    paidCents,
    dueDate,
    lines,
    computedTotalCents,
    integrity: computedTotalCents === totalCents ? 'ok' : 'mismatch',
  };
}

function brDate(s: string): LocalDate {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) throw new FormatError('data inválida');
  return `${m[3]}-${m[2]}-${m[1]}`;
}
