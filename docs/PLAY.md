# PED Grana na Google Play (teste interno)

Por que a loja: o Play Protect bloqueia a instalação de APKs baixados fora da loja quando o app lê
notificações (proteção contra fraude). Pelo Play, a instalação e as atualizações passam normalmente.

## 1. Gerar o pacote

```bash
scripts/build-android-play.sh        # → ~/.local/share/ped-grana-android/play/ped-grana-<versão>.aab
```

- Mesma numeração do APK (`0.2.<commits>`); cada envio ao Play precisa de um `versionCode` maior.
- Sai com `DISTRIBUTION=play`: o app se identifica como instalado pela loja e o menu **Mais › App Android**
  (download do APK) some — o Play proíbe app que se atualiza por fora da loja.
- Assinado com a **chave de upload** (a mesma do APK, em `~/.local/share/ped-grana-android/`). Guarde uma
  cópia dela fora da máquina: sem ela, é preciso pedir ao suporte do Play a troca da chave de upload.

## 2. Criar o app no Play Console

1. https://play.google.com/console → conta de desenvolvedor (taxa única, verificação de identidade).
2. **Criar app**: nome "PED Grana", idioma padrão Português (Brasil), **App**, **Gratuito**; aceitar as
   declarações.
3. **Testar e lançar › Teste interno › Criar nova versão**:
   - aceitar a **Assinatura de apps do Google Play** (o Google gera e guarda a chave do app);
   - enviar o `.aab`; nome da versão: o que o script mostrou; notas: "Versão de teste".
4. **Testadores**: criar uma lista com o seu e-mail da conta Google do celular; copiar o **link de
   participação** e abri-lo no celular → "Aceitar" → instalar pela Play Store.

> O app instalado pela loja é assinado pela chave do Google, diferente do APK baixado do servidor: o Android
> não deixa um atualizar o outro. **Desinstale a versão atual antes** (os dados ficam no servidor; depois
> é só entrar, parear o celular de novo em Mais › Celular e capturas e religar a biometria).

## 3. Formulários obrigatórios (Painel › Configurar o app)

**Acesso ao app** — "Todas ou algumas funcionalidades estão restritas": o app usa um servidor próprio
do usuário, numa rede privada; sem servidor não há o que testar. (Exigido de verdade só fora do teste
interno; para produção seria preciso um servidor de demonstração.)

**Anúncios** — Não.

**Classificação do conteúdo** — categoria "Utilitário, produtividade, comunicação ou outro"; respostas
"não" para violência, sexo, linguagem, drogas, jogos de azar, interação entre usuários e compras.

**Público-alvo** — 18 anos ou mais.

**App de notícias / Apps governamentais / Recursos financeiros** — não é notícia nem governo. Em
**Recursos financeiros**: "Nenhum destes" dos serviços regulados (não faz pagamentos, empréstimos, câmbio,
cripto nem investimentos) — é um organizador de finanças pessoais.

**Segurança dos dados**:

| Pergunta | Resposta |
|---|---|
| Coleta ou compartilha dados? | Sim, coleta |
| Criptografia em trânsito | Sim (HTTPS) |
| O usuário pode pedir exclusão | Sim (Mais › Backup e dados › apagar tudo) |
| Informações financeiras › Outras informações financeiras | Coletado, não compartilhado; finalidade: funcionalidade do app; obrigatório para usar |
| Mensagens no app (conteúdo de notificações) | Coletado, não compartilhado; funcionalidade do app; **opcional** (só com o acesso às notificações ligado e apps escolhidos) |
| Identificadores do dispositivo | Não (o pareamento usa um ID aleatório criado pelo próprio app) |
| Localização, contatos, fotos, saúde, histórico de navegação | Não |

"Coletado" aqui significa enviado ao servidor do próprio usuário; nada vai para o desenvolvedor nem para
terceiros.

**Política de privacidade** — URL pública da página `apps/web/public/privacidade.html` (no repositório
público, pelo GitHub Pages).

## 4. Ficha da loja

- **Nome:** PED Grana
- **Descrição curta (80):** Finanças pessoais no seu próprio servidor, com dados cifrados.
- **Descrição completa:**

  > O PED Grana organiza as finanças pessoais a partir dos extratos e faturas que você importa:
  > categorias, faturas de cartão, transferências entre contas e o que é seu, de dependentes ou de
  > terceiros.
  >
  > Funciona com um servidor próprio (auto-hospedado): os dados ficam num banco cifrado nesse servidor,
  > não numa nuvem de terceiros. O app Android abre o seu servidor, entra com biometria e, se você quiser,
  > lê as notificações de compra dos apps que você escolher (carteira digital, banco) para registrar os
  > gastos sem digitação.
  >
  > Não faz pagamentos nem transferências e não acessa sua conta bancária.
  >
  > Requer um servidor PED Grana em funcionamento (código aberto).

- **Ícone 512×512 e gráfico de recursos 1024×500:** gerados a partir do ícone do app.
- **Capturas de tela:** 2+ do celular (Início, Transações).
- **Categoria:** Finanças. **E-mail de contato:** um e-mail seu para a loja.

## 5. Leitura de notificações (declaração e revisão)

O acesso às notificações (`NotificationListenerService`) não é permissão de tempo de execução nem consta
do formulário de permissões restritas do Play, mas a revisão pode perguntar. Texto para usar:

> O PED Grana lê notificações apenas dos apps que o usuário marca dentro do app (por exemplo, carteira
> digital ou banco), e somente depois que ele liga o acesso nas configurações do Android. A finalidade é
> registrar compras e Pix no organizador financeiro do próprio usuário, sem digitação. Notificações de
> outros apps são ignoradas no aparelho. O conteúdo lido vai apenas para o servidor do próprio usuário,
> por HTTPS, a partir de uma fila cifrada no aparelho; não é compartilhado com terceiros nem usado para
> publicidade. O usuário desliga a leitura a qualquer momento.

## 6. Atualizações

Gerar um AAB novo (`scripts/build-android-play.sh`) → Teste interno › Criar nova versão → enviar. A Play
Store atualiza o celular sozinha.
