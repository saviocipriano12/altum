import { adminDb } from "@/app/lib/server/firebase-admin";
import { activityDateIso } from "@/lib/crm-activity";

export function proactiveTime(value: unknown) {
  return Date.parse(activityDateIso(value) || "") || 0;
}

export function proactiveChatActivity(tenantId: string, leadId: string) {
  return adminDb.collection("chats").where("tenantId", "==", tenantId).where("leadId", "==", leadId)
    .select("deletedAt", "opportunityUnlinked", "status", "lastClientMessageAt", "lastInboundOccurredAtMs",
      "lastAgentMessageAt", "lastAgentMessageId", "lastMessageTime", "commercialFollowUpId");
}

export function summarizeProactiveChatActivity(chats: FirebaseFirestore.QuerySnapshot) {
  let latestReplyAt = 0;
  let latestAgentAt = 0;
  let latestActivityAt = 0;
  for (const doc of chats.docs) {
    const chat = doc.data();
    if (chat.deletedAt || chat.opportunityUnlinked === true) continue;
    latestReplyAt = Math.max(latestReplyAt, proactiveTime(chat.lastClientMessageAt), proactiveTime(chat.lastInboundOccurredAtMs));
    latestAgentAt = Math.max(latestAgentAt, proactiveTime(chat.lastAgentMessageAt));
    latestActivityAt = Math.max(latestActivityAt, latestReplyAt, latestAgentAt, proactiveTime(chat.lastMessageTime));
  }
  return { latestReplyAt, latestAgentAt, latestActivityAt };
}

export function isProactiveFollowUp(kind: unknown) {
  return kind === "hot_lead_recovery" || kind === "proposal_followup";
}

export function proactiveContactRestricted(lead: Record<string, unknown>) {
  const customFields = lead.customFields as Record<string, unknown> | undefined;
  const consent = lead.consent as Record<string, unknown> | undefined;
  const leadStatus = String(lead.status || "").trim().toLowerCase();
  return lead.doNotContact === true || customFields?.do_not_contact === true ||
    consent?.whatsapp === false || customFields?.consent_whatsapp === false ||
    ["won", "lost", "closed", "canceled", "cancelled", "ganho", "perdido"].includes(leadStatus);
}

export function isObsoleteProactiveFollowUp(
  item: Record<string, unknown>, lead: Record<string, unknown>, latestReplyAt: number,
) {
  if (!isProactiveFollowUp(item.kind)) return false;
  const suggestedAt = proactiveTime(item.suggestedAtMs) || proactiveTime(item.createdAt);
  return proactiveContactRestricted(lead) || (suggestedAt > 0 && latestReplyAt >= suggestedAt);
}
