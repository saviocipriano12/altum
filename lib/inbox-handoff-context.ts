export type InboxHandoffSource = { messageId: string; generation: string; revision: string | null };

export function nextInboxHandoffAction(input: {
  meetingChange?: "reschedule" | "cancel";
  awaitingHuman: boolean;
  canTakeover: boolean;
  hasCommitments: boolean;
}) {
  if (input.meetingChange === "reschedule") return "Confira o horário na Agenda e combine outro com o cliente.";
  if (input.meetingChange === "cancel") return "Confira o compromisso na Agenda antes de confirmar o cancelamento.";
  if (input.awaitingHuman && input.canTakeover) return "Assuma a conversa para responder ao cliente.";
  if (input.awaitingHuman) return "Aguarde a pessoa responsável assumir a conversa.";
  if (input.hasCommitments) return "Confira os combinados em aberto antes de continuar o atendimento.";
  return "Confira o pedido original e continue a conversa.";
}
