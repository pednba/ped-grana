/**
 * Modelo de dados — documento interno seção 2.2.
 * Convenções (2.1): IDs ULID em texto; valores em centavos inteiros; datas de negócio YYYY-MM-DD;
 * timestamps ISO em UTC; tabelas de negócio com created_at, updated_at, version e deleted_at quando aplicável.
 */
import { TREATMENTS } from '@ped/core';
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const id = () => text('id').primaryKey();
const stamps = {
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
  version: integer('version').notNull().default(1),
};
const softDelete = { deletedAt: text('deleted_at') };

export const people = sqliteTable('people', {
  id: id(),
  name: text('name').notNull(),
  role: text('role', { enum: ['holder', 'dependent', 'third_party'] }).notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  /** Terceiro: AAAA-MM a partir do qual o Acerto soma o saldo (meses antes, com histórico incompleto, ficam fora). */
  settleFrom: text('settle_from'),
  ...stamps,
});

export const institutions = sqliteTable('institutions', {
  id: id(),
  name: text('name').notNull(),
  code: text('code'),
  kind: text('kind', { enum: ['bank', 'broker', 'wallet', 'other'] }).notNull(),
  ...stamps,
});

export const accounts = sqliteTable('accounts', {
  id: id(),
  institutionId: text('institution_id')
    .notNull()
    .references(() => institutions.id),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['checking', 'savings', 'investment', 'wallet', 'cash'] }).notNull(),
  branch: text('branch'),
  numberMasked: text('number_masked'),
  ownerPersonId: text('owner_person_id').references(() => people.id),
  currency: text('currency').notNull().default('BRL'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  /** Entra no Início (indicadores, gráficos e saldo). Desmarcada, a conta só aparece quando escolhida no filtro. */
  showOnHome: integer('show_on_home', { mode: 'boolean' }).notNull().default(true),
  ofxBankId: text('ofx_bank_id'),
  ofxAcctIdHash: text('ofx_acct_id_hash'),
  openingBalanceCents: integer('opening_balance_cents'),
  openingBalanceDate: text('opening_balance_date'),
  /**
   * Aplicações do banco (nomes como aparecem na posição consolidada, JSON `string[]`) cujo valor forma o saldo
   * desta conta de investimento: uma conta pode ser uma aplicação só ou um grupo delas.
   */
  bankProductsJson: text('bank_products_json'),
  ...stamps,
  ...softDelete,
});

export const importBatches = sqliteTable('import_batches', {
  id: id(),
  source: text('source', {
    enum: ['pdf', 'xlsx', 'ofx', 'csv', 'sms', 'notification', 'manual', 'automation'],
  }).notNull(),
  fileName: text('file_name'),
  fileSha256: text('file_sha256').unique(),
  statementId: text('statement_id'),
  parser: text('parser'),
  parserVersion: text('parser_version'),
  status: text('status', { enum: ['preview', 'committed', 'failed', 'rolled_back'] }).notNull(),
  statsJson: text('stats_json'),
  error: text('error'),
  ...stamps,
});

export const accountBalances = sqliteTable('account_balances', {
  id: id(),
  accountId: text('account_id')
    .notNull()
    .references(() => accounts.id),
  asOfDate: text('as_of_date').notNull(),
  balanceCents: integer('balance_cents').notNull(),
  sourceImportBatchId: text('source_import_batch_id').references(() => importBatches.id),
  ...stamps,
});

export const cards = sqliteTable('cards', {
  id: id(),
  name: text('name').notNull(),
  institutionId: text('institution_id')
    .notNull()
    .references(() => institutions.id),
  brand: text('brand'),
  last4Main: text('last4_main').notNull(),
  limitCents: integer('limit_cents'),
  /** Regra de previsão (2.4.2); datas reais ficam em statements. */
  closingDaysBeforeDue: integer('closing_days_before_due').notNull(),
  dueDay: integer('due_day').notNull(),
  bestPurchaseDay: integer('best_purchase_day'),
  status: text('status', { enum: ['active', 'blocked', 'cancelled'] })
    .notNull()
    .default('active'),
  holderPersonId: text('holder_person_id').references(() => people.id),
  paymentAccountId: text('payment_account_id').references(() => accounts.id),
  ...stamps,
  ...softDelete,
});

export const cardPlastics = sqliteTable('card_plastics', {
  id: id(),
  cardId: text('card_id')
    .notNull()
    .references(() => cards.id),
  last4: text('last4').notNull(),
  personId: text('person_id').references(() => people.id),
  kind: text('kind', {
    enum: ['physical', 'additional', 'virtual_recurring', 'virtual_temporary'],
  }).notNull(),
  label: text('label'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  ...stamps,
});

export const statements = sqliteTable(
  'statements',
  {
    id: id(),
    cardId: text('card_id')
      .notNull()
      .references(() => cards.id),
    referenceMonth: text('reference_month').notNull(),
    closingDate: text('closing_date'),
    dueDate: text('due_date'),
    status: text('status', { enum: ['open', 'closed', 'paid', 'partially_paid'] }).notNull(),
    bankTotalCents: integer('bank_total_cents'),
    computedTotalCents: integer('computed_total_cents'),
    minPaymentCents: integer('min_payment_cents'),
    paidCents: integer('paid_cents'),
    integrity: text('integrity', { enum: ['ok', 'mismatch', 'unknown'] })
      .notNull()
      .default('unknown'),
    ...stamps,
  },
  (t) => [uniqueIndex('statements_card_month').on(t.cardId, t.referenceMonth)],
);

/** IMUTÁVEL: triggers bloqueiam UPDATE e DELETE (ver audit.ts). */
export const rawRecords = sqliteTable('raw_records', {
  id: id(),
  importBatchId: text('import_batch_id').references(() => importBatches.id),
  source: text('source').notNull(),
  sourceApp: text('source_app'),
  receivedAt: text('received_at').notNull(),
  payloadEncrypted: text('payload_encrypted'),
  fingerprint: text('fingerprint').notNull().unique(),
  parsedJson: text('parsed_json'),
  confidence: real('confidence'),
  createdAt: text('created_at').notNull().default(now),
});

export const merchants = sqliteTable('merchants', {
  id: id(),
  name: text('name').notNull(),
  defaultCategoryId: text('default_category_id'),
  ...stamps,
});

export const merchantAliases = sqliteTable('merchant_aliases', {
  id: id(),
  merchantId: text('merchant_id')
    .notNull()
    .references(() => merchants.id),
  pattern: text('pattern').notNull().unique(),
  ...stamps,
});

export const categories = sqliteTable(
  'categories',
  {
    id: id(),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    icon: text('icon'),
    color: text('color'),
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
    ...stamps,
    ...softDelete,
  },
  (t) => [uniqueIndex('categories_parent_name').on(t.parentId, t.name)],
);

export const installmentGroups = sqliteTable('installment_groups', {
  id: id(),
  cardId: text('card_id')
    .notNull()
    .references(() => cards.id),
  personId: text('person_id').references(() => people.id),
  merchantId: text('merchant_id').references(() => merchants.id),
  description: text('description').notNull(),
  purchaseDate: text('purchase_date').notNull(),
  installmentAmountCents: integer('installment_amount_cents').notNull(),
  installmentTotal: integer('installment_total').notNull(),
  lastSeenNumber: integer('last_seen_number').notNull(),
  status: text('status', { enum: ['active', 'finished', 'cancelled'] })
    .notNull()
    .default('active'),
  ...stamps,
});

export { TREATMENTS } from '@ped/core';

export const transactions = sqliteTable(
  'transactions',
  {
    id: id(),
    kind: text('kind').notNull(),
    direction: text('direction', { enum: ['debit', 'credit'] }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('BRL'),
    originalAmount: integer('original_amount'),
    originalCurrency: text('original_currency'),
    fxRate: real('fx_rate'),
    isInternational: integer('is_international', { mode: 'boolean' }).notNull().default(false),
    purchaseDate: text('purchase_date'),
    processingDate: text('processing_date'),
    postingDate: text('posting_date'),
    cardId: text('card_id').references(() => cards.id),
    plasticId: text('plastic_id').references(() => cardPlastics.id),
    statementId: text('statement_id').references(() => statements.id),
    accountId: text('account_id').references(() => accounts.id),
    personId: text('person_id').references(() => people.id),
    /** Quem definiu a pessoa: importação (padrão), regra ou usuário (regra não muda). */
    personSource: text('person_source', { enum: ['default', 'rule', 'user'] })
      .notNull()
      .default('default'),
    competenceDate: text('competence_date').notNull(),
    descriptionRaw: text('description_raw').notNull(),
    merchantId: text('merchant_id').references(() => merchants.id),
    counterparty: text('counterparty'),
    categoryId: text('category_id').references(() => categories.id),
    categoryStatus: text('category_status', { enum: ['none', 'suggested', 'confirmed'] })
      .notNull()
      .default('none'),
    categorySource: text('category_source', { enum: ['rule', 'history', 'ai', 'user'] }),
    categoryConfidence: real('category_confidence'),
    installmentGroupId: text('installment_group_id').references(() => installmentGroups.id),
    installmentNumber: integer('installment_number'),
    installmentTotal: integer('installment_total'),
    relatedTransactionId: text('related_transaction_id'),
    /** Lote que criou a transação (desfazer importação); nulo para lançamentos manuais. */
    importBatchId: text('import_batch_id').references(() => importBatches.id),
    treatment: text('treatment', { enum: TREATMENTS }).notNull().default('personal'),
    treatmentSource: text('treatment_source', { enum: ['default', 'rule', 'user'] })
      .notNull()
      .default('default'),
    treatmentRuleId: text('treatment_rule_id'),
    treatmentLocked: integer('treatment_locked', { mode: 'boolean' }).notNull().default(false),
    reviewStatus: text('review_status', { enum: ['pending', 'reviewed'] })
      .notNull()
      .default('reviewed'),
    reconciliationStatus: text('reconciliation_status', { enum: ['single', 'matched', 'manual'] })
      .notNull()
      .default('single'),
    notes: text('notes'),
    ...stamps,
    ...softDelete,
    /**
     * Quem fez a exclusão lógica: o usuário (a reimportação respeita e não recria) ou o desfazer de uma
     * importação (a reimportação recria).
     */
    deletedBy: text('deleted_by', { enum: ['user', 'import_undo', 'split_parent'] }),
    /**
     * Desmembramento: a parte aponta para o lançamento original. A parte ocupa o mesmo lugar do original
     * (conta/cartão, fatura, datas, sentido) e o valor dela sai do original, então os totais continuam os do
     * banco. Excluir o original exclui as partes (deletedBy 'split_parent'); restaurar o original as traz.
     */
    splitParentId: text('split_parent_id'),
    /** No original desmembrado: o valor do banco (original + partes ativas = este total, sempre). */
    splitTotalCents: integer('split_total_cents'),
    /** Cobrança recorrente reconhecida (Fase 4.2). */
    recurrenceId: text('recurrence_id'),
  },
  (t) => [
    index('transactions_competence').on(t.competenceDate),
    index('transactions_statement').on(t.statementId),
    index('transactions_account').on(t.accountId),
    index('transactions_import_batch').on(t.importBatchId),
    index('transactions_split_parent').on(t.splitParentId),
  ],
);

export const transactionSources = sqliteTable(
  'transaction_sources',
  {
    transactionId: text('transaction_id')
      .notNull()
      .references(() => transactions.id),
    rawRecordId: text('raw_record_id')
      .notNull()
      .references(() => rawRecords.id),
    role: text('role', { enum: ['primary', 'corroborating'] }).notNull(),
    matchedBy: text('matched_by'),
    score: real('score'),
  },
  (t) => [primaryKey({ columns: [t.transactionId, t.rawRecordId] })],
);

export const transferLinks = sqliteTable('transfer_links', {
  id: id(),
  outTransactionId: text('out_transaction_id')
    .notNull()
    .references(() => transactions.id),
  inTransactionId: text('in_transaction_id')
    .notNull()
    .references(() => transactions.id),
  status: text('status', { enum: ['suggested', 'confirmed', 'rejected'] }).notNull(),
  matchedBy: text('matched_by', { enum: ['rule', 'amount_date', 'user'] }).notNull(),
  score: real('score'),
  ...stamps,
});

export const tags = sqliteTable('tags', {
  id: id(),
  name: text('name').notNull().unique(),
  ...stamps,
});

export const transactionTags = sqliteTable(
  'transaction_tags',
  {
    transactionId: text('transaction_id')
      .notNull()
      .references(() => transactions.id),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id),
  },
  (t) => [primaryKey({ columns: [t.transactionId, t.tagId] })],
);

export const attachments = sqliteTable('attachments', {
  id: id(),
  transactionId: text('transaction_id')
    .notNull()
    .references(() => transactions.id),
  pathEncrypted: text('path_encrypted').notNull(),
  sha256: text('sha256').notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  ...stamps,
  ...softDelete,
});

export const rules = sqliteTable('rules', {
  id: id(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['exclusion', 'dependent', 'categorization', 'review'] }).notNull(),
  priority: integer('priority').notNull().default(100),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
  conditionsJson: text('conditions_json').notNull(),
  actionsJson: text('actions_json').notNull(),
  applyMode: text('apply_mode', { enum: ['retroactive', 'future_only'] }).notNull(),
  effectiveFrom: text('effective_from'),
  justification: text('justification'),
  ...stamps,
  ...softDelete,
});

export const ruleApplications = sqliteTable('rule_applications', {
  id: id(),
  ruleId: text('rule_id')
    .notNull()
    .references(() => rules.id),
  ruleVersion: integer('rule_version').notNull(),
  transactionId: text('transaction_id')
    .notNull()
    .references(() => transactions.id),
  action: text('action').notNull(),
  beforeJson: text('before_json'),
  afterJson: text('after_json'),
  appliedAt: text('applied_at').notNull().default(now),
  revertedAt: text('reverted_at'),
  /** Quem desfez: mudança na regra (reaplica se voltar a valer) ou o usuário (não reaplica). */
  revertedBy: text('reverted_by', { enum: ['rule_change', 'user'] }),
});

export const reviewQueue = sqliteTable('review_queue', {
  id: id(),
  transactionId: text('transaction_id').references(() => transactions.id),
  rawRecordId: text('raw_record_id').references(() => rawRecords.id),
  statementId: text('statement_id').references(() => statements.id),
  accountId: text('account_id').references(() => accounts.id),
  importBatchId: text('import_batch_id').references(() => importBatches.id),
  /** Contexto para quem revisa (linha da planilha, valores esperados…); sem conteúdo bancário além do necessário. */
  detailJson: text('detail_json'),
  reason: text('reason', {
    enum: [
      'low_confidence',
      'rule_review',
      'possible_duplicate',
      'unknown_plastic',
      'statement_mismatch',
      'missing_in_reimport',
      'content_changed',
      'unmatched_refund',
      'incoming_pix',
      'possible_own_transfer',
      'late_fees',
      'balance_mismatch',
      'ai_category_suggestion',
    ],
  }).notNull(),
  status: text('status', { enum: ['open', 'resolved', 'dismissed'] })
    .notNull()
    .default('open'),
  resolutionJson: text('resolution_json'),
  ...stamps,
});

export const categorySuggestions = sqliteTable('category_suggestions', {
  id: id(),
  transactionId: text('transaction_id')
    .notNull()
    .references(() => transactions.id),
  source: text('source', { enum: ['history', 'ai'] }).notNull(),
  categoryId: text('category_id')
    .notNull()
    .references(() => categories.id),
  confidence: real('confidence').notNull(),
  model: text('model'),
  requestBatchId: text('request_batch_id'),
  // superseded: sugestão pendente descartada para a IA refazer (não conta como recusa).
  status: text('status', { enum: ['pending', 'accepted', 'rejected', 'auto_applied', 'superseded'] })
    .notNull()
    .default('pending'),
  decidedAt: text('decided_at'),
  ...stamps,
});

export const notifications = sqliteTable('notifications', {
  id: id(),
  kind: text('kind', {
    enum: ['review', 'ai_suggestion', 'late_fee', 'stale_import', 'total_mismatch', 'goal'],
  }).notNull(),
  refTable: text('ref_table'),
  refId: text('ref_id'),
  createdAt: text('created_at').notNull().default(now),
  readAt: text('read_at'),
});

/**
 * Aparelho pareado (Fase 2). O token só existe no aparelho; aqui fica o hash. Revogar não apaga a linha, para
 * a trilha das capturas que ele mandou continuar legível.
 */
export const devices = sqliteTable('devices', {
  id: id(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  /** Celular (captura de notificações) ou computador (robô de faturas, Fase 3). */
  kind: text('kind', { enum: ['android', 'desktop'] })
    .notNull()
    .default('android'),
  /** Atualizado no máximo uma vez por hora (cada atualização vai para a auditoria). */
  lastSeenAt: text('last_seen_at'),
  revokedAt: text('revoked_at'),
  ...stamps,
});

/**
 * Acesso concedido ao conector do Claude (MCP). Só os hashes dos tokens ficam guardados; revogar encerra o
 * acesso na hora.
 */
export const mcpGrants = sqliteTable('mcp_grants', {
  id: id(),
  name: text('name').notNull(),
  /** `read` só consulta; `write` também categoriza, revisa e desfaz. */
  scope: text('scope', { enum: ['read', 'write'] }).notNull(),
  accessHash: text('access_hash').notNull().unique(),
  accessExpiresAt: text('access_expires_at').notNull(),
  refreshHash: text('refresh_hash').notNull().unique(),
  /** O refresh anterior: reapresentado fora da janela de repetição, revoga o acesso. */
  prevRefreshHash: text('prev_refresh_hash'),
  rotatedAt: text('rotated_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
  ...stamps,
});

/**
 * Interpretação mutável de uma notificação capturada; o conteúdo bruto fica no `raw_record` (imutável). Um
 * parser melhor reprocessa a linha sem tocar no bruto.
 */
export const captures = sqliteTable(
  'captures',
  {
    /** ULID gerado no aparelho: é a chave do envio idempotente. */
    id: id(),
    rawRecordId: text('raw_record_id')
      .notNull()
      .references(() => rawRecords.id),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id),
    packageName: text('package_name').notNull(),
    postedAt: text('posted_at').notNull(),
    status: text('status', { enum: ['purchase', 'pix_out', 'pix_in', 'unrecognized', 'ignored'] }).notNull(),
    parser: text('parser'),
    parserVersion: integer('parser_version'),
    amountCents: integer('amount_cents'),
    merchant: text('merchant'),
    cardLast4: text('card_last4'),
    /** Nome do cartão na carteira (Samsung Wallet), quando o aviso não traz o final. */
    cardLabel: text('card_label'),
    /** Banco do aviso ('itau', 'nubank'): ajuda a achar a conta do Pix. */
    institution: text('institution'),
    transactionId: text('transaction_id').references(() => transactions.id),
    ...stamps,
  },
  (t) => [index('captures_posted').on(t.postedAt), uniqueIndex('captures_raw').on(t.rawRecordId)],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * Segredos de integrações (ex.: token do Google Drive). Ficam no banco cifrado, fora da auditoria (o histórico
 * é imutável e guardaria o segredo para sempre) e fora da exportação. O que é rastreável (conectar, desconectar,
 * pasta) vai em `settings`, que é auditada.
 */
export const secrets = sqliteTable('secrets', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(now),
});

/** Conector Lead3T: o que já foi enviado de cada crédito e o que a pessoa liberou. */
export const lead3tItems = sqliteTable('lead3t_items', {
  /** Sem chave estrangeira: o crédito pode sumir, e o Lead3T ainda precisa ser avisado. */
  transactionId: text('transaction_id').primaryKey(),
  /** Crédito sem pagador identificado que a pessoa mandou enviar. */
  releasedAt: text('released_at'),
  /** Exatamente o que o Lead3T recebeu; nulo se nunca foi (ou se foi retirado de lá). */
  payloadJson: text('payload_json'),
  /** Conexão nova: manda de novo mesmo sem mudança (o Lead3T não duplica). */
  resend: integer('resend', { mode: 'boolean' }).notNull().default(false),
  sentAt: text('sent_at'),
});

/** Conector Lead3T: um registro por envio entregue. */
export const lead3tLog = sqliteTable('lead3t_log', {
  id: id(),
  at: text('at').notNull().default(now),
  created: integer('created').notNull(),
  updated: integer('updated').notNull(),
  removed: integer('removed').notNull(),
  first: integer('first', { mode: 'boolean' }).notNull().default(false),
  queuedSince: text('queued_since'),
});

/** Append-only: triggers bloqueiam UPDATE e DELETE. */
export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    action: text('action', { enum: ['insert', 'update', 'delete'] }).notNull(),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    actor: text('actor').notNull(),
    at: text('at').notNull().default(now),
  },
  (t) => [index('audit_entity').on(t.entity, t.entityId)],
);

/** Uma linha (id = 1) com o ator da escrita em curso; lida pelos triggers de auditoria. */
export const auditContext = sqliteTable('audit_context', {
  id: integer('id').primaryKey(),
  actor: text('actor').notNull(),
});

/**
 * Execução do robô de faturas no computador (Fase 3). Só passos e contagens: nenhum valor, descrição ou
 * conteúdo de página do banco.
 */
export const automationRuns = sqliteTable(
  'automation_runs',
  {
    id: id(),
    deviceId: text('device_id')
      .notNull()
      .references(() => devices.id),
    trigger: text('trigger', { enum: ['schedule', 'manual'] }).notNull(),
    status: text('status', {
      enum: ['running', 'ok', 'nothing_to_do', 'needs_human', 'aborted', 'failed'],
    }).notNull(),
    /** Último passo alcançado (nome técnico, ex.: `login`, `statement_list`). */
    step: text('step'),
    /** Código do motivo quando não terminou bem (ex.: `login_timeout`, `forbidden_page`). */
    reason: text('reason'),
    filesDownloaded: integer('files_downloaded').notNull().default(0),
    filesImported: integer('files_imported').notNull().default(0),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    ...stamps,
  },
  (t) => [index('automation_runs_started').on(t.startedAt)],
);

/**
 * Histórico de rentabilidade que o Itaú mostra (#25), um registro por mês: rentabilidade efetiva e ajustada em %,
 * índices do mês (CDI, dólar, Ibovespa, inflação, poupança), quanto rendeu em centavos e os saldos bruto e líquido.
 * `partialUntil` marca o mês corrente, ainda sem fechar (data até onde o banco calculou).
 */
export const investmentReturns = sqliteTable(
  'investment_returns',
  {
    id: id(),
    institution: text('institution').notNull(),
    /** AAAA-MM. */
    month: text('month').notNull(),
    effectivePct: real('effective_pct'),
    adjustedPct: real('adjusted_pct'),
    cdiPct: real('cdi_pct'),
    dollarPct: real('dollar_pct'),
    ibovespaPct: real('ibovespa_pct'),
    inflationPct: real('inflation_pct'),
    savingsPct: real('savings_pct'),
    yieldCents: integer('yield_cents'),
    grossCents: integer('gross_cents'),
    netCents: integer('net_cents'),
    partialUntil: text('partial_until'),
    ...stamps,
  },
  (t) => [uniqueIndex('investment_returns_month').on(t.institution, t.month)],
);

/**
 * Posição dos investimentos lida pelo robô (uma por leitura): total e, em `payload_json`, cada aplicação com o
 * grupo e o valor. Guarda o histórico para acompanhar a evolução depois.
 */
export const bankPositions = sqliteTable(
  'bank_positions',
  {
    id: id(),
    institution: text('institution').notNull(),
    asOfDate: text('as_of_date').notNull(),
    totalCents: integer('total_cents').notNull(),
    payloadJson: text('payload_json').notNull(),
    importBatchId: text('import_batch_id').references(() => importBatches.id),
    ...stamps,
  },
  (t) => [index('bank_positions_date').on(t.institution, t.asOfDate)],
);

/**
 * Cobrança recorrente (assinatura, mensalidade, conta fixa) detectada no histórico ou marcada pelo usuário
 * (Fase 4.2). Os lançamentos ligados apontam para ela por `transactions.recurrence_id`.
 */
export const recurrences = sqliteTable('recurrences', {
  id: id(),
  name: text('name').notNull(),
  merchantId: text('merchant_id').references(() => merchants.id),
  cardId: text('card_id').references(() => cards.id),
  accountId: text('account_id').references(() => accounts.id),
  direction: text('direction', { enum: ['debit', 'credit'] })
    .notNull()
    .default('debit'),
  cadence: text('cadence', { enum: ['weekly', 'monthly', 'yearly'] }).notNull(),
  /** Valor típico (mediana das últimas ocorrências), em centavos. */
  amountCents: integer('amount_cents').notNull(),
  lastDate: text('last_date'),
  nextDate: text('next_date'),
  status: text('status', { enum: ['suggested', 'active', 'ignored', 'ended'] }).notNull(),
  source: text('source', { enum: ['detected', 'user'] }).notNull(),
  ...stamps,
});

/** Sugestão dispensada pelo usuário (ex.: regra aprendida), para não voltar a aparecer. */
export const suggestionDismissals = sqliteTable('suggestion_dismissals', {
  key: text('key').primaryKey(),
  ...stamps,
});

/**
 * Metas: limite de despesa (total ou de categorias somadas) ou alvo de receita por ciclo, alinhado ao
 * fechamento das faturas (`settings.goals`). Arquivar tira da lista sem apagar o histórico.
 */
export const goals = sqliteTable('goals', {
  id: id(),
  kind: text('kind', { enum: ['spending_total', 'income', 'category'] }).notNull(),
  name: text('name').notNull(),
  /** Categorias (com as subcategorias delas) somadas, em JSON; vazio fora das metas de categoria. */
  categoryIdsJson: text('category_ids_json').notNull().default('[]'),
  /** Valor base de cada ciclo, em centavos. */
  amountCents: integer('amount_cents').notNull(),
  status: text('status', { enum: ['active', 'archived'] })
    .notNull()
    .default('active'),
  source: text('source', { enum: ['user', 'suggestion'] })
    .notNull()
    .default('user'),
  ...stamps,
});

/** Alvo de uma meta num ciclo (`YYYY-MM`, o mês em que fecha), com o ajuste único do ciclo. */
export const goalCycles = sqliteTable(
  'goal_cycles',
  {
    id: id(),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id),
    cycle: text('cycle').notNull(),
    targetCents: integer('target_cents').notNull(),
    /** Alvo antes do ajuste do ciclo. */
    originalCents: integer('original_cents'),
    adjustedAt: text('adjusted_at'),
    ...stamps,
  },
  (t) => [uniqueIndex('goal_cycles_goal_cycle').on(t.goalId, t.cycle)],
);

/** Sugestões do fechamento de um ciclo (nova meta ou novo valor), para aceitar ou recusar. */
export const goalSuggestions = sqliteTable(
  'goal_suggestions',
  {
    id: id(),
    /** Ciclo fechado que originou a sugestão. */
    cycle: text('cycle').notNull(),
    /** Assunto (ex.: `new:cat:<id>`, `lower:<meta>`): recusado, não volta por 3 ciclos. */
    key: text('key').notNull(),
    kind: text('kind', { enum: ['new_goal', 'change_target'] }).notNull(),
    goalId: text('goal_id').references(() => goals.id),
    payloadJson: text('payload_json').notNull(),
    title: text('title').notNull(),
    detail: text('detail'),
    source: text('source', { enum: ['heuristic', 'ai'] })
      .notNull()
      .default('heuristic'),
    status: text('status', { enum: ['pending', 'accepted', 'rejected'] })
      .notNull()
      .default('pending'),
    decidedAt: text('decided_at'),
    ...stamps,
  },
  (t) => [uniqueIndex('goal_suggestions_cycle_key').on(t.cycle, t.key)],
);

/**
 * Visitas da Linha do tempo do Google (importadas por você em Mais › Dados): só onde e quando você esteve
 * parado, para ajudar a categorizar o gasto do dia. Trajetos e sinais brutos do arquivo não são guardados.
 */
export const placeVisits = sqliteTable(
  'place_visits',
  {
    id: id(),
    /** Início e fim com o fuso do arquivo (ISO). */
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    /** Dia local (AAAA-MM-DD) do início, para cruzar com os lançamentos. */
    day: text('day').notNull(),
    placeId: text('place_id'),
    /** Tipo dado pelo Google (casa, trabalho, desconhecido…). */
    semanticType: text('semantic_type'),
    /** Nome do lugar, quando o arquivo traz (formato antigo do Takeout). */
    name: text('name'),
    address: text('address'),
    lat: real('lat'),
    lng: real('lng'),
    probability: real('probability'),
    ...stamps,
  },
  (v) => [
    uniqueIndex('place_visits_start_place').on(v.startTime, v.placeId),
    index('place_visits_day').on(v.day),
  ],
);

/**
 * Nome dos lugares da Linha do tempo, buscado na Places API do Google com a chave da pessoa (o arquivo novo
 * só traz o placeId). Um por lugar, buscado uma vez; `found` = 0 quando o Google não conhece mais o lugar.
 * Fora da auditoria, como as visitas.
 */
export const places = sqliteTable('places', {
  placeId: text('place_id').primaryKey(),
  name: text('name'),
  address: text('address'),
  /** Tipo do lugar em português ("Supermercado", "Posto de gasolina"). */
  kind: text('kind'),
  found: integer('found', { mode: 'boolean' }).notNull(),
  fetchedAt: text('fetched_at').notNull().default(now),
});
