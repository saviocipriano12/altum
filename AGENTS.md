# AGENTS

## Redesign da area do cliente da Cyprian

Estas regras valem como diretriz permanente para as proximas tarefas de redesign da area do cliente.

## Missao e estado do trabalho

- O repositorio no GitHub continua sendo `saviocipriano12/altum`; o produto e uma unica plataforma chamada Cyprian, na branch `codex/cyprian-rebrand`.
- Melhorar a plataforma inteira, area por area: funcionalidade, clareza, design, responsividade, desempenho, integracoes e recuperacao de falhas. Reaproveitar a base existente e completar as jornadas.
- A missao e as evidencias ficam em `../../outputs/Proxima-etapa-Cyprian.md` nesta pasta de trabalho; `../../ONDE-ESTA-A-CYPRIAN.md` identifica a revisao local e as pastas usadas. Em outro checkout, localizar esses documentos antes de supor que o contexto foi perdido.
- Orientacao vigente: melhorar e validar localmente. Nao fazer nova publicacao nem push que possa dispara-la enquanto essa suspensao nao for revogada pelo usuario. Uma nova instrucao explicita de publicacao prevalece sobre esta orientacao.
- Distinguir codigo implementado, verificacao feita e pendencias. Testes de um lote nao homologam um modulo ou a plataforma inteira.
- Exemplos locais e chamadas de provedor simuladas devem usar empresas ficticias e emuladores. Nao usar configuracao de producao em scripts que limpem dados de teste.

## 1. Escopo

- O redesign atual e somente da area do cliente.
- Priorizar `app/cliente/painel`.
- Nao alterar `app/admin`.
- A missao aprovada inclui completar backend, APIs, dados e autenticacao quando isso for necessario para fechar as jornadas do cliente. Preservar permissoes, isolamento entre empresas, historico e compatibilidade.
- Nao remover funcionalidades existentes.
- Nao quebrar rotas antigas.
- Mudancas em `app/globals.css` devem ser evitadas ou cuidadosamente escopadas para nao afetar admin ou paginas publicas.

## 2. Visao de produto

A area do cliente deve deixar de parecer um painel tecnico cheio de modulos soltos e passar a parecer uma operacao simples de:

- atendimento
- conversas
- clientes
- oportunidades
- funil
- agenda
- propostas
- campanhas
- relatorios
- IA e Assistente Cyprian

Promessa principal do produto para o cliente final:

- `operacao comercial com IA`

Leitura pratica dessa promessa:

- o cliente entra para responder, vender, acompanhar e decidir
- a IA aparece como apoio pratico e inteligencia aplicada, nao como console tecnico
- `Conversas`, `Clientes & Oportunidades` e `Agenda` formam o nucleo da operacao diaria
- configuracoes tecnicas e controles finos de IA devem ficar fora da camada comum sempre que possivel

## 3. Nova navegacao principal

- Inicio
- Conversas
- Clientes & Oportunidades
- Agenda
- Produtos & Servicos
- Campanhas
- Automacoes
- Relatorios
- Perguntar a Cyprian
- Assistente Cyprian
- Configuracoes

## 4. Mapeamento conceitual

- Visao geral -> Inicio
- Inbox -> Conversas
- CRM -> Clientes & Oportunidades > Lista
- Pipeline e Funil -> Clientes & Oportunidades > Kanban
- Comercial -> Propostas e Financeiro dentro da ficha do cliente ou oportunidade
- Follow-ups e Retornos -> Agenda
- Produtos, Servicos, Catalogo e Ofertas -> Produtos & Servicos
- Ecommerce, Shopify, Nuvemshop, WooCommerce, VTEX, Tray e Loja Integrada -> Configuracoes > Integracoes
- Pedidos, carrinho abandonado, rastreio, recompra e upsell ecommerce -> Conversas, Clientes & Oportunidades, Campanhas e Relatorios
- Metricas -> Relatorios
- Inteligencia, Copiloto e perguntas sobre o negocio -> Perguntar a Cyprian
- IA -> Assistente Cyprian
- Conhecimento -> Assistente Cyprian > Base de conhecimento
- Handoffs -> Assistente Cyprian > Escaladas para humano ou Controle da IA
- Automacoes -> area principal de Automacoes, com entrada clara para disparos, Instagram e rotinas comerciais. Controles tecnicos ficam em segunda camada.
- Go-live -> Configuracoes > Implantacao
- Logs -> Configuracoes > Avancado ou perfil tecnico

## 5. Direcao visual

- SaaS moderno, limpo e comercial.
- Evitar excesso de bege e laranja.
- Preto e branco na interface geral; laranja da marca na selecao e nos destaques de acao. Nao usar azul ou indigo como cor principal.
- Verde para WhatsApp, conversa e sucesso.
- Roxo para IA e Assistente Cyprian.
- Laranja da marca na navegacao selecionada e nos destaques; distinguir pendencias e alertas por texto e icone.
- Vermelho para erro e risco.
- Cards brancos, bordas sutis e sombras leves.
- Tipografia clara.
- Tipografia proxima da simplicidade das interfaces Apple, com hierarquia e leitura confortaveis; controles familiares, curvas suaves e espaco bem aproveitado. Conferir notebook e celular com teclado aberto.
- Menos texto explicativo.
- Mais clareza de acao.

## 6. Referencias de experiencia

Usar referencias conhecidas apenas como familiaridade de UX, sem copiar marcas, logos ou identidade visual:

- Conversas: WhatsApp Web
- Clientes & Oportunidades: HubSpot e Pipedrive
- Inicio: Linear, Stripe e Notion
- Campanhas e Captacao: Meta Business Suite, Mailchimp e Typeform
- Relatorios: Stripe, Google Analytics simplificado e HubSpot Reports
- Assistente Cyprian: ChatGPT, Intercom e Zendesk

## 7. Cores por contexto

- A marca Cyprian manda na interface geral.
- Verde aparece em WhatsApp, conversa e sucesso.
- Gradiente Instagram apenas em contexto de Instagram.
- Azul Meta apenas em contexto de Meta e Facebook.
- Cores Google apenas em contexto de Google Ads.
- Roxo em IA.
- Laranja da marca nos elementos selecionados e nos destaques de acao.
- Vermelho em erro e risco.

## 8. Cuidados de implementacao

- Nao criar biblioteca visual paralela sem necessidade.
- Reaproveitar componentes existentes quando possivel.
- Preferir alteracoes incrementais e revisaveis.
- Rodar `lint`, `typecheck` e `build` quando possivel.
- Documentar riscos.
- Antes de grandes unificacoes, preservar compatibilidade com rotas atuais.
- Em toda mudanca, buscar mais clareza, robustez e maturidade visual para quem usa a plataforma.
- Remover ou esconder previews, cards, blocos explicativos e informacoes que nao ajudem o usuario a decidir ou agir.
- Evitar telas com aparencia de MVP: excesso de cards, metricas soltas, textos genericos, diagnosticos sem acao e secoes decorativas.
- Cada bloco visivel deve responder a uma destas perguntas: o que aconteceu, o que preciso fazer, onde configuro, qual risco existe ou qual resultado tive.
- Preferir layouts mais enxutos, hierarquia clara, acoes principais obvias e linguagem comercial.
- Informacoes tecnicas, debug, logs, runtime, filas, providers e detalhes de integracao devem ir para areas avancadas ou perfis tecnicos.

## 9. Curadoria por perfil

- `Atendente`: ver apenas o necessario para responder conversas, acompanhar clientes, mover etapa e registrar proxima acao.
- `Gestor comercial`: ver operacao, funil, propostas, agenda, campanhas e relatorios.
- `Admin do cliente`: ver equipe, empresa, canais, permissoes e configuracoes operacionais do negocio.
- `Tecnico ou Cyprian`: ver automacoes, comportamento da IA, escaladas, implantacao, logs e avancado.

Regras permanentes:

- cliente comum nao deve ver de frente controles tecnicos da IA, logs, runtime, guardrails ou filas tecnicas
- automacoes e comportamento da IA devem usar linguagem comercial e humana quando estiverem fora do avancado
- o menu principal deve privilegiar trabalho diario; configuracao e poder tecnico ficam em segunda camada

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
