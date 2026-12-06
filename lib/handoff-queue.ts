export type HandoffQueueRow = {
  chatId: string;
  version: string;
  contactName: string;
  channel: string;
  reason: string;
  requestedAt: number;
  ownerName: string;
  priority: "high" | "medium" | "low";
  aiPaused: boolean;
  canOpen: boolean;
  canClaim: boolean;
};

export function handoffQueueHref(tenantId?: string, chatId?: string) {
  const query = new URLSearchParams();
  if (tenantId) query.set("tenantId", tenantId);
  if (chatId) query.set("chatId", chatId);
  return `/cliente/painel/handoffs${query.size ? `?${query}` : ""}`;
}
