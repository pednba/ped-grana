# PED Grana — Marca e design

> Referência visual da UI (React + Tailwind + shadcn/ui). Protótipo navegável com a prancha "Marca e design": ver o artefato do protótipo.

## Marca

- Nome: **PED Grana**. Wordmark: "PED" em Manrope 800 + "Grana" em Manrope 700 na cor da marca.
- Símbolo **aprovado (04/12/2026): Moeda G**, uma moeda dourada com o G de Grana sobre quadrado verde de cantos 9/32 (`docs/brand/logo.svg`).
- Wordmarks: `docs/brand/wordmark-light.svg` e `wordmark-dark.svg`.
- Ícone do app (PWA/Android): o próprio símbolo; legível a partir de 16 px.

## Cores (tokens)

Toda cor usada em texto tem contraste AA (≥ 4,5:1) sobre `panel`, nos dois temas.

| Token | Claro | Escuro | Uso |
|---|---|---|---|
| `brand` | `#0F5D4B` | `#3DBE96` | botões primários, seleção, links |
| `brandBg` | `#E4F1EC` | `#12302A` | destaques suaves, item selecionado |
| `gold` | `#F2B441` | `#F5C45E` | símbolo, parcelas, selo de contagem |
| `ai` / `aiBg` | `#6D3FD0` / `#F1EBFD` | `#B79BFF` / `#2A2140` | tudo que foi sugerido pela IA |
| `warn` | `#9A6A00` | `#F2C04B` | revisão, pendências |
| `pers` | `#4552C7` | `#959DFF` | gastos do titular |
| `dep` | `#B85A12` | `#F2A15A` | gastos da dependente |
| `acct` | `#7C8A84` | `#8D9B95` | débitos da conta corrente (só preenchimento) |
| `desp` | `#C2364F` | `#FF7D90` | totais de despesa |
| `rec` | `#14794F` | `#4CD39A` | receitas, "confere" |
| `exc` | `#66706C` | `#A5AFAB` | excluídas, terceiros, reembolsáveis |
| `bg` | `#F5F7F5` | `#0B1311` | fundo da tela |
| `panel` | `#FFFFFF` | `#141E1B` | cartões, folhas |
| `fg` | `#13201B` | `#E6EEEA` | texto principal |
| `muted` | `#5A6761` | `#9AA9A2` | legendas |
| `line` | `#DFE5E1` | `#24322D` | bordas |
| `chip` | `#ECF1EE` | `#1C2824` | trilhos de barra, chips, alternadores |

Regras de significado: pessoal sempre azul-índigo, dependente sempre laranja, parcelas sempre dourado, IA sempre roxo. Cor nunca é o único sinal: há rótulo de texto junto.

## Tipografia

| Papel | Fonte | Tamanho / peso |
|---|---|---|
| Valor destaque | Manrope | 32 px / 800 |
| Título de tela | Manrope | 18 px / 700 |
| Seção | Manrope | 15 px / 700 |
| Texto | Inter | 15 px / 400 |
| Legenda | Inter | 12 px / 400 |
| Selo | Inter | 11 px / 600 |

Valores sempre com `font-variant-numeric: tabular-nums`. Campos de formulário com 16 px (evita zoom no celular).

## Forma e espaço

- Raios: selo 9 px · botão/campo 12 px · cartão 16 px · folha inferior 20 px.
- Espaçamento em múltiplos de 4 (4, 8, 12, 16, 24, 32).
- Alvos de toque ≥ 44 px de altura.

## Componentes

- **Botão** primário (fundo `brand`), secundário (borda `line`), fantasma (texto `brand`).
- **Chip** de filtro (selecionado = fundo `brand`) e chip de subnível (selecionado = `brandBg` + borda `brand`).
- **Alternador segmentado** (trilho `chip`, opção ativa `panel` em negrito): Por mês de compra / Por fatura; Todos / Titular / Dependente.
- **Barra de filtros do Início** (fixa ao rolar, fundo `panel` com sombra leve): mês compacto (‹ Nov/26 ›) em trilho `chip`, botões Contas e Categoria com rótulo pequeno em cima e valor embaixo (borda `brand` + fundo `brandBg` quando filtrado), ícone de filtros com contador. Filtros ativos: linha de chips `brandBg` com × para remover.
- **Sino de notificações**: no cabeçalho, selo dourado com o número de não lidas; abre painel sobreposto com ponto colorido por tipo (alerta, IA, encargo).
- **Linha recolhível**: título, dado principal à direita e seta ⌄/⌃; ao abrir mostra detalhes e um atalho. Usada nos cartões de Futuras faturas e nas contas.
- **Selo de tratamento**: borda e texto na cor do tratamento.
- **Selo IA**: estrela de 4 pontas + "IA 97%", em `ai` sobre `aiBg`.
- **Indicador (KPI)**: rótulo, valor em Manrope 800 na cor do significado, dica.
- **Linha de transação**: descrição, data · origem, selo de tratamento + categoria, valor à direita.
- **Folha inferior** (detalhe da transação): categoria com "Alterar" e escopo (só esta / todas do mesmo nome / e as próximas), tratamento, fontes, histórico.
- **Barras**: empilhadas pessoal · dependente · conta; parcelas em dourado.
