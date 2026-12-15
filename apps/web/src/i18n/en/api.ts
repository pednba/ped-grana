/**
 * Inglês: mensagens de erro do servidor (body.error), das validações de @ped/shared e dos leitores de
 * arquivo (FormatError). Chave = texto exato do servidor; mensagens com valores interpolados ficam de fora.
 */
export default {
  'o arquivo não é um JSON da Linha do tempo': 'the file is not a Timeline JSON',
  'não achei visitas no arquivo: exporte a Linha do tempo pelo app do Google Maps':
    'no visits found in the file: export the Timeline from the Google Maps app',
  'o resumo expirou: escolha o arquivo de novo': 'the summary expired: choose the file again',
  'dia inválido': 'invalid day',
  'espere o lote em andamento terminar': 'wait for the batch in progress to finish',
  'escreva o que a IA deve saber': 'write what the AI should know',
  // errors.ts (genéricas)
  'dados inválidos': 'invalid data',
  'referência inválida': 'invalid reference',
  'já existe um registro igual': 'an identical record already exists',
  'erro interno': 'internal error',
  'o registro foi alterado em outro lugar; recarregue e tente de novo':
    'the record was changed elsewhere; reload and try again',
  'não encontrado': 'not found',

  // notFound(...) e "... não encontrada"
  'registro não encontrado': 'record not found',
  'backup não encontrado': 'backup not found',
  'alteração não encontrado': 'change not found',
  'aparelho não encontrado': 'device not found',
  'arquivo não encontrado': 'file not found',
  'importação não encontrado': 'import not found',
  'conta não encontrado': 'account not found',
  'acerto de saldo não encontrado': 'balance adjustment not found',
  'cartão não encontrado': 'card not found',
  'categoria não encontrado': 'category not found',
  'tag não encontrado': 'tag not found',
  'aplicação não encontrado': 'rule run not found',
  'regra não encontrado': 'rule not found',
  'pessoa não encontrado': 'person not found',
  'vínculo não encontrado': 'link not found',
  'lançamento não encontrado': 'transaction not found',
  'item de revisão não encontrado': 'review item not found',
  'pessoa não encontrada': 'person not found',
  'categoria não encontrada': 'category not found',
  'tag não encontrada': 'tag not found',
  'conta não encontrada': 'account not found',

  // ai.ts
  'cadastre a chave da API primeiro': 'add the API key first',
  'só subcategorias podem mudar de categoria': 'only subcategories can move to another category',
  'pergunta não encontrada': 'question not found',
  'resposta não encontrada': 'answer not found',
  'opção inexistente': 'no such option',
  'escreva a resposta': 'write the answer',
  'escolha uma opção ou escreva': 'pick an option or write',
  'A IA não trouxe perguntas desta vez. Tente de novo.': 'The AI brought no questions this time. Try again.',
  'ligue a categorização por IA primeiro': 'turn on AI categorization first',
  'a categoria sugerida foi excluída': 'the suggested category was deleted',
  'a Anthropic recusou a chave; confira e cadastre de novo':
    'Anthropic rejected the key; check it and add it again',
  'a chave não tem permissão para usar a API': 'the key isn’t allowed to use the API',
  'limite de uso da API atingido; tento de novo mais tarde': 'API usage limit reached; I’ll try again later',
  'sem conexão com a Anthropic; tento de novo mais tarde': 'no connection to Anthropic; I’ll try again later',
  'falha inesperada ao falar com a Anthropic': 'unexpected failure talking to Anthropic',

  // android.ts
  'APK ainda não publicado': 'APK not published yet',

  // backup.ts
  'arquivo de backup inválido ou corrompido': 'invalid or corrupted backup file',
  'o backup é de uma versão mais nova do app; atualize o app antes de restaurar':
    'the backup is from a newer version of the app; update the app before restoring',
  'o banco dentro do backup está danificado': 'the database inside the backup is damaged',
  'não foi possível abrir o banco do backup': 'couldn’t open the backup database',

  // categorize.ts
  'tratamento inválido': 'invalid treatment',
  'esta alteração já foi desfeita': 'this change has already been undone',

  // devices.ts
  'servidor trancado: entre no app para destravar': 'server locked: sign in to the app to unlock it',
  'aparelho não pareado ou revogado': 'device not paired or revoked',

  // drive.ts
  'app bloqueado': 'app locked',
  'conecte o Google Drive primeiro': 'connect Google Drive first',
  'informe o Client secret': 'enter the Client secret',
  'informe o Client ID e o secret primeiro': 'enter the Client ID and secret first',
  'ainda não há backup; faça um primeiro': 'there’s no backup yet; make one first',

  // imports
  'nome de arquivo inválido': 'invalid file name',
  'arquivo vazio': 'empty file',
  'este arquivo já foi importado': 'this file has already been imported',
  'escolha a conta deste extrato': 'choose the account for this statement',
  'só importações confirmadas podem ser desfeitas': 'only confirmed imports can be undone',
  'há uma importação mais recente desta fatura/conta; desfaça aquela primeiro':
    'there’s a newer import for this bill/account; undo that one first',
  'um lançamento de outra importação depende desta (estorno ou ajuste vinculado)':
    'a transaction from another import depends on this one (linked refund or adjustment)',

  // leitores de arquivo (FormatError)
  'o arquivo não é uma planilha xlsx': 'the file isn’t an xlsx spreadsheet',
  'planilha grande demais': 'spreadsheet too large',
  'não foi possível abrir a planilha xlsx': 'couldn’t open the xlsx spreadsheet',
  'a planilha não tem abas': 'the spreadsheet has no sheets',
  'data inválida': 'invalid date',
  'valor inválido': 'invalid amount',
  'valor em reais não reconhecido': 'amount in reais not recognized',
  'cabeçalho dos lançamentos não encontrado': 'transactions header not found',
  'mês da fatura não reconhecido': 'bill month not recognized',
  'situação/mês da fatura não encontrados': 'bill status/month not found',
  'final do cartão não encontrado': 'card number not found',
  'valor da fatura não encontrado': 'bill amount not found',
  'vencimento não encontrado': 'due date not found',
  'arquivo OFX grande demais': 'OFX file too large',
  'data OFX inválida': 'invalid OFX date',
  'valor OFX ausente': 'missing OFX amount',
  'valor OFX inválido': 'invalid OFX amount',
  'o arquivo não é OFX': 'the file isn’t OFX',
  'OFX de cartão de crédito ainda não é suportado': 'credit card OFX isn’t supported yet',
  'extrato bancário não encontrado no OFX': 'bank statement not found in the OFX',
  'conta não encontrada no OFX': 'account not found in the OFX',
  'lançamento OFX sem FITID ou data': 'OFX transaction without FITID or date',
  'planilha não reconhecida: por enquanto só a fatura do cartão Itaú em Excel':
    'spreadsheet not recognized: for now only the Itaú card bill in Excel',
  'PDF ainda não é suportado: use o Excel da fatura': 'PDF isn’t supported yet: use the bill’s Excel file',
  'formato não reconhecido: envie a fatura em Excel (.xlsx) ou o extrato em OFX':
    'format not recognized: send the bill in Excel (.xlsx) or the statement in OFX',

  // registry.ts
  'a data do acerto não pode ser futura': 'the adjustment date can’t be in the future',
  'subcategorias não podem ter subcategorias': 'subcategories can’t have subcategories',

  // rules.ts
  'esta aplicação já foi desfeita': 'this rule run has already been undone',
  'regra de sistema não pode ser alterada': 'system rules can’t be changed',

  // server.ts
  'aparelho não encontrado ou revogado': 'device not found or revoked',
  'envie o arquivo como application/octet-stream': 'send the file as application/octet-stream',
  'informe a senha do backup': 'enter the backup password',
  'desbloqueie o app antes de restaurar': 'unlock the app before restoring',
  'requisição recusada': 'request refused',
  'sessão expirada': 'session expired',
  'muitas tentativas': 'too many attempts',
  'senha incorreta': 'wrong password',
  'a senha já foi criada': 'the password has already been created',
  'existe um banco sem chaveiro; restaure o backup':
    'there’s a database without a keyring; restore the backup',
  'crie a senha primeiro': 'create the password first',
  'confirme a verificação de segurança e tente de novo': 'complete the security check and try again',
  'não foi possível falar com a Cloudflare; tente de novo': 'couldn’t reach Cloudflare; try again',
  'biometria não reconhecida; entre com a senha': 'biometrics not recognized; sign in with your password',
  'aparelho revogado; entre com a senha': 'device revoked; sign in with your password',
  'senha do backup incorreta': 'wrong backup password',
  'a Cloudflare recusou: confira a Secret key e se este domínio está no widget':
    'Cloudflare refused: check the Secret key and whether this domain is in the widget',

  // transactions.ts
  'cursor inválido': 'invalid cursor',
  'lançamento excluído; restaure antes de editar': 'transaction deleted; restore it before editing',
  'lançamento importado: valor, data e descrição vêm do banco e não mudam':
    'imported transaction: amount, date and description come from the bank and can’t be changed',
  'pagamento de fatura é sempre transferência (regra do sistema)':
    'bill payment is always a transfer (system rule)',
  'lançamento já excluído': 'transaction already deleted',
  'lançamento não está excluído': 'transaction isn’t deleted',
  'excluído ao desfazer a importação; importe o arquivo de novo':
    'deleted when the import was undone; import the file again',

  // transfers.ts
  'só sugestões podem ser confirmadas': 'only suggestions can be confirmed',
  'vínculo já recusado': 'link already rejected',
  'escolha dois lançamentos diferentes': 'choose two different transactions',
  'a saída precisa ser um débito e a entrada um crédito':
    'the outgoing one must be a debit and the incoming one a credit',
  'os valores precisam ser iguais': 'the amounts must be equal',
  'transferência precisa ser entre contas diferentes': 'a transfer must be between different accounts',
  'lançamento já vinculado': 'transaction already linked',
  'este item não é de Pix recebido': 'this item isn’t a received Pix',
  'item já foi revisado': 'item already reviewed',
  'item sem lançamento': 'item without a transaction',
  'o lançamento não é um crédito': 'the transaction isn’t a credit',
  'escolha uma pessoa ativa cadastrada como Terceiro': 'choose an active person set up as Third party',
  'escolha uma despesa reembolsável ou de terceiro': 'choose a reimbursable or third-party expense',
  'o estorno precisa apontar para uma despesa': 'the refund must point to an expense',
  'este Pix não traz o nome de quem enviou; não dá para criar a regra':
    'this Pix doesn’t include the sender’s name; the rule can’t be created',

  // Validações de @ped/shared (zod; o servidor devolve a primeira mensagem inteira)
  'a chave da Anthropic começa com "sk-ant-"': 'the Anthropic key starts with "sk-ant-"',
  'digite APAGAR TUDO para confirmar': 'type APAGAR TUDO to confirm',
  'id ULID inválido': 'invalid ULID id',
  'mês inválido (AAAA-MM)': 'invalid month (YYYY-MM)',
  'o início do período vem depois do fim': 'the start of the period is after the end',
  'informe o nome da pasta': 'enter the folder name',
  'use só o nome da pasta, sem / (o app não cria subpastas)':
    'use just the folder name, without / (the app doesn’t create subfolders)',
  'Client ID do Google inválido': 'invalid Google Client ID',
  'a senha precisa de pelo menos 10 caracteres': 'the password needs at least 10 characters',
  'informe o nome': 'enter the name',
  'use os 4 últimos dígitos': 'use the last 4 digits',
  'escolha a instituição': 'choose the institution',
  'para valer para as próximas, escolha uma categoria': 'to apply to future ones, choose a category',
  'para valer para as próximas, escolha uma pessoa': 'to apply to future ones, choose a person',
  'escolha um tratamento': 'choose a treatment',
  'dê um nome à regra': 'give the rule a name',
  'condição complexa demais': 'condition too complex',
  'escolha ao menos uma ação': 'choose at least one action',
  'ação repetida': 'repeated action',
  'informe a descrição': 'enter the description',
  'informe o valor': 'enter the amount',
  'escolha conta ou cartão, não os dois': 'choose an account or a card, not both',
  'nada para alterar': 'nothing to change',
  'escolha a despesa que foi reembolsada': 'choose the expense that was reimbursed',
  'escolha a pessoa que mandou o Pix': 'choose the person who sent the Pix',
  'só receita, transferência própria e terceiro viram regra':
    'only income, own transfer and third party can become a rule',
  'Site key inválida (começa com 0x)': 'invalid Site key (starts with 0x)',
  'Secret key inválida (começa com 0x)': 'invalid Secret key (starts with 0x)',
  'o Google não respondeu: tente de novo': "Google didn't respond: try again",
  'o Google recusou a chave: confira se ela está certa e se a Places API (New) está ativada no projeto':
    'Google rejected the key: check it and make sure Places API (New) is enabled in the project',
  'o Google limitou as buscas por agora: tente mais tarde': 'Google is limiting lookups right now: try later',
  'cadastre a chave da Places API primeiro': 'add the Places API key first',
  'a busca de nomes já está em andamento': 'a name lookup is already running',
} satisfies Record<string, string>;
