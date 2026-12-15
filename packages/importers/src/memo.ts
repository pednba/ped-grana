/**
 * Classificador de lançamentos da conta corrente pelo prefixo do MEMO (tabela da documento interno 2.4.3).
 * A sugestão é só o ponto de partida: as regras do usuário (2.5) e a revisão podem mudar tudo, exceto
 * `card_payment ⇒ transfer`.
 */
import type { Kind, Treatment } from '@ped/core';

export interface MemoClass {
  kind: Kind;
  treatment: Treatment;
  /** Pede revisão (ex.: Pix recebido pode ser reembolso ou transferência própria). */
  review: boolean;
  /** Para `card_payment`: o texto do produto ("Itau Uniclas"), usado para achar o cartão. */
  cardHint?: string;
  /** Contraparte legível, quando o MEMO traz um nome (Pix, TED, PAY…). */
  counterparty?: string;
}

interface Rule {
  re: RegExp;
  debit?: Omit<MemoClass, 'counterparty' | 'cardHint'>;
  credit?: Omit<MemoClass, 'counterparty' | 'cardHint'>;
  /** Grupo da regex com o nome da contraparte. */
  party?: number;
  /** A contraparte termina no primeiro " - " (NuConta: "NOME - •••.123.456-•• - BANCO … Conta: …"). */
  cut?: boolean;
}

const c = (kind: Kind, treatment: Treatment, review = false) => ({ kind, treatment, review });

const RULES: Rule[] = [
  // NuConta (exportação atual): o texto vem por extenso, com acentos (comparados sem eles).
  { re: /^PAGAMENTO DE FATURA\b/, debit: c('card_payment', 'transfer') },
  {
    re: /^TRANSFERENCIA ENVIADA PELO PIX - (.*)$/,
    debit: c('pix_out', 'personal', true),
    party: 1,
    cut: true,
  },
  {
    re: /^TRANSFERENCIA RECEBIDA PELO PIX - (.*)$/,
    credit: c('pix_in', 'income', true),
    party: 1,
    cut: true,
  },
  {
    re: /^(?:REEMBOLSO RECEBIDO PELO PIX|ESTORNO - TRANSFERENCIA ENVIADA PELO PIX) - (.*)$/,
    credit: c('pix_refund', 'personal', true),
    party: 1,
    cut: true,
  },
  {
    re: /^TRANSFERENCIA (?:ENVIADA|RECEBIDA)(?: VIA TED)? - (.*)$/,
    debit: c('transfer_out', 'personal', true),
    credit: c('transfer_in', 'income', true),
    party: 1,
    cut: true,
  },
  {
    re: /^DINHEIRO (?:GUARDADO|RESGATADO)\b/,
    debit: c('investment_contribution', 'investment'),
    credit: c('investment_redemption', 'investment'),
  },
  {
    re: /^COMPRA NO DEBITO(?: VIA NUPAY)? - (.*)$/,
    debit: c('debit', 'personal'),
    credit: c('refund', 'personal'),
    party: 1,
  },
  { re: /^PAGAMENTO DE BOLETO EFETUADO - (.*)$/, debit: c('bill_payment', 'personal'), party: 1, cut: true },
  {
    re: /^FATURA (?:PAGA|ITAU)\b/,
    debit: c('card_payment', 'transfer'),
    credit: c('card_payment', 'transfer', true),
  },
  {
    re: /^PIX (?:WHATS|QRS|TRANSF)\s+(.*)$/,
    debit: c('pix_out', 'personal', true),
    credit: c('pix_in', 'income', true),
    party: 1,
  },
  {
    re: /^DEV PIX\s+(.*)$/,
    credit: c('pix_refund', 'personal', true),
    debit: c('pix_refund', 'income', true),
    party: 1,
  },
  { re: /^(?:REMUNERACAO SALARIO|SALARIO)\b/, credit: c('salary', 'income') },
  { re: /^(?:JUROS POUP|REMUNER BASICA)\b/, credit: c('investment_yield', 'income') },
  { re: /^BO CASHBACK\b/, credit: c('cashback', 'income') },
  {
    // Itaú: "INT APLICACAO …" (internet), "AG APLICACAO …" (agência), "APLICACAO CDB …", "APLIC AG SP 500 …"
    // (fundo), "COR COMP CDB …"/"COR COMP COE …" (compra na corretora Itaú) e "COR VEND …" (venda).
    re: /^(?:PREMIO VGBL|CONTRB PGBL|INT PRE|(?:INT |AG )?APLIC(?:ACAO)?|COR (?:COMP|VEND))\b/,
    debit: c('investment_contribution', 'investment'),
    credit: c('investment_redemption', 'investment'),
  },
  {
    re: /^(?:COF |INT |AG )?RESGATE\b/,
    credit: c('investment_redemption', 'investment'),
    debit: c('investment_contribution', 'investment', true),
  },
  {
    // "ESTORNO APLICACAO CDB": a aplicação não se concretizou e o dinheiro voltou à conta.
    re: /^ESTORNO (?:DE )?(?:APLICACAO|RESGATE)\b/,
    credit: c('investment_redemption', 'investment'),
    debit: c('investment_contribution', 'investment'),
  },
  { re: /^IOF\b/, debit: c('iof', 'personal') },
  // Débito automático da fatura do Personnalité Infinite ("PERS INFINIT 7611 9409", todo vencimento).
  {
    re: /^PERS INFINIT\b/,
    debit: c('card_payment', 'transfer'),
    credit: c('card_payment', 'transfer', true),
  },
  {
    re: /^(?:SEGURO CARTAO|MENSAL COMBINAQUI|TAR |TARIFA)/,
    debit: c('tariff', 'personal'),
    credit: c('credit_adjustment', 'personal'),
  },
  {
    re: /^(?:PGTO INSS|INT DARF|DARF|GPS)\b/,
    debit: c('tax', 'personal'),
    credit: c('transfer_in', 'income', true),
  },
  { re: /^(?:PAG BOLETO|PAG TIT|DA|INT)\s+(.*)$/, debit: c('bill_payment', 'personal'), party: 1 },
  { re: /^PAY\s+(.*)$/, debit: c('debit', 'personal'), credit: c('refund', 'personal'), party: 1 },
  {
    re: /^(?:SISPAG|TED|DOC|DEP|TEF)\s*(.*)$/,
    debit: c('transfer_out', 'personal', true),
    credit: c('transfer_in', 'income', true),
    party: 1,
  },
];

export function classifyMemo(memo: string, direction: 'debit' | 'credit'): MemoClass {
  const m = memo.trim().replace(/\s+/g, ' ').normalize('NFC');
  // Sem acentos para comparar ("Aplicação RDB" ≡ "APLICACAO"); mesmo comprimento do original em NFC.
  const folded = m.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
  const up = folded.length === m.length ? folded : m.toUpperCase();
  for (const rule of RULES) {
    const hit = rule.re.exec(up);
    if (!hit) continue;
    const base = direction === 'debit' ? rule.debit : rule.credit;
    if (!base) continue;
    const out: MemoClass = { ...base };
    if (base.kind === 'card_payment') out.cardHint = m.replace(/^FATURA (?:PAGA|ITAU)\s*/i, '');
    if (rule.party !== undefined) {
      // preserva a grafia original; tira o "dd/mm" ou "Ca99 99" que o banco acrescenta no fim
      const start = up.length - (hit[rule.party] ?? '').length;
      let party = m.slice(start);
      if (rule.cut) party = party.split(' - ')[0]!;
      party = party.replace(/\s*\d{2}\/\d{2}$/, '').trim();
      if (party) out.counterparty = party;
    }
    return out;
  }
  return direction === 'debit' ? c('debit', 'personal', true) : c('other', 'income', true);
}

/**
 * Qual cartão o "FATURA PAGA <produto>" pagou: compara palavras do produto (truncado) com o nome do cartão.
 * Devolve os ids empatados no melhor escore; a escolha final pelo valor fica com quem chama.
 */
export function matchCardByHint(hint: string, cards: readonly { id: string; name: string }[]): string[] {
  const words = (s: string) =>
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !['itau', 'cartao', 'fatura', 'paga'].includes(w));
  const h = words(hint);
  let best = 0;
  let ids: string[] = [];
  for (const card of cards) {
    const n = words(card.name);
    const score = h.filter((w) => n.some((x) => x.startsWith(w) || w.startsWith(x))).length;
    if (score > best) {
      best = score;
      ids = [card.id];
    } else if (score === best && score > 0) ids.push(card.id);
  }
  return best > 0 ? ids : [];
}
