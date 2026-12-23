# Atendimento: contexto, áudio e ferramentas

Este lote melhora o motor `model_led_v1` sem ativá-lo para outras empresas ou conversas. O piloto continua exclusivo; retornos proativos permanecem desligados.

## Comportamento

- Preservar a transcrição original e as correções no fim; separar armazenamento dos limites do contexto enviado ao modelo. Qualquer omissão no prompt fica explícita.
- Aceitar respostas curtas compreensíveis e tratar áudio incompreensível como indisponível. Anexo alterado não reutiliza interpretação antiga.
- Agrupar fragmentos pendentes apenas dentro das fronteiras de tempo, mensagem, cliente e geração existentes.
- Utilizar no histórico a transcrição do áudio efetivamente enviado. Links e detalhes que não cabem na voz recebem texto pela fila durável.
- Separar orçamento do comprador de preço comercial; reaproveitar tamanho com evidência e priorizar uma alteração explícita atual sobre resumos antigos.
- Distinguir atualização de preferência, pergunta de memória, pedido de mídia e consulta comercial. Informar cidade ou orçamento não exige apresentar novamente um produto.
- Consultar uma amostra limitada e real do catálogo quando o comprador ainda não conhece nomes de modelos.
- Conferir novamente preço e variante da seleção vinculada; responder perguntas simultâneas com as respectivas fontes, sem reiniciar a qualificação.
- Reparar uma proposta de ferramenta inválida uma única vez; não transformar palavras da conversa em busca de produto quando falta uma seleção anterior.
- Não inferir gola, material ou autenticidade a partir da preferência do comprador. Conferir atributos da redação comercial com o resultado retornado.
- Remover perguntas opcionais repetidas preservando valores, orientações e links verificados.
- Avisar uma falha temporária do modelo sem pausar o chat por esse motivo; a próxima mensagem pode ser atendida.

## Verificação e limites

Os testes usam empresas fictícias, Firestore/Storage locais e transportes simulados. As chamadas de modelo de desenvolvimento utilizam o registro cumulativo autorizado, sem reset, e mantêm a reserva de qualquer resultado incerto.

Testes relevantes: `ai-customer-content`, `ai-audio-comprehension`, `ai-customer-fragments-handler`, `ai-service-recovery-handler`, `ai-catalog-plan-recovery-handler`, `ai-model-led-catalog`, `ai-text-delivery`, `ai-voice-delivery`, composição e catálogo Shopify. Conferir a resposta capturada na saída, não apenas o rascunho.

Áudio sintético e transporte simulado não homologam compreensão acústica nem qualidade da voz no WhatsApp real. O histórico imediato e os resumos continuam limitados. Recuperação de fontes além da janela, envio completo de fotos neste piloto, referências ambíguas e cobertura ampla de outros negócios/pós-venda continuam no plano de atendimento. Não há alegação de memória ilimitada ou atendimento infalível.
