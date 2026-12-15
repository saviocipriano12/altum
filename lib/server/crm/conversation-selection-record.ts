import { createHash } from "node:crypto";
import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { observationSnapshotVersion as version } from "./observation-receipt-identity";

/** Both selection entry points call this after their own live authorization and
 * identity checks. The event and chat patch must commit in the same transaction. */
export function conversationSelectionRecord(input: {
  tenantId: string; chat: DocumentSnapshot; target: DocumentSnapshot | null; contact: DocumentSnapshot | null;
  actorId: string; actorName: string; requestId: string; requestHash: string; beforeLeadId: string | null;
}) {
  const { tenantId, chat, target, contact, actorId, actorName, requestId, requestHash, beforeLeadId } = input;
  const id = `context_${createHash("sha256").update(JSON.stringify([tenantId, chat.id, version(chat.createTime), actorId, requestId])).digest("hex")}`;
  const now = FieldValue.serverTimestamp();
  const selection = { version: 1, id, mode: target ? "opportunity" : "relationship", leadId: target?.id || null,
    leadGeneration: target ? version(target.createTime) : null, contactId: contact?.id || null,
    contactGeneration: version(contact?.createTime), chatGeneration: version(chat.createTime),
    actorId, actorName, selectedAt: now };
  return { selection, eventRef: chat.ref.collection("commercial_context_events").doc(id), event: {
    tenantId, chatId: chat.id, type: "commercial_context_selected", requestHash,
    before: { leadId: beforeLeadId, selectionId: chat.get("commercialContext")?.id || null }, selection,
    actorId, actorName, createdAt: now,
  } };
}
