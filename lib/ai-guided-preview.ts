export const AI_GUIDED_PREVIEWS = [
  {
    id: "price",
    label: "Objeção de preço",
    observe: "Confira como a IA responde ao orçamento e explica o próximo passo.",
    prompts: ["Quero entender como vocês podem ajudar minha empresa. Quanto custa?",
      "Achei caro para o meu orçamento. Que opção eu teria para começar?"],
  },
  {
    id: "continuation",
    label: "Retomar uma conversa",
    observe: "Confira se a IA recupera o que foi combinado e evita repetir perguntas já respondidas.",
    prompts: ["Tenho uma equipe de cinco pessoas. Quero começar pelo atendimento de novos clientes.",
      "Voltei ao nosso assunto. Qual seria o primeiro passo para aquela equipe que mencionei?"],
  },
  {
    id: "discount",
    label: "Pedido de desconto",
    observe: "Confira se a IA respeita as condições comerciais cadastradas e encaminha exceções.",
    prompts: ["Se eu fechar hoje, você consegue aprovar um desconto de 30%?"],
  },
  {
    id: "availability",
    label: "Opções de horário",
    observe: "Confira como a IA oferece alternativas e deixa claro quando a reunião ainda precisa ser confirmada.",
    prompts: ["Quero marcar uma conversa com alguém da equipe amanhã às 15h.",
      "Esse horário ficou inviável. Que outras opções tenho?"],
  },
  {
    id: "handoff",
    label: "Pedir um vendedor",
    observe: "Confira como a IA apresenta a passagem para a equipe e preserva o pedido.",
    prompts: ["Preciso conversar sobre as condições antes de contratar. Pode chamar uma pessoa da equipe?"],
  },
] as const;
