/** Inglês: automação no computador (robô de faturas, Fase 3). Chave = texto original em português. */
export default {
  'Automação (computador)': 'Automation (computer)',
  'O app do computador abre o site do Itaú para você fazer o login (senha e confirmação são sempre suas), baixa as faturas que faltam e manda para cá. Ele só lê: nunca paga nem transfere.':
    'The computer app opens the Itaú website for you to sign in (the password and confirmation are always yours), downloads the missing statements and sends them here. It only reads: it never pays or transfers.',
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
  'Buscar faturas agora': 'Fetch statements now',
  'O robô está rodando…': 'The robot is running…',
  Agendador: 'Scheduler',
  'Buscar faturas uma vez por dia': 'Fetch statements once a day',
  'A partir de': 'Starting at',
  'Na primeira vez que você usar o computador depois deste horário.':
    'The first time you use the computer after this time.',
  'Desparear este computador': 'Unpair this computer',
  'Para cortar o acesso no servidor também, revogue o computador na lista de aparelhos.':
    'To cut its access on the server too, revoke the computer in the device list.',
} satisfies Record<string, string>;
