import "server-only";
import { FieldValue, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { proactiveChatActivity } from "@/lib/server/ai/proactive-activity";
import { observationSnapshotVersion } from "./observation-receipt-identity";

export const scheduledFollowUpJobType = "commercial_scheduled_follow_up";
export const scheduledFollowUpReplyReason = "O cliente respondeu. Confira as conversas da oportunidade.";

/** Called before committing a new inbound cursor. Outbound work that has already
 * been queued remains subject to its own authorization and delivery receipt. */
export async function cancelScheduledFollowUpsForReply(
  tx: Transaction, tenantId: string, chat: DocumentData, occurredAtMs: number,
) {
  const leadId = commercialRecordId(chat.leadId);
  if (!leadId || chat.tenantId !== tenantId || chat.deletedAt || chat.opportunityUnlinked === true ||
      chat.isGroup === true || chat.status === "merged") return;

  const conversations = await tx.get(proactiveChatActivity(tenantId, leadId));
  const origins = new Map<string, (typeof conversations.docs)[number]>();
  for (const origin of conversations.docs) {
    const id = commercialRecordId(origin.get("commercialFollowUpId"));
    if (id && /^[a-f0-9]{64}$/.test(id) && !origin.get("deletedAt") && origin.get("opportunityUnlinked") !== true &&
        origin.get("status") !== "merged") origins.set(origin.id, origin);
  }
  if (!origins.size) return;
  const jobs = adminDb.collection("jobs");
  const scheduleIds = new Set([...origins.values()].map(origin => String(origin.get("commercialFollowUpId"))));
  const [lead, schedules] = await Promise.all([
    tx.get(adminDb.collection("leads").doc(leadId)),
    tx.getAll(...[...scheduleIds].map(id => jobs.doc(id))),
  ]);
  if (lead.get("tenantId") !== tenantId || lead.get("deletedAt")) return;
  const leadGeneration = observationSnapshotVersion(lead.createTime);
  for (const schedule of schedules) {
    const row = schedule.data();
    const origin = row && origins.get(row.chatId);
    if (!row || row.type !== scheduledFollowUpJobType || row.status !== "scheduled" || row.outboundJobId ||
        row.tenantId !== tenantId || row.leadId !== leadId || row.leadGeneration !== leadGeneration ||
        !origin || origin.get("commercialFollowUpId") !== schedule.id ||
        row.chatGeneration !== observationSnapshotVersion(origin.createTime) ||
        typeof row.sourceAt !== "number" || !Number.isFinite(row.sourceAt) || row.sourceAt >= occurredAtMs) continue;
    tx.update(schedule.ref, {
      status: "cancelled", endReason: scheduledFollowUpReplyReason, updatedAt: FieldValue.serverTimestamp(),
    });
  }
}
