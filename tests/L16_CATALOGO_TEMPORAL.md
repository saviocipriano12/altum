# L16 — catálogo e conhecimento: delta parcial

As tabelas iniciais registram a revisão de catálogo preservada. A atualização de pedidos/carrinhos ao final documenta os ensaios posteriores; as duas falhas históricas não representam o estado atual dessa candidata.

Base consolidada: L17 `c2ccd19656f8df9f7a10d67f7c2ef7409609f7d1` mais os quatro commits L16 preservados, portados sem conflito. Este delta não foi aplicado ao original.

Os fixtures executam o provisionador original com transporte fictício para representar a admissão L17. As versões anteriores estão preservadas. O caso O11 agora usa tópico nativo `checkouts/create`: o snapshot sem conclusão normaliza como `open`, não certifica a antiga admissão sintética de `checkouts/abandoned`. A regressão de reabertura de carrinho recuperado continua demonstrada; o caminho interno de abandono/sync precisa de cenário próprio. Não considerar esse ajuste de fixture como aprovação do comportamento de abandono.

## Comportamento implementado

- Produto e sua projeção de conhecimento são gravados no mesmo commit, após leitura da autoridade/fonte admitida e da conexão atual. Prova de assinatura/origem continua original.
- O cursor do produto conserva o fingerprint, identidade da loja/conexão, versão de protocolo, relógio e fonte do último fato. Atualizações usam o instante do recurso, não o recebimento.
- `updated_at/updatedAt` explícitos são usados para Shopify; `date_modified_gmt` usa o significado UTC declarado pelo WooCommerce. Datas de criação, relógios sem zona, calendários inválidos e campos contraditórios não são promovidos a prova de ordem.
- Fatos antigos não alteram catálogo/KB. Fatos idênticos não renovam timestamps nem contadores de aplicação. Fatos contraditórios sem ordem comprovada preservam o último estado, registram reconciliação e não são liberados por replay/entrega posterior comum.
- Legado sem âncora de ordem, cursor malformado e KB ambígua não recebem liberação automática. Não há exclusão/migração. Um hold aparece no recibo como `requiresReconciliation`, com `completed=false`.
- O sync Shopify conserva `updatedAt` de produtos/pedidos. Esses campos públicos já foram pesquisados/validados na API2026-07 no artefato preservado `shopify-public-docs-l16/RESULTADOS.json`; a validação foi reutilizada, não executada numa loja nem apresentada como nova cobertura. Nenhuma fonte privada ou prompt foi enviado a fornecedor.

## Ensaios executados

Laboratório `commerce-temporal-run`, somente Firestore demo e dados fictícios. Handlers/serviços originais; nenhum Next/browser ou fornecedor real.

| Execução | Resultado |
|---|---|
| Baseline consolidado antes da correção de produto | 2 PASS / 5 FAIL em7casos |
| Comparador de relógios Commerce | 20 PASS |
| Primeiro delta produto,7casos antigos | 5 PASS / 2 FAIL; O06/O11 continuam falhando |
| Controle ampliado produto (`product\|S06`) | 14 PASS, inclui4controles anteriores e10novos |
| Origem/revogação L17 afetadas | 23 PASS |
| CRM/recuperação afetados | 23 PASS |
| Commerce/WooCommerce L15 afetados | 15 PASS |
| TypeScript e lint dos6arquivos TS/MTS | exit0, sem avisos admitidos |

Os controles incluem conflitos de relógio, ausência de versão, replay após hold, preservação de âncora, falha antes do commit de catálogo/KB, quatro versões concorrentes e um interleaving que pausa antes de abrir a transação antiga, sem segurar locks. Após falha não confirmada, a ocorrência antiga fica em reconciliação; uma nova entrega válida foi comprovada recuperando ambos os documentos. Não foi alegada recuperação automática da ocorrência em hold.

Reprodução: executar os arquivos `tests/l16-commerce-event-clock.test.mts`, `tests/l16-commerce-ordering.emulator.mts` e as regressões indicadas somente no supervisor demo com transporte bloqueado. Dados/recibos antes/depois, falhas injetadas, filtros efetivamente executados, comandos, tempos e exit codes estão nas evidências externas.

## Ainda pendente

O06 (pedido pago antigo após estorno) e O11 (snapshot antigo reabre carrinho recuperado) seguem falhando, sem alteração de assertion. A correção precisa proteger também consumidores CRM/tarefas/ações e concorrência; filtrar apenas a primeira escrita não certifica os efeitos tardios. Ainda faltam assinatura/recuperação autoritativa Asaas, regressões Stripe restantes e cobertura completa das manifestações B2B-03.

Não há certificação de todos os outros provedores, disponibilidade/estoque zero, variantes, remoção ou frescor da IA: os respectivos achados/políticas continuam separados. O parser conservador não constitui reconciliação autoritativa. A política aprovada de retenção não aprova uma nova política de abandono ou reativação financeira. Global TypeScript/build/browser continuam pendentes. L16 permanece IN_PROGRESS e não integrado; nenhum VERIFIED/CLOSED automático.

## Atualização — turnos de pedidos e carrinhos

O06/O11 passaram na candidata isolada. O lote L16 completo continua sem integração.

O serviço lib/server/commerce/resource-turn.ts aplica ordem por recurso e mantém exclusão persistida durante o callback original inteiro, incluindo CRM, tarefas e ações. A exclusão usa nonce e lease de execução; esses valores não determinam a ordem do provedor. A coleção interna não é uma nova fila. Nenhum novo índice é requerido por suas leituras diretas; a recuperação usa o consumidor e os índices de ocorrências já existentes.

- Versões antigas e fatos idênticos não executam novamente os consumidores.
- Conflito sem ordem ou execução anterior incerta exige reconciliação, preservando a âncora anterior. Expiração não permite roubar a execução.
- Concorrência espera no máximo3s; se o recurso continuar ocupado, responde503/retryable e a fonte Shopify volta a ready por prova de que nenhum efeito de negócio começou nesse concorrente. O consumidor original recuperou essa fonte no teste.
- Financeiro/pedido e carrinho verificam a autoridade do turno em seus commits. Um recibo derivado de nonce no documento canônico distingue falha antes do commit de perda de confirmação após o commit. O nonce de autoridade permanece interno.
- Falha da primeira escrita atômica só libera a exclusão se não houve etapa posterior e a leitura persistida comprova que o documento canônico não mudou. A fonte incerta conserva o contrato de quarentena; uma nova entrega válida foi testada. Não se alega recuperação automática de fontes parcialmente executadas.
- Escritas de vários serviços continuam em transações distintas. Efeitos já iniciados que não puderem ser confirmados exigem reconciliação; não há rollback global fictício. A guarda impede outro snapshot do mesmo recurso de executar enquanto o callback anterior está ativo.
- O sync distingue processados, adiados e retidos para reconciliação.

Resultados preservados:29cenários Commerce completos PASS;23origem/revogação PASS;15Commerce/L15 PASS;23CRM PASS;11testes SDK/Rules PASS;22unidades de relógio PASS. Os11testes SDK fazem50operações negativas em cursores Commerce/Stripe e controles positivos de leitura permitida; usam contextos autenticados de Rules no emulador, não certificam login Auth ou API.

Antes da adaptação dos fixtures, L15 teve11PASS/4FAIL e CRM21PASS/2FAIL. Foram preservados: as respostas503 com fontes ready; snapshots sem data de atualização; e um carrinho artificial sem identidade completa. Os fixtures agora apresentam versões fictícias comparáveis e constroem o carrinho pelo produtor original. Nas concorrências, os testes executam o consumidor ready e a redelivery da mesma fonte antes de exigir200/completed. As assertions de agregados, ausência de envio, manual ownership e estado final permanecem exigidas. Fontes em hold não são aceitas como concluídas.

O primeiro TypeScript apontou7acessos a eventId em união que também admite resposta ignorada. Foram acrescentadas assertions reais de evento concluído, sem casts permissivos. Os2casos afetados passaram novamente; o TypeScript final e lint dirigido passaram. Os resultados anteriores permanecem no histórico.

Reprodução dos testes adicionais: tests/l16-commerce-ordering.emulator.mts, tests/l16-private-resource-cursors.emulator.mts e tests/l16-commerce-event-clock.test.mts dentro do supervisor demo, sem fornecedor real. O caso de abandono executa o sync interno original seguido da recuperação nativa e do snapshot antigo; a limitação anterior open-only foi coberta separadamente.

Limites: ausência de chamadas reais, Next/browser, LLM e entrega outbound; não se certifica todo contrato de evento dos adaptadores Woo/outros provedores, todas as intercalações entre recursos diferentes ou procedimento de desbloqueio administrativo. Permanecem a revisão final por manifestação Asaas/Stripe/inbound e a consolidação dos gates do L16 completo. F09, frescor, estoque/variantes e demais achados continuam separados.
