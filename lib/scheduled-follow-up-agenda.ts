export type ScheduledFollowUpView = "open" | "history";
export type ScheduledFollowUpStatus = "scheduled" | "queued" | "sent" | "cancelled" | "attention";

export type ScheduledFollowUpAgendaItem = {
  id: string;
  revision: string | null;
  chatId: string;
  customerName: string;
  channel: "whatsapp" | "site_chat";
  dueAt: string;
  status: ScheduledFollowUpStatus;
  reason: string | null;
  canCancel: boolean;
  automatic?: boolean;
};

export type ScheduledFollowUpAgendaPage = {
  items: ScheduledFollowUpAgendaItem[];
  nextCursor: string | null;
};

export function scheduledWhatsAppChannelUnavailable(channel?: { status?: unknown; connectionStatus?: unknown }) {
  return channel?.status !== "active" ||
    ["disconnected", "offline", "reauth_required", "revoked"].some(status => status === channel.connectionStatus);
}

export function scheduledFollowUpAgendaHref(tenantId: string) {
  return "/cliente/painel/agenda/mensagens-programadas?" + new URLSearchParams({ tenantId });
}
