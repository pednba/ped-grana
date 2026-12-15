/** Contratos dos cadastros (marco 1.2). Entradas validadas no servidor; tipos de saída usados pela UI. */
import { z } from 'zod';

const name = z.string().trim().min(1, 'informe o nome').max(80);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const id = z.string().min(1).max(40);
const last4 = z.string().regex(/^\d{4}$/, 'use os 4 últimos dígitos');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data inválida');
/** Lock otimista: toda alteração informa a versão que o cliente viu. */
const version = z.number().int().min(1);

export const PERSON_ROLES = ['holder', 'dependent', 'third_party'] as const;
export const personInput = z.object({ name, role: z.enum(PERSON_ROLES) });
export const personPatch = personInput.partial().extend({
  active: z.boolean().optional(),
  /** Terceiro: mês (AAAA-MM) em que o Acerto começa a somar; null volta a contar tudo. */
  settleFrom: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'mês inválido')
    .nullable()
    .optional(),
  version,
});
export interface Person {
  id: string;
  name: string;
  role: (typeof PERSON_ROLES)[number];
  active: boolean;
  version: number;
}

export const INSTITUTION_KINDS = ['bank', 'broker', 'wallet', 'other'] as const;
export const institutionInput = z.object({
  name,
  code: optText(10),
  kind: z.enum(INSTITUTION_KINDS).default('bank'),
});
export const institutionPatch = institutionInput.partial().extend({ version });
export interface Institution {
  id: string;
  name: string;
  code: string | null;
  kind: (typeof INSTITUTION_KINDS)[number];
  version: number;
}

/** Conta ou cartão aponta para uma instituição existente ou cria uma pelo nome. */
const institutionRef = {
  institutionId: id.optional(),
  institutionName: name.optional(),
};
const requireInstitution = <T extends { institutionId?: string; institutionName?: string }>(v: T) =>
  !!(v.institutionId || v.institutionName);
const institutionMsg = { message: 'escolha a instituição', path: ['institutionId'] };

export const ACCOUNT_KINDS = ['checking', 'savings', 'investment', 'wallet', 'cash'] as const;

/**
 * Ordem de exibição das contas: contas correntes primeiro; depois, do maior saldo para o menor (sem saldo conhecido
 * no fim); empate por instituição e nome.
 */
type Sortable = { institution?: string | null; kind: string; name: string; balanceCents?: number | null };
export function compareAccounts(a: Sortable, b: Sortable): number {
  const by = (x: string | null | undefined, y: string | null | undefined) =>
    (x ?? '').localeCompare(y ?? '', 'pt-BR', { sensitivity: 'base' });
  const checking = (x: Sortable) => (x.kind === 'checking' ? 0 : 1);
  const bal = (x: Sortable) => x.balanceCents ?? Number.NEGATIVE_INFINITY;
  return (
    checking(a) - checking(b) ||
    (bal(a) === bal(b) ? 0 : bal(b) > bal(a) ? 1 : -1) ||
    by(a.institution, b.institution) ||
    by(a.name, b.name)
  );
}

const accountFields = z.object({
  ...institutionRef,
  name,
  kind: z.enum(ACCOUNT_KINDS),
  branch: optText(10),
  numberMasked: optText(30),
  ownerPersonId: id.nullish(),
  showOnHome: z.boolean().optional(),
  openingBalanceCents: z.number().int().nullish(),
  openingBalanceDate: isoDate.nullish(),
});
export const accountInput = accountFields.refine(requireInstitution, institutionMsg);
export const accountPatch = accountFields.partial().extend({
  active: z.boolean().optional(),
  /** Aplicações do banco (nomes da posição consolidada) que formam o saldo desta conta de investimento. */
  bankProducts: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
  version,
});
export interface Account {
  id: string;
  institutionId: string;
  institutionName: string;
  name: string;
  kind: (typeof ACCOUNT_KINDS)[number];
  branch: string | null;
  numberMasked: string | null;
  ownerPersonId: string | null;
  active: boolean;
  /** Entra no Início (indicadores, gráficos e saldo). */
  showOnHome: boolean;
  openingBalanceCents: number | null;
  openingBalanceDate: string | null;
  /** Aplicações do banco ligadas a esta conta (investimento lido pelo robô). */
  bankProducts: string[];
  version: number;
}

export const CARD_BRANDS = ['Visa', 'Mastercard', 'Elo', 'American Express', 'Hipercard', 'Outra'] as const;
export const CARD_STATUSES = ['active', 'blocked', 'cancelled'] as const;
const cardFields = z.object({
  ...institutionRef,
  name,
  brand: z.enum(CARD_BRANDS).nullish(),
  last4Main: last4,
  limitCents: z.number().int().min(0).nullish(),
  dueDay: z.number().int().min(1).max(31),
  closingDaysBeforeDue: z.number().int().min(1).max(25),
  holderPersonId: id.nullish(),
  paymentAccountId: id.nullish(),
});
export const cardInput = cardFields.refine(requireInstitution, institutionMsg);
export const cardPatch = cardFields.partial().extend({ status: z.enum(CARD_STATUSES).optional(), version });

export const PLASTIC_KINDS = ['physical', 'additional', 'virtual_recurring', 'virtual_temporary'] as const;
export const plasticInput = z.object({
  last4,
  kind: z.enum(PLASTIC_KINDS),
  personId: id.nullish(),
  label: optText(40),
});
export const plasticPatch = plasticInput.partial().extend({ active: z.boolean().optional(), version });
export interface Plastic {
  id: string;
  cardId: string;
  last4: string;
  kind: (typeof PLASTIC_KINDS)[number];
  personId: string | null;
  label: string | null;
  active: boolean;
  version: number;
}
export interface Card {
  id: string;
  institutionId: string;
  institutionName: string;
  name: string;
  brand: (typeof CARD_BRANDS)[number] | null;
  last4Main: string;
  limitCents: number | null;
  dueDay: number;
  closingDaysBeforeDue: number;
  holderPersonId: string | null;
  paymentAccountId: string | null;
  status: (typeof CARD_STATUSES)[number];
  plastics: Plastic[];
  /** Calculado pela regra do cartão a partir de hoje. */
  next: { closingDate: string; dueDate: string; bestPurchaseDay: string; daysToPay: number };
  version: number;
}

export const categoryInput = z.object({ name, parentId: id.nullish() });
/** `parentId`: só para subcategoria, move para outra categoria (os lançamentos e regras vão junto). */
export const categoryPatch = z.object({ name, version, parentId: id.optional() });
export interface CategoryChild {
  id: string;
  name: string;
  version: number;
}
export interface CategoryTree {
  id: string;
  name: string;
  version: number;
  children: CategoryChild[];
}

export const tagInput = z.object({ name: z.string().trim().min(1).max(40) });
export const tagPatch = tagInput.extend({ version });
export interface Tag {
  id: string;
  name: string;
  version: number;
}

/** Rótulos em português para a UI. */
export const LABELS = {
  role: { holder: 'Titular', dependent: 'Dependente', third_party: 'Terceiro' },
  institutionKind: { bank: 'Banco', broker: 'Corretora', wallet: 'Carteira digital', other: 'Outra' },
  accountKind: {
    checking: 'Conta corrente',
    savings: 'Poupança',
    investment: 'Investimentos',
    wallet: 'Carteira digital',
    cash: 'Dinheiro',
  },
  cardStatus: { active: 'Ativo', blocked: 'Bloqueado', cancelled: 'Cancelado' },
  plasticKind: {
    physical: 'Físico',
    additional: 'Adicional',
    virtual_recurring: 'Virtual recorrente',
    virtual_temporary: 'Virtual temporário',
  },
} as const;

/** Sugestões para o campo de instituição (código COMPE). */
export const COMMON_INSTITUTIONS = [
  { name: 'Itaú', code: '341' },
  { name: 'Nubank', code: '260' },
  { name: 'Bradesco', code: '237' },
  { name: 'Banco do Brasil', code: '001' },
  { name: 'Caixa', code: '104' },
  { name: 'Santander', code: '033' },
  { name: 'Inter', code: '077' },
  { name: 'C6 Bank', code: '336' },
  { name: 'BTG Pactual', code: '208' },
  { name: 'XP', code: '102' },
  { name: 'Mercado Pago', code: '323' },
] as const;
