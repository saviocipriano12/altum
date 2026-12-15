import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { isExactCrmRecordId as valid } from "@/lib/crm-observation-identity";
import { observationSnapshotVersion as version } from "./observation-receipt-identity";
import { contactLinkReader, contactLinkedLeadIds, ContactLinkError } from "./contact-links";
import { prepareAiExecutionAuthority } from "@/lib/server/ai/execution-authority";

export type ConversationRelationshipFence = {
  tenantId: string; chatId: string; selectionId: string; chatGeneration: Timestamp;
  referenceLeadId: string | null; referenceLeadGeneration: Timestamp | null;
  contactId: string | null; contactGeneration: Timestamp | null;
  messageId: string; messageVersion: Timestamp;
};
export type RelationshipConversationTarget = Omit<ConversationRelationshipFence, "messageId" | "messageVersion"> & { selectedAfter: Timestamp };
const later = (left: Timestamp, right: Timestamp) => left.seconds > right.seconds || left.seconds === right.seconds && left.nanoseconds > right.nanoseconds;
const same = (left: Timestamp | null, right: Timestamp | null) => left === null ? right === null : right instanceof Timestamp && left.isEqual(right);

/** A human-selected support context is not a commercial target. Its reference
 * record proves identity only; it never authorizes updating that purchase. */
export async function readRelationshipConversationTarget(tx: FirebaseFirestore.Transaction, input: { tenantId: string; chatId: string }): Promise<RelationshipConversationTarget | null> {
  if (![input.tenantId, input.chatId].every(id => valid(id))) return null;
  const chat = await tx.get(adminDb.collection("chats").doc(input.chatId)), row = chat.data(), selection = row?.commercialContext;
  if (!row || row.tenantId !== input.tenantId || row.deletedAt || row.isGroup === true || row.conversationType === "group" || /@g\.us$/i.test(String(row.groupJid || row.contactPhone || "")) ||
      !selection || selection.version !== 1 || selection.mode !== "relationship" || !valid(selection.id) || !valid(selection.actorId) ||
      selection.leadId !== null || selection.leadGeneration !== null || !(selection.selectedAt instanceof Timestamp) ||
      later(chat.createTime!, selection.selectedAt) || selection.chatGeneration !== version(chat.createTime)) return null;
  const event = await tx.get(chat.ref.collection("commercial_context_events").doc(selection.id)), proof = event.data();
  if (!proof || proof.tenantId !== input.tenantId || proof.chatId !== input.chatId || proof.type !== "commercial_context_selected") return null;
  for (const key of ["version", "id", "mode", "leadId", "leadGeneration", "contactId", "contactGeneration", "chatGeneration", "actorId", "actorName"]) {
    if (proof.selection?.[key] !== selection[key]) return null;
  }
  if (!(proof.selection?.selectedAt instanceof Timestamp) || !proof.selection.selectedAt.isEqual(selection.selectedAt)) return null;
  const referenceLeadId = row.leadId || null;
  let referenceLeadGeneration: Timestamp | null = null, contactGeneration: Timestamp | null = null;
  if (referenceLeadId !== null) {
    if (!valid(referenceLeadId) || proof.before?.leadId !== referenceLeadId) return null;
    const lead = await tx.get(adminDb.collection("leads").doc(referenceLeadId));
    if (lead.get("tenantId") !== input.tenantId || lead.get("deletedAt") || later(lead.createTime!, selection.selectedAt) || (lead.get("contactId") || null) !== selection.contactId) return null;
    referenceLeadGeneration = lead.createTime!;
  }
  if (selection.contactId !== null) {
    if (!valid(selection.contactId) || row.contactId && row.contactId !== selection.contactId) return null;
    try {
      const contact = await contactLinkReader(input.tenantId, tx)(selection.contactId);
      if (contact.id !== selection.contactId || contact.get("deletedAt") || version(contact.createTime) !== selection.contactGeneration || referenceLeadId && !contactLinkedLeadIds(contact.data()!).includes(referenceLeadId)) return null;
      contactGeneration = contact.createTime!;
    } catch (error) { if (error instanceof ContactLinkError) return null; throw error; }
  } else if (selection.contactGeneration || row.contactId) return null;
  return { ...input, selectionId: selection.id, chatGeneration: chat.createTime!, referenceLeadId, referenceLeadGeneration,
    contactId: selection.contactId, contactGeneration, selectedAfter: selection.selectedAt };
}

export function messageInRelationshipTarget(message: FirebaseFirestore.DocumentSnapshot, target: RelationshipConversationTarget) {
  const row = message.data();
  if (!row || row.tenantId !== target.tenantId || row.chatId !== target.chatId || row.deletedAt || row.deleted === true || row.isDeleted === true || row.leadId && row.leadId !== target.referenceLeadId) return false;
  const raw = row.createdAt ?? row.receivedAt;
  let occurred: Timestamp | null = null;
  try { occurred = raw instanceof Timestamp ? raw : raw instanceof Date && Number.isFinite(raw.getTime()) ? Timestamp.fromDate(raw) : typeof raw === "number" && Number.isFinite(raw) ? Timestamp.fromMillis(raw) : null; } catch { /* Imported invalid dates cannot authorize a new support turn. */ }
  // Emulator/imported server dates may be rounded to milliseconds while the
  // committed record boundary has microseconds. Storage must be strictly newer;
  // the event time may tie that same millisecond, but may never be earlier.
  return !!occurred && later(message.createTime!, target.selectedAfter) && (later(occurred, target.selectedAfter) || occurred.isEqual(target.selectedAfter));
}

export async function readMatchingRelationshipFenceTarget(tx: FirebaseFirestore.Transaction, fence: ConversationRelationshipFence) {
  await prepareAiExecutionAuthority(fence.tenantId, fence.chatId, tx);
  const target = await readRelationshipConversationTarget(tx, fence);
  if (!target || target.selectionId !== fence.selectionId || !target.chatGeneration.isEqual(fence.chatGeneration) || target.referenceLeadId !== fence.referenceLeadId ||
      !same(target.referenceLeadGeneration, fence.referenceLeadGeneration) || target.contactId !== fence.contactId || !same(target.contactGeneration, fence.contactGeneration)) return null;
  const source = await tx.get(adminDb.collection("messages").doc(fence.messageId));
  return source.get("sender") === "client" && source.updateTime?.isEqual(fence.messageVersion) && messageInRelationshipTarget(source, target) ? target : null;
}
export async function getRelationshipConversationFence(input: { tenantId: string; chatId: string; messageId: string }) {
  if (!valid(input.messageId, 300)) return null;
  return adminDb.runTransaction(async tx => {
    const target = await readRelationshipConversationTarget(tx, input);
    if (!target) return null;
    const source = await tx.get(adminDb.collection("messages").doc(input.messageId));
    if (source.get("sender") !== "client" || !messageInRelationshipTarget(source, target)) return null;
    return { tenantId: target.tenantId, chatId: target.chatId, selectionId: target.selectionId, chatGeneration: target.chatGeneration,
      referenceLeadId: target.referenceLeadId, referenceLeadGeneration: target.referenceLeadGeneration, contactId: target.contactId, contactGeneration: target.contactGeneration,
      messageId: input.messageId, messageVersion: source.updateTime! } satisfies ConversationRelationshipFence;
  }, { readOnly: true });
}
