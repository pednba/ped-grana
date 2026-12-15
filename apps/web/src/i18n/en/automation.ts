/** Inglês: automação no computador (robô de faturas, Fase 3). Chave = texto original em português. */
export default {
  'Automação (computador)': 'Automation (computer)',
  'O app do computador abre o site do Itaú, entra com o acesso guardado só nele (confirmações no celular, iToken e captcha são sempre seus), baixa o extrato da conta e as faturas que faltam, lê a posição dos investimentos e manda para cá. Ele só lê: nunca paga, transfere nem resgata.':
    'The computer app opens the Itaú website, signs in with the access stored only on it (phone confirmations, iToken and captcha are always yours), downloads the account statement and the missing card bills, reads the investment position and sends them here. It only reads: it never pays, transfers or redeems.',
  // Investimentos (posição consolidada)
  'Produtos no Itaú': 'Itaú products',
  'leitura de {d}': 'read on {d}',
  'O saldo desta conta passa a ser a soma dos produtos marcados, a cada leitura do robô. Não confunda com as aplicações e resgates do extrato: esses são transferências entre contas.':
    'This account balance becomes the sum of the checked products, at every robot reading. Not to be confused with the statement deposits and redemptions: those are transfers between accounts.',
  'Fora da última leitura': 'Not in the last reading',
  'em {conta}': 'in {conta}',
  'Soma marcada: {v}': 'Checked total: {v}',
  'Salvar produtos': 'Save products',
  'Investimentos: leitura de {d}, total {v}.': 'Investments: read on {d}, total {v}.',
  '{n} produto ainda sem conta: ligue em Contas, na conta de investimento.':
    '{n} product without an account yet: link it in Accounts, on the investment account.',
  '{n} produtos ainda sem conta: ligue em Contas, na conta de investimento.':
    '{n} products without an account yet: link them in Accounts, on the investment account.',
  'Nenhuma execução ainda.': 'No runs yet.',
  'Último resultado:': 'Last result:',
  Execuções: 'Runs',
  agendada: 'scheduled',
  '{n} arquivo baixado': '{n} file downloaded',
  '{n} arquivos baixados': '{n} files downloaded',
  '{n} importado': '{n} imported',
  '{n} importados': '{n} imported',
  'passo: {step}': 'step: {step}',
  // Status
  'em andamento': 'running',
  concluída: 'done',
  'nada a buscar': 'nothing to fetch',
  'precisa de você': 'needs you',
  interrompida: 'interrupted',
  falhou: 'failed',
  // Motivos
  'O login no banco não foi concluído a tempo.': 'The bank sign-in was not completed in time.',
  'A página tinha termos de pagamento ou transferência: o robô parou sem mexer em nada.':
    'The page mentioned payment or transfer: the robot stopped without touching anything.',
  'O navegador saiu dos endereços permitidos: o robô parou.':
    'The browser left the allowed addresses: the robot stopped.',
  'A página do banco mudou; o robô precisa de ajuste.': 'The bank page changed; the robot needs an update.',
  'Não foi possível baixar um arquivo do banco.': 'Could not download a file from the bank.',
  'Não foi possível enviar um arquivo ao servidor.': 'Could not send a file to the server.',
  'Microsoft Edge não encontrado neste computador.': 'Microsoft Edge not found on this computer.',
  'Cancelada por você.': 'Cancelled by you.',
  'Esta tela do banco ainda não foi mapeada (falta a sessão de reconhecimento).':
    'This bank screen has not been mapped yet (the walkthrough session is missing).',
  // Este computador
  'Este computador': 'This computer',
  Computador: 'Computer',
  computador: 'computer',
  'Este computador ainda não está pareado. Pareie para o robô poder enviar as faturas.':
    'This computer is not paired yet. Pair it so the robot can send the statements.',
  'Nome do computador': 'Computer name',
  'Parear este computador': 'Pair this computer',
  'Este computador está pareado.': 'This computer is paired.',
  atenção: 'warning',
  'Buscar no Itaú agora': 'Fetch from Itaú now',
  'O robô está rodando…': 'The robot is running…',
  Agendador: 'Scheduler',
  'Buscar extrato e faturas uma vez por dia': 'Fetch account and card statements once a day',
  'Abrir com o Windows (fica na bandeja, para a busca diária rodar sem você abrir o app)':
    'Open with Windows (stays in the tray, so the daily fetch runs without you opening the app)',
  'A partir de': 'Starting at',
  'Na primeira vez que você usar o computador depois deste horário.':
    'The first time you use the computer after this time.',
  'Desparear este computador': 'Unpair this computer',
  'Para cortar o acesso no servidor também, revogue o computador na lista de aparelhos.':
    'To cut its access on the server too, revoke the computer in the device list.',
  '{n} cartão não foi achado no Itaú: confira o final em Contas.':
    '{n} card was not found at Itaú: check its last digits in Accounts.',
  '{n} cartões não foram achados no Itaú: confira os finais em Contas.':
    '{n} cards were not found at Itaú: check their last digits in Accounts.',
  'cartão sem final': 'card without last digits',
  '{card} (final {last4})': '{card} (ending {last4})',
  'final {last4}': 'ending {last4}',
  'Não achado no Itaú: {cards}. Confira o final principal em Contas.':
    'Not found at Itaú: {cards}. Check the main last digits in Accounts.',
} satisfies Record<string, string>;
