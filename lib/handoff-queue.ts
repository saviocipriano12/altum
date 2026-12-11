import { appointmentHandoffKind } from "./inbox-handoff-context";

export type HandoffQueueRow = {
  chatId: string;
  version: string;
  contactName: string;
  channel: string;
  reason: string;
  requestedAt: number;
  ownerName: string;
  ownedByViewer: boolean;
  priority: "high" | "medium" | "low";
  aiPaused: boolean;
  canOpen: boolean;
  canClaim: boolean;
};

export function handoffReasonLabel(reason: string) {
  const code = reason.split(":").at(-1)?.trim();
  if (code === "lead_requested_human" || code === "published_team_handoff_accepted") {
    return "Cliente pediu para falar com a equipe.";
  }
  const meetingChange = appointmentHandoffKind(code);
  if (meetingChange === "reschedule") return "Cliente pediu para remarcar um compromisso.";
  if (meetingChange === "cancel") return "Cliente pediu para cancelar um compromisso.";
  if (code === "appointment_request_needs_team") return "Cliente pediu ajuda para marcar uma reunião.";
  if (code?.startsWith("missing_verified_") || code === "conflicting_published_prices") {
    return "O assistente precisa que a equipe confirme uma informação.";
  }
  if (code === "tenant_context_not_configured") return "O assistente precisa de informações da empresa para responder.";
  return reason && /\s/u.test(reason) && !/\b\w+_\w+\b/.test(reason) ? reason : "";
}

export function handoffQueueHref(tenantId?: string, chatId?: string) {
  const query = new URLSearchParams();
  if (tenantId) query.set("tenantId", tenantId);
  if (chatId) query.set("chatId", chatId);
  return `/cliente/painel/handoffs${query.size ? `?${query}` : ""}`;
}
