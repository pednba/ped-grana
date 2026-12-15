# PED Grana — app do computador

App Electron da Fase 3 (ver `docs/documento interno`, seção 9): fica na bandeja, abre a UI do servidor numa
janela e roda o robô de faturas (`@ped/automation`) com o Microsoft Edge instalado. O instalador fica
para a Fase 5; por enquanto roda a partir do repositório.

## Rodar no Windows

1. Instale o Node 22+, o pnpm e o Microsoft Edge (já vem no Windows), e conecte o computador à Tailscale.
2. No repositório:
   ```powershell
   pnpm install
   pnpm --filter @ped/desktop exec node node_modules/electron/install.js   # baixa o Electron
   pnpm --filter @ped/desktop start
   ```
   O pnpm deste repositório não roda scripts de instalação, por isso o download do Electron é manual.
   `start` compila `@ped/automation` e o app (`tsc`) e abre o Electron.
3. Servidor: defina `PED_SERVER_URL` (ex.: `https://grana.example.com:8443`) ou `serverUrl` em
   `%APPDATA%\@ped\desktop\settings.json`. Sem endereço, o app avisa e fecha.
4. Pareie em Mais › Aparelhos na própria janela. O token do aparelho é guardado cifrado pelo Windows
   (`safeStorage`/DPAPI) em `device-token.bin`; sem criptografia do sistema, o app se recusa a guardá-lo.

## Atualização automática

O zip (`scripts/build-desktop.sh`) sobe pelo `resources/app/boot.js`, que escolhe entre o app do zip e a
versão baixada em `%APPDATA%\PED Grana\updates\<versão>\`. O mesmo build publica os arquivos do app e
um `manifest.json` (versão, Electron, SHA-256 de cada arquivo) em `<dataDir>/desktop/app/`, servidos só a
computadores pareados (`GET /api/device/desktop/update` e `/files/*`).

- 30 s depois de abrir e a cada 6 h: se houver versão nova, baixa só os arquivos que mudaram, confere
  tamanho e SHA-256 e só então aponta `updates/current.json` para ela.
- Reabre sozinho (`--ped-updated`, direto na bandeja) quando o robô está parado e a janela fechada.
- Versão que não chega a abrir 3 vezes seguidas é abandonada; volta ao app do zip. Um zip instalado mais
  novo que a versão baixada sempre vence.
- Electron diferente não dá para trocar por arquivos: o app avisa que é preciso baixar o zip de novo.
- A cada abertura o app grava o atalho "PED Grana" no Menu Iniciar com o AppUserModelID dele; com isso os
  avisos do Windows saem com o nome do app, e não "Electron".

## Uso

- **Bandeja**: Abrir, Buscar no Itaú agora, Já entrei no Itaú, Modo reconhecimento (Itaú), Sair. Fechar a
  janela só a esconde.
- **Agenda** (Mais › Automação): no máximo uma vez por dia, na primeira inatividade depois da hora
  escolhida, ou ao desbloquear o Windows. Com a tela bloqueada, só roda se o acesso ao Itaú estiver
  salvo (login automático); se o banco pedir confirmação, para e tenta uma vez quando você voltar. O
  computador precisa estar ligado e sem suspender. Se não houver nada a buscar, o Edge nem abre.
- **Login**: o robô abre o Edge visível, sem perfil, na página do Itaú, e avisa. Você entra (senha e
  confirmação no app) e clica na notificação ou em "Já entrei no Itaú". Sem confirmação em 5 minutos, a
  execução termina como "precisa de você".
- **Modo reconhecimento**: você navega à vontade no Edge aberto; ao fechá-lo, fica em
  `Documentos\PED Grana\reconhecimento-itau-….json` só o caminho das URLs e os nomes de links e botões
  (números e valores trocados por `#`). Revise o arquivo antes de compartilhar.

Enquanto a sessão de reconhecimento não acontece, o robô para logo depois do login com o motivo
`not_mapped`: os _page objects_ do Itaú não foram escritos às cegas.
