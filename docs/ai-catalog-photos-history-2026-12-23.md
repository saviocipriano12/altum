# Fotos do catálogo e recuperação de histórico

## Comportamento

- Pedidos de foto usam a loja conectada e o produto discutido. Uma seleção ambígua pede esclarecimento.
- A variante exata fornece suas imagens; uma galeria compartilhada só serve quando o produto não tem variação visual. Não é necessário inventar um tamanho para mostrar o modelo.
- Até três fotos por resposta. Pedir mais consulta imagens ainda não confirmadas como enviadas, dentro da janela consultada.
- Fotos incompatíveis são convertidas para JPEG antes do envio. Origem, limites de download, formato, bytes e armazenamento privado são conferidos.
- A fila mantém a autorização do atendimento, seleção, origem, conexão e prazo. Confirmação incerta exige reconciliação, sem reenvio automático nem mensagem falsa de sucesso/falha.
- A confirmação do envio é registrada com a imagem; não se cria uma segunda mensagem de texto dizendo que a foto foi enviada.

## Memória

- A janela recente continua com 80 turnos. Referências antigas, perguntas pessoais e retornos após pausa podem buscar até 500 turnos da mesma conversa e negociação, em até oito páginas de 75 registros.
- A aplicação seleciona até 12 fontes literais, preserva perguntas e respostas adjacentes e limita os trechos a 12 mil caracteres. A busca é parcial e explicitamente identificada como tal.
- Edições, exclusões ou recriação de uma fonte revogam a resposta pendente. Trocar cliente, conversa ou negociação também impede reutilizar a autorização.
- Preço e estoque antigos não comprovam a situação atual. O pedido atual continua por último na entrada do modelo e correções recentes prevalecem.
- Essa recuperação não é memória ilimitada: mensagens além do limite, apagadas, importadas depois da origem, de outra negociação ou sem transcrição válida não são recuperadas como fatos.

## Validação

Testes com empresas fictícias, Firestore/Storage/Auth locais e transportes simulados. Incluem o handler de recebimento, imagens reais geradas para teste, variante/galeria, repetição, falha de confirmação, revogação da conexão, pausa humana, exclusão do teste, lembrança com 30 dias e mais de 80 turnos e alteração de fontes.

O lote preserva os controles de teste existentes. Não ativa atendimento geral, não agenda retornos e não reproduz mensagens de clientes reais. Não executa compras ou pagamentos. Testes de linguagem com provedor simulado verificam a integração, não equivalem à homologação de todas as conversas reais.

Referência de compatibilidade de mídia: [tipos e limites de WhatsApp documentados pela AWS](https://docs.aws.amazon.com/social-messaging/latest/userguide/supported-media-types.html). Implementação usa a dependência `sharp` já existente.
