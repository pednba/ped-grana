# PED Grana

Controle financeiro pessoal, hospedado por você. O celular é a tela principal: uma UI React (PWA) servida por um servidor Fastify numa máquina sua, acessível só pela sua rede Tailscale. Dados num SQLite cifrado (SQLCipher).

- **Entra sozinho:** o app Android lê as notificações de compra do cartão e de Pix dos apps que você escolher. O app do computador (Windows) tem um robô que busca no Itaú a fatura, o extrato e a posição dos investimentos, e atualiza lançamentos e saldos.
- **Entra por arquivo:** fatura do cartão Itaú (Excel) e extratos OFX de qualquer banco, pelo app ou pelo "Abrir com" do Android.
- **Categoria:** regras, histórico e, se você ligar, IA que sugere a categoria e aprende com o que você decidiu.
- **De quem é:** separa titular, dependente e terceiros, e o acerto com terceiros mostra quem te deve.
- **Planejamento:** metas por ciclo de fatura, previsão dos próximos meses (parcelas, recorrências e média dos gastos), faturas futuras e alertas no sino.
- **Segurança:** backup cifrado (com cópia opcional no Google Drive) e auditoria de cada alteração.

> Em desenvolvimento e em uso diário pelo autor. A leitura de notificações ainda ganha ajustes com notificações reais de cada banco. Não há integração com bancos por API (Open Finance): o robô usa o internet banking com o seu acesso, que fica só no seu computador, e para quando o banco pede confirmação (2FA). Use por sua conta e risco e mantenha backups.

- O que faz, princípios, segurança e fases: [docs/VISAO-GERAL.md](docs/VISAO-GERAL.md)
- Marca e design: [docs/DESIGN.md](docs/DESIGN.md)
- Licença: [MIT](LICENSE)

## Estrutura

| Pasta                 | Conteúdo                                                                         |
| --------------------- | -------------------------------------------------------------------------------- |
| `packages/core`       | Domínio puro: dinheiro em centavos, ULID                                         |
| `packages/db`         | Schema Drizzle, migrations, SQLCipher, triggers de auditoria, seed de categorias |
| `packages/shared`     | Contratos zod entre API e UI                                                     |
| `packages/importers`  | Leitura de fatura Itaú (Excel), OFX e notificações capturadas                    |
| `packages/automation` | Robô do internet banking (Playwright), usado pelo app do computador              |
| `packages/api`        | Fastify: senha/desbloqueio, sessões, rotas, IA, metas, conector do Claude        |
| `apps/server`         | Ponto de entrada (lê variáveis de ambiente, escuta em 127.0.0.1)                 |
| `apps/web`            | Vite + React + Tailwind v4, PWA                                                  |
| `apps/android`        | Kotlin: interface do servidor, biometria, captura de notificações                |
| `apps/desktop`        | Electron para Windows: robô das faturas, extrato e investimentos                 |

## Desenvolvimento

Requer Node 22 e pnpm (via `corepack enable`).

```sh
pnpm install
pnpm dev:api   # servidor em http://127.0.0.1:8080, dados em apps/server/data/ (ignorado pelo git)
pnpm dev:web   # UI em http://localhost:5173, com proxy para /api
pnpm check     # lint + formatação + tipos + testes
```

Dados reais (faturas, extratos) ficam só em `fixtures/private/`, que nunca vai para o git.

## Produção (VPS)

```sh
pnpm install --frozen-lockfile && pnpm build
```

Rodar com `deploy/ped-grana.service` (systemd, usuário dedicado, `UMask=0077`) ou com `apps/server/Dockerfile` (usuário sem root, volume `/data`). O servidor escuta só no loopback; a publicação é pelo Tailscale, com HTTPS:

```sh
sudo tailscale serve --bg 8080   # https://<máquina>.<tailnet>.ts.net, visível só na tailnet
```

Variáveis: `PED_DATA_DIR` (banco e chaveiro), `PED_WEB_DIR` (build da UI), `PED_PORT` (8080), `PED_HOST` (127.0.0.1), `PED_IDLE_MINUTES` (15), `PED_BACKUP_DIR` (backups cifrados; padrão `<PED_DATA_DIR>/backups`). Nunca use `PED_INSECURE_COOKIES=1` fora do desenvolvimento local.

Para TLS próprio (domínio seu apontando para o IP da Tailscale, certificado por DNS-01): `PED_TLS_CERT` e `PED_TLS_KEY`, com `PED_HOST` no IP da Tailscale.

**Backup:** copiar `ped.db` (cifrado) e `keyring.json` juntos. Sem a senha do app, nenhum dos dois pode ser aberto, e ela não tem recuperação.

**Política de privacidade:** `apps/web/public/privacidade.html` traz o contato de quem publica o app; troque pelo seu se for distribuir.

## App Android

Requer JDK 17 e o Android SDK. O app abre a interface do seu servidor, então o endereço entra no build:

```sh
echo 'pedServerUrl=https://grana.exemplo.com:8443' >> ~/.gradle/gradle.properties   # ou PED_SERVER_URL=…
scripts/build-android.sh   # gera a chave de assinatura na primeira vez (fora do repositório) e o APK assinado
```

O APK é instalado fora da Google Play (sideload). No Android 13+, liberar o acesso a notificações exige "Permitir configurações restritas" nas informações do app.

Para a Google Play (teste interno), `scripts/build-android-play.sh` gera o AAB; o passo a passo está em [docs/PLAY.md](docs/PLAY.md).

## App do computador (Windows)

```sh
PED_SERVER_URL=https://grana.exemplo.com:8443 scripts/build-desktop.sh   # zip portátil e instalador ped-grana-setup.exe
```

O acesso ao Itaú é guardado só no computador, cifrado pelo Windows (DPAPI), e nunca vai para o servidor. O robô não faz pagamento nem transferência.
