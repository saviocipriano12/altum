import { createHash } from "node:crypto";
import { Timestamp, type DocumentReference, type Firestore, type Transaction } from "firebase-admin/firestore";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import { commercialCrmGeneration, matchesCommercialCrmBinding, readCommercialCrmBinding } from "./crm-fields";
import { historyChatIdentity, verifiedHistoryContact } from "./history-contact-authority";

export type CaseStatusRequest = {
  tenantId: string; caseId: string; chatId: string; caseVersion: number; triggerSourceId: string;
};

export const validCaseStatusId = (value: unknown): value is string =>
  typeof value === "string" && /^[^/\s]{1,240}$/.test(value);
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Shared scope for customer questions that can reveal CRM or order details. */
export async function readScopedCaseStatusRequest(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: CaseStatusRequest) {
  const { tenantId, caseId, chatId, triggerSourceId } = input;
  if (![tenantId, caseId, chatId, triggerSourceId].every(validCaseStatusId)) return null;
  const [caseDoc, chatDoc, routeDoc, triggerDoc] = await tx.getAll(caseRef, db.collection("chats").doc(chatId),
    db.collection("commercial_conversation_routes_v1").doc(digest(tenantId, chatId)),
    caseRef.collection("events").doc(digest(triggerSourceId)));
  const state = caseDoc.data(), chat = chatDoc.data(), route = routeDoc.data(), trigger = triggerDoc.data();
  if (state?.tenantId !== tenantId || state.caseId !== caseId || state.primaryChatId !== chatId || state.routeActive !== true ||
      (state.version !== input.caseVersion && state.version !== input.caseVersion + 1) ||
      route?.tenantId !== tenantId || route.chatId !== chatId || route.activeCaseId !== caseId ||
      trigger?.tenantId !== tenantId || trigger.caseId !== caseId || trigger.kind !== "customer_message" ||
      trigger.sourceId !== triggerSourceId || trigger.requiresHumanReview || !validCaseStatusId(trigger.referenceId) ||
      !Number.isSafeInteger(trigger.version) || trigger.version > input.caseVersion ||
      trigger.version <= (state.agentReturn?.caseVersion ?? 0)) return null;
  const identity = historyChatIdentity(chat, tenantId);
  if (identity?.channel !== "whatsapp" || !/^\d{11,15}$/.test(identity.phone)) return null;
  const [question, binding, contactId] = await Promise.all([
    tx.get(db.collection("messages").doc(trigger.referenceId)),
    readCommercialCrmBinding(tx, db, tenantId, chat),
    verifiedHistoryContact(tenantId, identity, (ref) => tx.get(ref)),
  ]);
  if (question.get("tenantId") !== tenantId || question.get("chatId") !== chatId || question.get("sender") !== "client" ||
      question.get("deletedAt") || question.get("deleted") === true || question.get("isDeleted") === true ||
      question.get("contentUnavailable") === true || question.get("isInternal") === true || question.get("internal") === true ||
      !binding || !matchesCommercialCrmBinding(state.crmBinding, binding) || !contactId) return null;
  const lead = await tx.get(db.collection("leads").doc(binding.leadId));
  if (commercialCrmGeneration(lead) !== binding.generation || lead.get("archivedAt") || lead.get("deletedAt") ||
      normalizePhoneBR(String(lead.get("telefone") || "")) !== identity.phone) return null;
  const switchedAt = route.lastOpportunitySwitchAt;
  const recordedReturn = state.agentReturn;
  const agentReturn = validCaseStatusId(recordedReturn?.transferId) && Number.isSafeInteger(recordedReturn.caseVersion)
    ? { transferId: recordedReturn.transferId, caseVersion: Number(recordedReturn.caseVersion) } : null;
  return { customerText: String(question.get("text") || ""), triggerVersion: Number(trigger.version),
    switchedAt: switchedAt instanceof Timestamp ? switchedAt : null, agentReturn, binding, identity, lead, chatDoc, contactId };
}
