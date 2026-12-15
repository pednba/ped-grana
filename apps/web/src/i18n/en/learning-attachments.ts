/** Inglês: sugestões de regra aprendidas (4.3) e comprovantes (4.5). Chave = texto original em português. */
export default {
  // Sugestões de regra
  'Criar regra para {merchant}?': 'Create a rule for {merchant}?',
  'Você escolheu “{category}” {n} vezes.': 'You picked “{category}” {n} times.',
  '{n} lançamento de “{name}”': '{n} transaction from “{name}”',
  '{n} lançamentos de “{name}”': '{n} transactions from “{name}”',
  'todos já nesta categoria': 'all already in this category',
  '{n} muda · soma {total}': '{n} changes · total {total}',
  '{n} mudam · soma {total}': '{n} change · total {total}',
  'Criar regra': 'Create rule',
  'Regra criada para {merchant}.': 'Rule created for {merchant}.',
  'Regra criada.': 'Rule created.',
  'Vale para os próximos lançamentos; para mudar ou desligar, vá em Mais › Regras.':
    'It applies to upcoming transactions; to change or turn it off, go to More › Rules.',
  Dispensar: 'Dismiss',
  'Sugestões de regra': 'Rule suggestions',
  '“{merchant}” → {category}': '“{merchant}” → {category}',
  'sugestão inválida': 'invalid suggestion',

  // Comprovantes
  Comprovantes: 'Receipts',
  'Tirar foto': 'Take photo',
  'Anexar foto ou PDF': 'Attach photo or PDF',
  'Ver {name}': 'View {name}',
  'Baixar {name}': 'Download {name}',
  'Remover mesmo?': 'Really remove?',
  'O comprovante passa de 10 MB.': 'The receipt is over 10 MB.',
  'comprovante não encontrado': 'receipt not found',
  'lançamento excluído; restaure-o antes de anexar': 'transaction deleted; restore it before attaching',
  'o comprovante passa de 10 MB': 'the receipt is over 10 MB',
  'formato não aceito: envie foto (JPEG, PNG, WebP, HEIC) ou PDF':
    'format not accepted: send a photo (JPEG, PNG, WebP, HEIC) or PDF',
  'este comprovante já está anexado ao lançamento': 'this receipt is already attached to the transaction',
  'espaço de comprovantes esgotado (300 MB)': 'receipt storage is full (300 MB)',
  'o arquivo do comprovante não está no servidor': 'the receipt file is not on the server',
  'comprovante danificado ou de outro banco': 'receipt damaged or from another database',
} satisfies Record<string, string>;
