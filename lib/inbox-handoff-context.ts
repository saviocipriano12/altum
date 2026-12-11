export type InboxHandoffSource = { messageId: string; generation: string; revision: string | null };

export const appointmentHandoffReasons = {
  reschedule: "appointment_reschedule_needs_team",
  cancel: "appointment_cancel_needs_team",
} as const;

export function appointmentHandoffKind(reason: unknown) {
  if (typeof reason !== "string") return undefined;
  const code = reason.split(":").at(-1)?.trim();
  if (code === appointmentHandoffReasons.reschedule) return "reschedule" as const;
  if (code === appointmentHandoffReasons.cancel) return "cancel" as const;
  return undefined;
}

export type InboxAppointmentRequest = { kind: keyof typeof appointmentHandoffReasons;
  appointment: { id: string; leadId: string; title: string; statusLabel?: string | null; schedule?: string | null } | null };
export type InboxHandoffUpdate = { text: string; source: InboxHandoffSource };
export type InboxHandoffDetails = { text: string | null; source?: InboxHandoffSource | null;
  appointmentRequest?: InboxAppointmentRequest | null; customerUpdate?: InboxHandoffUpdate | null };

export function nextInboxHandoffAction(input: {
  meetingChange?: "reschedule" | "cancel";
  hasCustomerUpdate?: boolean;
  awaitingHuman: boolean;
  canTakeover: boolean;
  hasCommitments: boolean;
}) {
  if (input.hasCustomerUpdate) return "Confira a resposta mais recente do cliente antes de continuar.";
  if (input.meetingChange === "reschedule") return "Confira o horário na Agenda e combine outro com o cliente.";
  if (input.meetingChange === "cancel") return "Confira o compromisso na Agenda antes de confirmar o cancelamento.";
  if (input.awaitingHuman && input.canTakeover) return "Assuma a conversa para responder ao cliente.";
  if (input.awaitingHuman) return "Aguarde a pessoa responsável assumir a conversa.";
  if (input.hasCommitments) return "Confira os combinados em aberto antes de continuar o atendimento.";
  return "Confira o pedido original e continue a conversa.";
}
