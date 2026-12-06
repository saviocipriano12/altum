import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { activityDateIso } from "@/lib/crm-activity";
import { canAccessAssignedCommercialRecord } from "@/lib/commercial-record-access";
import { currentChatAuthority, loadCurrentChatChannels } from "@/lib/server/current-chat-authority";
import type { TenantMembership } from "@/lib/server/tenant";

export type FollowUpConversationContext = { chatId: string; latestReplyAt: string | null };
type Task = { id: string; leadId?: string; sourceChatId?: unknown; createdAt?: unknown; status: "pending" | "done" };

function latestReplyAfterCreation(task: Task, chat: Record<string, unknown>) {
  if (task.status !== "pending") return null;
  const created = Date.parse(activityDateIso(task.createdAt) || "");
  const inbound = Math.max(
    Date.parse(activityDateIso(chat.lastClientMessageAt) || "") || 0,
    Date.parse(activityDateIso(chat.lastInboundOccurredAtMs) || "") || 0,
  );
  const outbound = Date.parse(activityDateIso(chat.lastAgentMessageAt) || "") || 0;
  return Number.isFinite(created) && inbound > created && inbound > outbound ? new Date(inbound).toISOString() : null;
}

export async function readFollowUpConversationContexts(
  tenantId: string, userId: string, membership: TenantMembership, tasks: Task[],
) {
  const ids = [...new Set(tasks.map(task => commercialRecordId(task.sourceChatId)).filter((id): id is string => id !== null))];
  const chats = new Map<string, Record<string, unknown>>();
  const contexts = new Map<string, FollowUpConversationContext>();
  for (let start = 0; start < ids.length; start += 200) {
    const refs = ids.slice(start, start + 200).map(id => adminDb.collection("chats").doc(id));
    const docs = await adminDb.getAll(...refs, { fieldMask: [
      "tenantId", "leadId", "channelId", "assignedTo", "ownerId", "ownerUserId", "assignedUserId", "responsavelId",
      "channelScope", "channelOwnerUserId", "deletedAt", "opportunityUnlinked",
      "lastClientMessageAt", "lastAgentMessageAt", "lastInboundOccurredAtMs",
    ] });
    for (const doc of docs) {
      const data = doc.data();
      if (data?.tenantId === tenantId && !data.deletedAt && data.opportunityUnlinked !== true) chats.set(doc.id, data);
    }
  }
  const channels = await loadCurrentChatChannels(tenantId, [...chats.values()]);
  for (const task of tasks) {
    const chatId = commercialRecordId(task.sourceChatId);
    const record = chatId ? chats.get(chatId) : null;
    if (!chatId || !record || record.leadId !== task.leadId) continue;
    const current = currentChatAuthority(tenantId, record, channels);
    if (current && canAccessAssignedCommercialRecord(membership, userId, current)) {
      contexts.set(task.id, { chatId, latestReplyAt: latestReplyAfterCreation(task, current) });
    }
  }
  return contexts;
}
