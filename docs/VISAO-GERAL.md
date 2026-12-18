# PED Grana — visão geral

Finanças pessoais auto-hospedadas, pensadas para o celular. Você roda o servidor numa máquina sua (uma VPS,
por exemplo), acessível só pela sua rede privada [Tailscale](https://tailscale.com); nenhum serviço de
terceiros guarda seus dados financeiros. Os dados entram por três caminhos: notificações de compra e de Pix
lidas pelo app Android, um robô no app do computador que busca fatura, extrato e investimentos no Itaú, e
arquivos (fatura do Itaú em Excel e extratos OFX de qualquer banco).

> **Estado:** em desenvolvimento e usado no dia a dia pelo autor. Núcleo, app Android, app do computador,
> metas, recorrências e IA de categorias estão em uso; a leitura de notificações ainda ganha ajustes com
> notificações reais de cada banco. Não há integração com bancos por API (Open Finance): o robô usa o
> internet banking com o seu acesso e para sempre que o banco pede confirmação (2FA).

## O que faz

- **Importação** de faturas de cartão (Excel do Itaú) e extratos OFX, sem
  duplicar: arquivo repetido é recusado, linha repetida é reconhecida, fatura aberta reimportada é
  atualizada. Cada fatura é conferida com o total impresso pelo banco.
- **Competência e faturas**: "gastos de novembro" é o que foi comprado em novembro; parcelas caem nos meses
  certos. Também dá para ver por fatura, com previsão da fatura aberta e das próximas (parcelas já
  compradas + estimativa dos demais gastos) e o total da dívida em parcelas.
- **Titular, dependente e terceiros**: cartão adicional conta como dependente; o que é de terceiros ou
  reembolsável fica fora dos seus números por padrão (sem apagar nada).
- **Regras** (condições em árvore, prévia antes de aplicar, desfazer) e **categorização** por regras e pelo
  histórico; IA opcional, desligada por padrão.
- **Transferências entre contas próprias**, pagamento de fatura e estornos são reconhecidos para não contar
  duas vezes.
- **Início** com gastos do mês, categorias com detalhamento, evolução, saldos, alertas de encargos e
  faturas futuras; **Transações** com filtros, busca, ordenação e edição em lote.
- **Captura e automação**: o app Android lê as notificações de compra e de Pix dos apps que você escolher;
  o app do computador busca no Itaú a fatura aberta e a fechada, o extrato e a posição dos investimentos,
  na agenda que você definir.
- **Acerto com terceiros**: o que cada pessoa gastou contra o que ela devolveu, mês a mês, com sugestão de
  qual Pix recebido é de quem.
- **Metas e previsão**: metas de gasto e de receita por ciclo de fatura, com sinal de atenção; previsão dos
  próximos meses com parcelas, recorrências detectadas e média dos demais gastos.
- **IA opcional** (desligada por padrão): sugere a categoria, aprende com o que você aceitou ou recusou e
  faz perguntas sobre seus hábitos para criar regras.
- **Backup** automático cifrado, com cópia opcional no Google Drive,, exportação dos dados (JSON e CSV) e registro de auditoria de cada alteração.

## Princípios

1. **Nada é apagado por regra**: regras mudam só a classificação; o lançamento original é preservado.
2. **Toda alteração é rastreável**: `audit_log` só de inclusão, com o autor (você, uma regra, uma
   importação).
3. **Na dúvida, revisão**: o que não dá para decidir com segurança vai para a fila de revisão.
4. **Dinheiro em centavos inteiros**, nunca ponto flutuante.

## Arquitetura

| Parte                         | Tecnologia                                                                  |
| ----------------------------- | --------------------------------------------------------------------------- |
| Servidor                      | Node 22, Fastify 5, SQLite cifrado com SQLCipher (Drizzle, migrations)      |
| Interface                     | React + Vite + Tailwind, mobile-first, instalável como PWA                  |
| Android                       | Kotlin: WebView com a interface do servidor, biometria, pareamento por token |
| Computador                    | Electron para Windows, com robô Playwright                                  |
| Contratos                     | zod, compartilhados entre API e interface (`packages/shared`)               |
| Domínio                       | `packages/core`, TypeScript puro e testável                                 |

## Segurança

- Banco cifrado (SQLCipher); a chave é envelopada pela senha do app (Argon2id) e não tem recuperação.
- Servidor sem porta pública: só na Tailscale, com TLS. Cookie `HttpOnly`/`Secure`/`SameSite=Strict`,
  header anti-CSRF e bloqueio por inatividade.
- Logs sem conteúdo bancário: só contagens, IDs e erros.
- Nenhuma senha de banco vai para o servidor: o acesso do robô fica só no computador, cifrado pelo Windows
  (DPAPI). O app não faz pagamentos nem transferências.
- No Android, o token do aparelho fica no Keystore e só abre a rota de envio de capturas.

## Fases

| Fase             | Conteúdo                                                                           | Estado              |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------- |
| 1 — Núcleo       | Servidor, cadastros, importação, transações, regras, dependente, painel, segurança | pronta              |
| 2 — Android      | App com biometria e pareamento; captura de notificações de compra; conciliação     | em uso, com ajustes |
| 3 — Automação    | Download assistido das faturas no computador (sempre parando no login humano)      | em uso              |
| 4 — Inteligência | Conciliação ampla entre origens, aprendizado de categoria, relatórios              | em andamento        |
| 5 — Refino       | Testes de ponta a ponta, instaladores, builds reproduzíveis                        | em andamento        |
