# Missão: Altum como operação comercial com colaboradores de IA

Data: 17 de novembro de 2026. Estado: especificação inicial; nenhuma capacidade abaixo é considerada entregue sem a evidência de aceitação correspondente.

## Resultado contratado pela empresa

Uma empresa consegue mapear sua operação comercial, escolher quais funções serão exercidas por pessoas, IA ou ambas, conectar seus sistemas e operar a jornada completa de captação, atendimento, qualificação, venda, cumprimento de compromissos, pós-venda e relacionamento. O gestor acompanha trabalho e resultado por função, canal, equipe e período. A experiência do cliente permanece contínua quando o responsável muda.

A Altum deve aceitar implantação progressiva: uma empresa pode manter seu CRM, equipe e canais atuais e atribuir à Altum apenas as lacunas que deseja cobrir. A promessa de uma função depende de integração, dados, permissões e testes efetivamente aprovados para aquela empresa.

## Princípios de construção

1. **Caso persistente como unidade de trabalho.** Conversa, oportunidade, pedido e tarefa são vinculados ao mesmo caso, sem misturar negócios diferentes do mesmo cliente.
2. **Um responsável pela conversa por vez.** Especialistas podem trabalhar nos bastidores. Transferir responsabilidade altera o estado persistido e vale para mensagens futuras.
3. **Quatro classes de informação.** Distinguir mensagem ou evento de origem, interpretação da IA, fato confirmado por fonte autorizada e efeito externo comprovado.
4. **Compromisso vira tarefa.** Toda promessa de enviar, confirmar, retornar ou resolver tem dono, prazo, estado e resultado.
5. **Autonomia por capacidade e por empresa.** Cada ação tem permissão de leitura, proposta, execução ou aprovação humana. A política é aplicada no executor, além das instruções do modelo.
6. **Falha é um estado operacional.** Uma ação pendente, aceita pelo provedor, entregue, rejeitada ou incerta deve aparecer como tal. O sistema reconcilia estados incertos e evita efeitos duplicados.
7. **IA nova e isolada.** Não reutilizar decisões, prompts, roteamento ou memória do motor antigo. Interfaces existentes de canais, CRM e integrações podem ser mantidas após validação contratual, com adaptadores novos.
8. **Resultado medido no ambiente.** Resposta convincente não prova que foto chegou, pedido existe, CRM foi alterado ou cliente foi atendido.

## Modelo operacional por empresa

O cadastro da empresa passa a definir um *plano operacional versionado*:

- Objetivos comerciais e etapas da jornada.
- Canais, horários, cobertura e regras de contato.
- Funções e ocupantes: humano, IA, trabalho conjunto ou vaga.
- Produtos e serviços, fontes oficiais, sistemas conectados e política de atualização.
- Campos e etapas do CRM, proposta, pedido e agenda conforme o negócio.
- Regras de preço, desconto, promessas, dados pessoais e ações que exigem aprovação.
- Metas, prazos, critérios de transferência e indicadores de resultado.

Perfis setoriais aceleram a implantação sem determinar o funcionamento: varejo físico e online, imóveis e serviços são os primeiros perfis de prova. Cada perfil declara dados, ações e jornadas específicas. A empresa pode alterar sua composição de equipe e suas regras sem mudar o núcleo do motor.

## Contrato de cada colaborador de IA

Cada função tem manifesto versionado com missão, gatilhos, entradas exigidas, fontes, ferramentas, escopo de autoridade, formato de saída, condições de encerramento, handoff, prazos e métricas. O manifesto não confere permissões sozinho; o executor verifica identidade, empresa, caso, versão e política antes de cada efeito.

Funções candidatas, habilitadas conforme o plano operacional:

| Função | Resultado esperado |
| --- | --- |
| Recepção e SDR | Entender a demanda, obter apenas dados úteis e criar oportunidade qualificada ou destino correto. |
| Consultor comercial | Orientar escolha, lidar com objeções e conduzir proposta ou compra. |
| Especialista de catálogo ou serviço | Resolver entidades específicas e devolver IDs, variantes, fotos, preços, links, disponibilidade e fontes. |
| Operações comerciais | Consultar pedido, pagamento, entrega, agenda e elegibilidade em sistemas autorizados. |
| Registrador de CRM | Propor alterações com evidência, validar conflito e manter próximas ações. |
| Relacionamento | Retomar casos, acompanhar compromissos, pós-venda, recompra e carteira. |
| Gestor assistente | Detectar gargalos, propor mudanças operacionais e medir seu efeito após aprovação. |

Uma função só vira agente com raciocínio próprio quando uma ferramenta determinística ou um procedimento simples não resolve adequadamente o trabalho. O número de agentes é consequência das responsabilidades, não uma meta.

### Como os colaboradores cooperam

Os agentes não trocam mensagens livres entre si nem disputam a mesma conversa. O coordenador mantém um caso com versão, objetivo, responsável e trabalho pendente. Um especialista recebe uma tarefa delimitada com entradas, prazo e permissões; devolve uma resposta estruturada com evidências e grau de incerteza. O responsável pela conversa decide o próximo passo usando essa resposta, e o executor confere de novo versão, destinatário, política e fonte antes de produzir qualquer efeito externo. Handoff para uma pessoa transfere a posse do caso e entrega um resumo verificável: pedido atual, fatos, dúvidas, promessas, ações concluídas, ações incertas e próximo passo. Uma resposta humana posterior passa a integrar o mesmo histórico.

O plano operacional decide quais papéis existem na empresa e quais estão habilitados. Uma loja pode usar recepção, catálogo, consultor e relacionamento; uma imobiliária pode trocar catálogo por imóveis e visitas; uma agência pode usar escopo, proposta e agenda. O mesmo núcleo de caso, autorização, tarefa e recibo permanece. Cada papel tem uma competência testada por jornada, não apenas um nome ou prompt diferente.

### Resolução de conflito e limite de autonomia

O sistema deve distinguir cinco resultados possíveis de uma decisão: responder com evidência suficiente, pedir um dado ao cliente, pedir uma consulta específica a um humano, transferir o atendimento ou aguardar uma ferramenta/recibo. A escolha considera risco e capacidade disponível, não apenas confiança textual do modelo. Fatos de cliente, catálogo, pedido e política da empresa têm fontes distintas. Havendo conflito, a decisão conserva as duas fontes, mostra a divergência ao responsável e impede prometer preço, estoque, foto ou entrega até resolvê-la. A IA não se concede permissão por escrever uma justificativa convincente.

Alterar prompts, modelo, manifesto, política, plano ou versão de ferramenta exige simulação de jornadas e ativação versionada por empresa. O resultado de uma conversa não altera automaticamente essas regras. Correções humanas alimentam casos de avaliação; uma pessoa aprova a mudança operacional.

## Núcleo técnico

### Entidades canônicas

`tenant`, `operating_plan_version`, `person`, `identity_link`, `case`, `conversation`, `event`, `claim`, `commitment`, `task`, `assignment`, `agent_manifest_version`, `action_intent`, `action_receipt`, `approval`, `evaluation_run`.

O evento original é imutável. Visões de Inbox, CRM, agenda e indicadores são projeções corrigíveis. Uma correção humana cria evidência nova e invalida fatos anteriores quando necessário; não apaga o histórico. Produto/serviço, variante, preço e disponibilidade têm identidade, fonte e validade independentes.

### Fluxo de execução por evento

1. Ingerir evento de canal ou sistema, validar origem, gravar payload e chave de deduplicação.
2. Resolver empresa, identidade e caso sem cruzar clientes ou tenants.
3. Agrupar fragmentos próximos quando a política do canal permitir.
4. Adquirir controle da versão do caso; respeitar responsável humano e tarefas em andamento.
5. Montar contexto mínimo suficiente: histórico relevante, fatos com fonte, pendências, plano operacional e dados atuais das ferramentas.
6. Escolher procedimento, ferramenta, especialista de apoio, agente responsável ou handoff.
7. Produzir uma decisão estruturada; validar autorização, evidência, versão e condições comerciais.
8. Executar ações externas fora de transações de banco, com chave idempotente e recibo.
9. Confirmar ou reconciliar efeito; atualizar caso, compromissos, CRM e próxima ação.
10. Emitir rastreio e métricas; escalar falhas que excedem a política de recuperação.

Consultas podem ocorrer em paralelo quando independentes. Envios, mutações e transferências obedecem a ordem e propriedade do caso. Uma mensagem nova, resposta humana, compra ou alteração de estoque pode invalidar uma decisão ainda não executada.

### Ferramentas e adaptadores

Toda ferramenta declara entradas e saídas tipadas, fonte de verdade, permissões, tempo limite, semântica de repetição, tratamento de erro e recibo. Catálogo retorna entidade e variante com fotos associadas; pedido retorna estado confirmado; canal retorna aceite e, quando disponível, entrega. O texto gerado não substitui recibos.

### Execução durável

Webhooks registram e reconhecem eventos rapidamente. Trabalhadores separados executam tarefas demoradas. Estado persistente permite retomada após reinício. Repetição externa usa idempotência e reconciliação; estado incerto permanece explícito até confirmação. Escolher infraestrutura de fila/fluxo após provar requisitos de volume, latência e recuperação.

## Experiência de produto

1. **Diagnóstico:** mapa de canais, horários, funções, metas, sistemas, perdas e lacunas de cobertura.
2. **Equipe:** funções com ocupante humano/IA/híbrido, escopo, capacidade, jornada, autonomia e desempenho.
3. **Sala de operação:** casos, responsáveis, compromissos, filas, aprovações e falhas com ação clara.
4. **Conversa e ficha:** objetivo do cliente, fatos confirmados, hipóteses, ações feitas, próximo passo e passagem entre humano e IA.
5. **Procedimentos e conhecimento:** configuração em linguagem comercial, com fontes e regras executáveis; versões e simulações antes de ativar.
6. **Resultados:** conversão, receita atribuível, tempos, compromissos cumpridos, recuperação, transferências, qualidade e custo por resultado.

Controles de runtime e logs detalhados ficam na camada avançada. O trabalhador vê o caso e sua próxima ação; o gestor vê cobertura e resultado.

## Diferenciais a desenvolver

- **Mapa de cobertura:** identifica horários, canais e etapas sem responsável capaz de agir.
- **Livro de compromissos:** transforma promessas em trabalho com prazo e confirmação.
- **Gêmeo de operação:** reproduz jornadas e falhas antes de ativar uma configuração.
- **Consulta específica ao humano:** pede uma informação ou aprovação e permite que a IA conclua o caso sem transferi-lo integralmente.
- **Detecção de lacunas:** identifica fonte incompleta, integração falhando, política contraditória e transferências recorrentes; cria proposta de correção.
- **Aprendizado controlado:** correções humanas geram casos de avaliação e propostas versionadas; não alteram automaticamente regras ou fatos.

## Etapas da missão e portas de qualidade

### 0. Inventário e linha de base

Mapear promessas públicas, telas, rotas, fluxos reais, dependências e estado publicado. Registrar para cada capacidade: existe no código, está conectada ao fluxo, foi testada em laboratório e foi confirmada em produção. Preservar dados e rotas legadas. Escolher jornadas representativas e capturar falhas atuais. **Saída:** matriz de verdade e arquitetura alvo revisáveis.

### 1. Transporte, identidade e casos

Provar ingestão e envio de texto, áudio, imagem e documento, deduplicação, ordem, identidade e isolamento entre empresas. Implantar caso e diário de eventos sem interromper a operação atual. **Saída:** jornadas com recibos e recuperação após falha.

### 2. Trabalho, compromissos e memória

Implantar tarefas duráveis, responsáveis, prazos, fatos com fonte, correção humana e retomada após intervalo longo. **Saída:** atendimento atravessa humano, IA e reinício sem perder a negociação correta.

### 3. Planos operacionais, agentes e autoridade

Implantar plano por empresa, manifestos, coordenador, especialistas, ferramentas e aprovação. Executar em sombra antes do envio automático. **Saída:** decisões reproduzíveis, isolamento de permissões e handoffs completos.

### 4. Jornadas comerciais por setor

Varejo: campanha até escolha, variante, foto, link, pedido e pós-venda. Imóveis: demanda até imóvel, visita e proposta. Serviços: diagnóstico até escopo, agenda e proposta. **Saída:** estados finais conferidos nos sistemas, com ações humanas e da IA na mesma jornada.

### 5. Produto utilizável pela empresa

Implantar diagnóstico, equipe, sala de operação, caso, configuração e resultados na área do cliente. Unificar percursos antigos e preservar rotas. **Saída:** operador configura e supervisiona sem editar código ou ler logs técnicos.

### 6. Proatividade, análise e otimização

Ativar retornos, pós-venda, carteira e propostas de melhoria com política de contato e cancelamento por eventos novos. **Saída:** ações no momento correto, sem duplicação ou abordagem após mudança de estado.

### 7. Validação e publicação progressiva

Executar avaliações multietapa com dados de laboratório e contas piloto, testar falhas e reversão, medir qualidade e custo por resultado, ampliar por função/canal/tenant. **Saída:** relatório de escopo comprovado, pendências e resultados observados. Nenhuma capacidade vira promessa comercial universal sem prova no ambiente correspondente.

### Prova exigida por capacidade

Cada capacidade terá uma ficha com empresa de teste, canal, integração, versão do plano e código, entrada, decisão, efeitos esperados, recibos, projeção visível ao operador e tratamento de erro. Os testes incluem mensagens fragmentadas, troca de assunto, mesma pessoa com mais de um negócio, mudança de preço ou estoque, intervenção humana, indisponibilidade da ferramenta, repetição de webhook, falha após envio sem resposta e reinício do trabalhador. Mediremos tempo de primeiro retorno, tempo até resolução, entrega de mídia, precisão de produto/variante, coerência do CRM, compromissos vencidos, transferências úteis, conversão e custo por caso. Metas numéricas só serão fixadas depois da linha de base e do contrato de cada canal; erros de destinatário, mistura entre empresas, mídia de produto diferente e alegação de entrega sem recibo bloqueiam a ativação.

## Critério de conclusão

A missão termina quando uma empresa consegue configurar e operar uma equipe mista na interface; as jornadas essenciais de varejo, imóveis e serviços completam o percurso previsto com contexto contínuo, dados de fonte correta, ações e mídia comprovadas, CRM coerente, compromissos cumpridos ou escalados, recuperação de falhas e supervisão humana. Não podem permanecer falhas críticas de troca de tenant/cliente/caso, envio duplicado ou ao destinatário errado, promessa de efeito não confirmado, produto/mídia incompatíveis ou perda silenciosa de trabalho. O estado publicado e os limites de cada integração devem estar documentados com evidências.

## Refinamento: o que faz isso ser uma equipe operacional

O produto terá **um livro de trabalho por empresa**, com casos, tarefas, compromissos, ações e recibos. Inbox, CRM, agenda e relatórios serão maneiras de ver e agir sobre esse mesmo trabalho. Um agente não ganha uma segunda memória ou um CRM próprio: ele recebe um recorte autorizado do caso e devolve um resultado tipado ao livro comum. A empresa pode substituir um agente por uma pessoa no mesmo papel sem migrar o histórico.

Cada função deve declarar três contratos distintos: **decisão** (o que pode escolher), **ferramenta** (o que pode consultar ou propor) e **efeito** (o que pode executar). A seleção de um modelo não executa nada. O executor checa novamente empresa, caso, pessoa, canal, versão do plano, fonte, janela de contato, conteúdo e destinatário. Tarefas de especialistas são trabalhos com entrada, prazo, estado, resultado e evidência; o coordenador só volta a decidir depois de receber um resultado válido ou um erro explícito. Pessoa e IA não devem responder ao mesmo cliente simultaneamente sem uma regra de posse definida.

O plano operacional da empresa é uma composição de capacidades, não um pacote de prompts setoriais. Ele informa quais papéis existem, quem os ocupa, quais sistemas são fontes oficiais, quais dados a empresa pede, em que momento o atendimento passa a um humano e que ações requerem aprovação. Uma fonte conectada não implica qualidade suficiente: o plano precisa distinguir `conectado`, `consultável`, `verificado na jornada` e `autorizado para execução`. O motor deve explicar ao operador qual capacidade está bloqueada e qual ação concreta resolve o bloqueio.

Para cada jornada, haverá um **estado de encerramento verificável**: venda comprovada por pedido, visita confirmada em agenda, proposta aceita, dúvida respondida com fonte ou transferência recebida por pessoa. `Mensagem enviada` é uma etapa intermediária. A jornada termina somente quando o resultado de negócio ou a impossibilidade justificada está registrado. Se uma integração falha, o sistema conserva a tarefa e o contexto para retomada; ele não recomeça o atendimento como se fosse novo.

### Sequência executável de entrega

1. Fechar o contrato do caso, da identidade, da posse e dos recibos em um canal piloto; impedir duplicidade e respostas concorrentes.
2. Completar a decisão do coordenador com resultados de especialistas, resposta fundamentada, aprovação e transferência humana com resumo e aviso ao cliente.
3. Completar catálogo e mídia: interpretação da intenção, entidade e variante exatas, preço e disponibilidade atuais, imagem associada ao item escolhido, link e comprovante de entrega. Bloquear foto quando a associação não puder ser demonstrada.
4. Conectar atualização de CRM, agenda, proposta e pedido por ferramentas tipadas com eventos e reconciliação; ligar compromissos a ações e prazos.
5. Expor configuração de equipe, plano, fontes e supervisão na área do cliente; deixar capacidades incompletas visíveis como pendências operacionais, sem prometer funcionamento.
6. Validar jornadas inteiras em loja, imobiliária e serviços com pessoas e agentes alternando a posse, inclusive falhas, retornos dias depois e mudança de assunto.
7. Ativar empresa por empresa, com versão de plano fixada, fila legada drenada, observação de recibos e reversão definida; ampliar apenas o que passou pelos critérios de prova.

Nenhum teste de função isolada substitui a prova de uma jornada: entrada real, decisão, ferramenta, ação, recibo, projeção e resultado precisam concordar. A missão permanece aberta até essa sequência estar comprovada.

### Máquina de trabalho e limites dos agentes

Cada caso tem um único fluxo de responsabilidade: `novo`, `em_triagem`, `aguardando_especialista`, `aguardando_cliente`, `aguardando_humano`, `aguardando_recibo`, `em_execucao`, `resolvido` ou `bloqueado`. A transição registra evento, motivo, responsável e versão. Um agente pode propor a transição, mas somente o coordenador persiste o estado; o executor é o único componente que produz efeitos externos. Tarefas e compromissos continuam visíveis quando o processo falha ou reinicia. Um estado `resolvido` exige critério de negócio específico da empresa, nunca apenas uma frase convincente da IA.

Uma capacidade só pode ficar `ativa` para uma empresa se sua fonte estiver identificada, a ferramenta tiver contrato de erro e idempotência, a política de ação estiver publicada e a jornada relevante tiver sido comprovada. A capacidade pode estar `não configurada`, `conectada`, `em validação`, `ativa`, `degradada` ou `suspensa`. O coordenador recebe esse estado estruturado e não tenta compensar uma fonte ausente inventando fatos. A sala de operação mostra o bloqueio e o próximo passo concreto para corrigir conexão, dados, política ou atendimento.

O caso distingue **pedido do cliente**, **candidatos encontrados**, **item selecionado**, **variante confirmada**, **fonte consultada** e **efeito entregue**. Para catálogo, a IA pode interpretar apelidos e erros de escrita para pesquisar, mas a interpretação não é confirmação do item. Uma foto só sai se o produto e a variante da conversa coincidirem com IDs atuais da fonte e a mídia estiver associada àquela variante; se faltar prova, o sistema pergunta ou passa a um humano. A mesma separação vale para imóvel e unidade, serviço e pacote, proposta e versão, pedido e status.

O coordenador também precisa de um orçamento operacional por caso: limite de chamadas, tempo, custo, tentativas e critérios de escalada. Tentativas sucessivas sem informação nova não formam progresso. Toda chamada de ferramenta carrega empresa, caso, tarefa, versão, prazo e chave de correlação. Uma decisão que chegou depois de uma mensagem nova ou transferência de responsabilidade é descartada. Respostas de modelos e ferramentas são rastreadas separadamente dos fatos e dos recibos.

Antes de ampliar um piloto, a avaliação deve medir pelo menos: precisão do próximo passo, identidade e caso corretos, consistência do CRM, recuperação de promessas, escolha de produto/variante/imagem, entrega no canal, taxa de handoff útil, latência por etapa e custo por resultado. Amostras difíceis incluem gírias, erros de escrita, troca de assunto, conversa iniciada por humano, mais de um negócio com a mesma pessoa e ferramentas fora do ar. Uma regressão em segurança ou continuidade bloqueia a ampliação mesmo que a taxa de resposta pareça melhorar.

## Linha de base inicial desta sessão

O repositório usa Next.js/TypeScript e Firebase. A área do cliente contém superfícies separadas de Inbox, CRM, pipeline, IA, handoffs, automações, agenda, go-live e relatórios. Há documentação anterior que declara várias capacidades como existentes em código, mas também registra validações de produção pendentes. O worktree contém alterações anteriores não relacionadas a esta missão; elas devem ser preservadas. Este levantamento é preliminar e não certifica o comportamento publicado.
