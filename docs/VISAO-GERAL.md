# PED Grana — visão geral

Finanças pessoais auto-hospedadas, pensadas para o celular. Você roda o servidor numa máquina sua (uma VPS,
por exemplo), acessível só pela sua rede privada [Tailscale](https://tailscale.com); nenhum serviço de
terceiros guarda seus dados financeiros. Hoje a importação lê a fatura do cartão Itaú em Excel e extratos
OFX (de qualquer banco que exporte OFX); outros formatos ainda não.

> **Estado:** em desenvolvimento e usado no dia a dia pelo autor. A Fase 1 (núcleo) está pronta; a Fase 2
> (Android) está em andamento: o app já abre a interface, desbloqueia por biometria e pareia com o servidor,
> e lê as notificações de compra dos apps que você escolher, mas a interpretação ainda está sendo ajustada
> com notificações reais. Não há integração direta com bancos (Open Finance):
> os dados entram por arquivos que você exporta do banco.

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
- **Backup** automático cifrado, exportação dos dados (JSON e CSV) e registro de auditoria de cada alteração.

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
| Contratos                     | zod, compartilhados entre API e interface (`packages/shared`)               |
| Domínio                       | `packages/core`, TypeScript puro e testável                                 |

## Segurança

- Banco cifrado (SQLCipher); a chave é envelopada pela senha do app (Argon2id) e não tem recuperação.
- Servidor sem porta pública: só na Tailscale, com TLS. Cookie `HttpOnly`/`Secure`/`SameSite=Strict`,
  header anti-CSRF e bloqueio por inatividade.
- Logs sem conteúdo bancário: só contagens, IDs e erros.
- Nenhuma senha de banco é guardada; o app não faz pagamentos nem transferências.
- No Android, o token do aparelho fica no Keystore e só abre a rota de envio de capturas.

## Fases

| Fase             | Conteúdo                                                                            | Estado       |
| ---------------- | ----------------------------------------------------------------------------------- | ------------ |
| 1 — Núcleo       | Servidor, cadastros, importação, transações, regras, dependente, painel, segurança | pronta       |
| 2 — Android      | App com biometria e pareamento; captura de notificações de compra; conciliação     | em andamento |
| 3 — Automação    | Download assistido das faturas no computador (sempre parando no login humano)       | planejada    |
| 4 — Inteligência | Conciliação ampla entre origens, aprendizado de categoria, relatórios               | planejada    |
| 5 — Refino       | Testes de ponta a ponta, instaladores, builds reproduzíveis                         | planejada    |
