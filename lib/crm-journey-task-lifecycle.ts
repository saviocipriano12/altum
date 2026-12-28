import { activityDateIso } from "./crm-activity";

export type JourneyTaskOccurrence = {
  tenantId: string; leadId: string; chatId: string; messageId: string; sender: "client" | "agent";
  leadGeneration: string; leadCreatedAtMs: number; chatGeneration: string; chatCreatedAtMs: number;
  messageCreatedAtMs: number; occurredAtMs: number; selectionId?: string;
};
export type JourneyTaskResolution = { status: "done" | "canceled"; reason: "newer_inbound" | "reply_registered" | "customer_replied" | "waiting_restarted" };

function generation(value: unknown) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return null;
  const row = value as { seconds?: number; nanoseconds?: number; _seconds?: number; _nanoseconds?: number };
  const seconds = row.seconds ?? row._seconds, nanos = row.nanoseconds ?? row._nanoseconds;
  return Number.isInteger(seconds) && Number.isInteger(nanos) ? `${seconds}:${nanos}` : null;
}

/** Only routine, untouched reminders have an automatic completion meaning.
 * A message never proves that a proposal, meeting, payment or promise happened. */
export function resolveJourneyTask(task: Record<string, unknown>, taskCreatedAtMs: number, event: JourneyTaskOccurrence, replacingReply = false): JourneyTaskResolution | null {
  if (task.tenantId !== event.tenantId || task.leadId !== event.leadId || task.status !== "pending" || task.source !== "crm_automation" ||
      Number(task.version || 1) !== 1 || task.updatedBy || task.updatedByName || task.completedAt || task.canceledAt) return null;
  const reason = String(task.reasonCode || "");
  if (!["sales_journey_send_first_contact", "sales_journey_reply_now", "sales_journey_wait_for_reply", "sales_journey_follow_up"].includes(reason) ||
      typeof task.taskKey !== "string" || !task.taskKey.startsWith(`${reason}:`)) return null;
  const created = activityDateIso(task.createdAt);
  const createdAtMs = created ? Date.parse(created) : 0;
  // Check both the stored business date and the actual record generation.
  // Imported history or a recreated lead cannot silently finish today's work.
  if (![createdAtMs, taskCreatedAtMs, event.leadCreatedAtMs, event.messageCreatedAtMs, event.occurredAtMs].every(value => Number.isFinite(value) && value > 0) ||
      taskCreatedAtMs < event.leadCreatedAtMs || event.messageCreatedAtMs <= taskCreatedAtMs ||
      event.occurredAtMs < Math.max(createdAtMs, taskCreatedAtMs)) return null;
  if (task.sourceLeadGeneration && generation(task.sourceLeadGeneration) !== event.leadGeneration) return null;
  if ((task.sourceSelectionId || "") !== (event.selectionId || "")) return null;
  if (task.sourceChatId) {
    if (task.sourceChatId !== event.chatId || taskCreatedAtMs < event.chatCreatedAtMs ||
        task.sourceChatGeneration && generation(task.sourceChatGeneration) !== event.chatGeneration) return null;
  } else if (reason !== "sales_journey_send_first_contact") return null;
  if (task.sourceMessageId === event.messageId) return null;
  if (event.sender === "client") {
    if (reason === "sales_journey_reply_now") return replacingReply && task.sourceMessageId && task.sourceChatId === event.chatId
      ? { status:"canceled", reason:"newer_inbound" } : null;
    return { status: "canceled", reason: "customer_replied" };
  }
  if (reason === "sales_journey_wait_for_reply") return { status: "canceled", reason: "waiting_restarted" };
  return reason === "sales_journey_send_first_contact" || reason === "sales_journey_reply_now" || reason === "sales_journey_follow_up"
    ? { status: "done", reason: "reply_registered" } : null;
}
