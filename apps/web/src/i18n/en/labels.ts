/** Inglês: rótulos de @ped/shared (tipos, tratamentos, regras, revisão etc.). Chave = texto original em português. */
export default {
  // AI_THRESHOLD_LABELS
  'Aplicar sozinha com 80% de confiança ou mais': 'Apply automatically at 80% confidence or more',
  'Aplicar sozinha com 90% de confiança ou mais': 'Apply automatically at 90% confidence or more',
  'Sempre me perguntar': 'Always ask me',

  // CAPTURE_APP_LABELS (nomes de apps; só o genérico)
  'Itaú Cartões': 'Itaú Cards',

  // CAPTURE_STATUS_LABELS
  'Compra reconhecida': 'Recognized purchase',
  'Não reconhecida': 'Not recognized',
  Ignorada: 'Ignored',

  // CATEGORY_SCOPE_LABELS
  'Só esta': 'Just this one',
  'Todas já importadas': 'All already imported',
  'Todas e as próximas': 'All, including future ones',

  // DASHBOARD_PERSON_LABELS
  Titular: 'Account holder',
  Todos: 'All',
  Dependente: 'Dependent',

  // INCOMING_PIX_LABELS
  Receita: 'Income',
  Reembolso: 'Reimbursement',
  'Transferência própria': 'Own transfer',
  Estorno: 'Refund',
  'De terceiro': 'From a third party',

  // KIND_LABELS
  Compra: 'Purchase',
  Parcela: 'Installment',
  'Ajuste de parcela': 'Installment adjustment',
  'Estorno parcial': 'Partial refund',
  IOF: 'IOF',
  'Estorno de IOF': 'IOF refund',
  Encargo: 'Charge',
  Juros: 'Interest',
  Anuidade: 'Annual fee',
  'Pagamento de fatura': 'Bill payment',
  'Pagamento de conta': 'Utility payment',
  'Pix enviado': 'Pix sent',
  'Pix recebido': 'Pix received',
  'Pix devolvido': 'Pix returned',
  'Transferência enviada': 'Transfer sent',
  'Transferência recebida': 'Transfer received',
  Débito: 'Debit',
  Tarifa: 'Bank fee',
  Imposto: 'Tax',
  Salário: 'Salary',
  Rendimento: 'Yield',
  Aplicação: 'Investment deposit',
  Resgate: 'Withdrawal',
  Cashback: 'Cashback',
  'Ajuste de crédito': 'Credit adjustment',
  Outro: 'Other',

  // REVIEW_REASON_LABELS
  'classificação incerta': 'uncertain classification',
  'regra pediu revisão': 'rule asked for review',
  'possível duplicidade': 'possible duplicate',
  'final de cartão novo': 'new card number',
  'total da fatura não confere': 'bill total doesn’t match',
  'lançamento sumiu na reimportação': 'transaction missing after re-import',
  'lançamento mudou no banco': 'transaction changed at the bank',
  'estorno sem compra correspondente': 'refund with no matching purchase',
  'possível transferência entre contas próprias': 'possible transfer between your own accounts',
  'encargos por atraso': 'late fees',
  'saldo não fecha': 'balance doesn’t add up',
  'sugestão de categoria': 'category suggestion',

  // RULE_ACTION_LABELS
  'Definir tratamento': 'Set treatment',
  'Definir categoria': 'Set category',
  'Definir pessoa': 'Set person',
  'Adicionar tag': 'Add tag',
  'Exigir revisão': 'Require review',

  // RULE_FIELD_LABELS
  Descrição: 'Description',
  Estabelecimento: 'Merchant',
  Contraparte: 'Counterparty',
  'Palavra-chave': 'Keyword',
  Cartão: 'Card',
  'Final do cartão': 'Card number (last 4)',
  Conta: 'Account',
  Pessoa: 'Person',
  Categoria: 'Category',
  Tipo: 'Type',
  Origem: 'Source',
  Sentido: 'Direction',
  Lançamento: 'Transaction',
  Valor: 'Amount',

  // RULE_OP_LABELS
  'é igual a': 'equals',
  contém: 'contains',
  'começa com': 'starts with',
  'casa com (regex)': 'matches (regex)',
  'é um de': 'is one of',
  'maior que': 'greater than',
  'menor que': 'less than',
  entre: 'between',

  // STATEMENT_STATUS_LABELS
  Aberta: 'Open',
  Fechada: 'Closed',
  Paga: 'Paid',
  'Paga em parte': 'Partially paid',

  // TREATMENT_LABELS
  Pessoal: 'Personal',
  Terceiro: 'Third party',
  Reembolsável: 'Reimbursable',
  Transferência: 'Transfer',
  Excluída: 'Excluded',
  Investimento: 'Investment',

  // LABELS.institutionKind
  Banco: 'Bank',
  Corretora: 'Brokerage',
  'Carteira digital': 'Digital wallet',
  Outra: 'Other',

  // LABELS.accountKind
  'Conta corrente': 'Checking account',
  Poupança: 'Savings',
  Investimentos: 'Investments',
  Dinheiro: 'Cash',

  // LABELS.cardStatus
  Ativo: 'Active',
  Bloqueado: 'Blocked',
  Cancelado: 'Cancelled',

  // LABELS.plasticKind
  Físico: 'Physical',
  Adicional: 'Additional',
  'Virtual recorrente': 'Recurring virtual',
  'Virtual temporário': 'Temporary virtual',
} satisfies Record<string, string>;
