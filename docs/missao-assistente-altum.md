# Missão do Assistente Altum

A missão termina quando uma empresa consegue configurar seu atendimento pela interface e a Altum executa a operação comercial de ponta a ponta com resultados conferíveis. O mesmo agente deve operar varejo físico e online, imobiliária e serviços. As empresas definem fontes, ferramentas, campos, responsáveis e critérios do funil. A LF é um dos casos de varejo.

## Como a IA deve operar

- A Altum registra mensagens, correções, decisões humanas e eventos externos. O atendimento recupera fatos atuais, compromissos e pendências com referência à evidência.
- Cliente, conversa, negociação e pedido têm vínculos explícitos. A escolha atual, uma opção apenas encontrada e uma compra confirmada têm estados próprios. Uma mudança de negociação preserva a separação do histórico.
- Um plano por turno associa o contexto à resposta e aos efeitos. Foto, preço e link usam o mesmo produto e variante. As ações consultam novamente dados voláteis e verificam se a autorização e a versão do atendimento continuam válidas antes da execução.
- A operação humana controla quem responde. A observação continua lendo os dois lados, mantém o CRM atualizado e registra o que falta para a retomada.
- Envios, mudanças no CRM e ações externas têm recibos próprios. O aceite do canal, a entrega, a falha e a confirmação pendente aparecem com seus estados correspondentes. Repetições e interrupções passam por deduplicação e reconciliação.

## Entregas e critérios de aceitação

| Ordem | Entrega | Evidência obrigatória |
| --- | --- | --- |
| 0 | Linha de base e inventário | Mapear as promessas públicas e os pontos de entrada reais. Para cada promessa, registrar capacidade, configuração, canal, fonte de dados, cenário, resultado e evidência disponível. Capturar a versão de produção e o cenário completo que falha hoje. Usar a Kommo como referência prática do percurso de configuração, teste e operação. |
| 1 | Mensagens, identidade e recuperação | Em contas de teste, texto, áudio, imagem e documento chegam pelo canal e conciliam com a Inbox. Eventos duplicados, fora de ordem, caindo durante um envio e sem confirmação preservam o destinatário e o resultado esperado. Confirmar isolamento entre empresas e compatibilidade com conversas antigas. |
| 2 | Contexto e retomada | Em três operações, uma conversa atravessa decisão, correção, atendimento humano, intervalo longo e retomada. A IA recupera a negociação correta e a última pendência, inclusive após reiniciar o processamento, e registra de onde vieram os dados. |
| 3 | Ferramentas e CRM | Loja consulta catálogo e estoque e envia conteúdo do item correto. Imobiliária consulta imóvel e agenda visita. Serviços qualifica e encaminha proposta. A negociação, os campos e a etapa de cada empresa mudam conforme a evidência configurada. Correções humanas são respeitadas. |
| 4 | Pós-venda e ações proativas | Vincular identidades e registros confirmados. Provar acompanhamento de pedido, troca e retomada comercial conforme a operação, com controle de envio e deduplicação de eventos. Validar os casos de cancelamento, alteração posterior e indisponibilidade da integração. |
| 5 | Configuração e operação pela interface | Um operador configura as três empresas, testa com conversas gravadas ou de laboratório, compara política atual e proposta, ativa por escopo e consegue revisar ou voltar à configuração anterior. A Inbox mostra contexto, pendências, responsável e resultado sem exigir leitura de logs técnicos. |
| 6 | Publicação e validação acompanhada | Executar os fluxos completos em pré-produção e em contas liberadas. Conferir os registros no CRM e na integração, a entrega no celular e a recuperação de falhas. Registrar o resultado por operação, canal e integração já testados. |

## Critérios de conclusão

- Os casos obrigatórios das três operações passam do início ao fim com a mesma configuração por empresa que o operador usará. A avaliação confere canal, CRM, integrações e estado final, além da resposta gerada.
- A suíte inclui cenários novos de validação, casos em que a ação deve ser impedida e casos de recuperação. A avaliação humana revisa clareza, continuidade, aderência às regras e situações em que a IA precisa pedir ajuda.
- Nenhuma falha crítica pode ficar aberta no escopo validado. São críticas as trocas de empresa, contato ou negociação, os efeitos comerciais sem evidência, os envios indevidos ou duplicados e a confirmação falsa de entrega ou de ação externa.
- A versão publicada tem rastreabilidade, recuperação e regressões verificadas. O registro da entrega informa explicitamente quais operações, canais e integrações foram demonstrados.

## Linha de base

- A produção foi identificada no deployment `dpl_BXhmtg4wKxLSXUEWvV2nozBhkygo`. O diagnóstico usa a cópia correspondente da publicação. As alterações de trabalho já abertas ficam preservadas.
- A auditoria encontrou 104 cenários de varejo especificados, 30 reservados para validação independente e quatro com execução automatizada parcial. O relatório ainda não registra executores integralmente verificados.
- O primeiro cenário reproduziu a falha em quatro processos independentes. O produto foi preservado, mas a correção de G para GG manteve G. A consulta retornou indisponibilidade e a retomada permaneceu pausada. As três verificações de continuidade ficaram abertas.

### Progresso verificável no laboratório

- A jornada de correção e retomada foi repetida com quatro processos novos. As sete verificações objetivas passaram: produto e tamanho GG preservados, nova consulta ao catálogo na retomada, resposta correspondente, destinatário correto e nenhuma venda marcada como concluída sem prova. O resultado ainda depende de avaliação humana, intervalo real e confirmação no canal e na Shopify reais.
- O observador passivo do CRM agora reconcilia a correção inequívoca de tamanho durante atendimento humano com o produto já selecionado na mesma conversa. Grava a mensagem de origem, invalida a variante antiga e marca a nova escolha como pendente de conferência de estoque. O teste do emulador passou com oito casos, incluindo repetição do evento sem resposta automática nem duplicação. Um caso negativo confirmou que a escolha vinculada a outro lead permanece intocada.
- A transferência direta do catálogo do worktree revelou uma divergência com o agente publicado. Os dois módulos originais foram recuperados do deployment `dpl_BXhmtg4wKxLSXUEWvV2nozBhkygo` e validados pelos hashes SHA-1 fornecidos pela Vercel. As mudanças foram reaplicadas sobre essa base para manter fotos, ofertas e links existentes. A composição passou na checagem de tipos, no lint dos módulos tocados e na jornada de correção e retomada com quatro processos novos. Nenhuma destas mudanças foi publicada nesta etapa.
- A sondagem mostrou que o agente pode preservar a escolha na conversa sem gravá-la no lead quando a escrita comercial estiver desabilitada. O contexto de catálogo passou a ser vinculado à oportunidade ativa na conversa mesmo nesse caso. O observador pode então registrar uma correção feita durante o atendimento humano, guardando a origem e invalidando a variante anterior. A consulta de retomada rejeita contexto vinculado a outro lead ou a outra seleção comercial.
- A jornada integrada de laboratório passou em 12 verificações objetivas no relatório `handler-baseline-1794876398055.json`: produto escolhido no tamanho G, cliente corrige para GG com vendedor responsável, observador registra a evidência no CRM e invalida a variante, IA permanece sem envio, mensagem do vendedor é observada, a IA volta após reinício e consulta novamente o mesmo produto no tamanho GG. A repetição do último evento não gerou outro envio. Shopify, modelo e WhatsApp foram simulados; isto ainda não prova entrega no canal real nem qualidade da conversa.
- Uma segunda execução simulou três dias sem atualização da escolha entre a conversa e a retomada. As 13 verificações objetivas passaram no relatório `handler-baseline-1794876656021.json`: a referência ao produto e ao tamanho GG foi recuperada apenas no pedido explícito de continuar e o agente fez nova consulta por ID antes de falar de disponibilidade. A regra de 24 horas segue para o contexto comum; a recuperação explícita do produto vinculado ao lead aceita até 90 dias. O teste comprime o tempo e não substitui uma medição com intervalo real.
- A verificação integrada mais recente passou em 14 itens no relatório `handler-baseline-1794876826750.json`. Duas tentativas de recuperar a escolha envelhecida com outro lead ou outra seleção comercial foram recusadas sem nova consulta ao catálogo. O teste usa um emulador local e não substitui uma verificação entre empresas reais.

### Próximas verificações da etapa de contexto

- Ampliar a jornada integrada para transferência real, com aviso ao cliente, notificação ao vendedor, recibos do canal e retomada da pendência após a devolução. A jornada de laboratório acima ainda não cobre essas ações de transferência.
- Provar a retomada após dias com tempo real e conferir a mudança explícita de oportunidade. A recuperação por referência à escolha já passou com intervalo simulado de três dias; ainda precisa de histórico durável para compras, pedidos e relações além de 90 dias.
- Repetir a jornada nos segmentos de imobiliária e serviços usando configurações próprias, além de ampliar a verificação do transporte de texto, áudio, imagem e documento.


### Inventário inicial

| Promessa | Onde passa hoje | Primeira prova necessária |
| --- | --- | --- |
| Conversa, histórico, CRM e funil compartilham contexto | Inbox, agente, observador do CRM e seleção de catálogo gravam partes do atendimento. | Alterar uma escolha durante atendimento humano e conferir a retomada e o CRM na mesma execução. |
| IA qualifica, orienta a próxima ação e encaminha para alguém | O agente e o observador produzem fatos e decisões. Há controles e fila de transferências na área do cliente. | Fazer a transferência, provar a entrega do aviso e retomar a última pendência após devolução. |
| Catálogo e integração sustentam ofertas | Consulta ao catálogo interno e à Shopify, com caminhos de envio e confirmações do canal. | Conferir origem do produto, variante, foto, preço, link, disponibilidade e confirmação de entrega na mesma jornada. |
| Próxima ação e fechamento acompanham a negociação | Há observação do CRM, automações de etapas e caminhos para pedidos. | Provar mudança de etapa pelas configurações de cada empresa e separar interesse, pagamento, entrega e troca. |

Páginas consultadas para o inventário inicial: CRM para WhatsApp, IA para Vendas e IA no WhatsApp. A cobertura segue para o restante do produto nas próximas verificações.
