import { Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { aiCommercialSelectionId } from "@/lib/ai-commercial-selection";
import { isExactCrmRecordId } from "@/lib/crm-observation-identity";
import { matchesConversationCommercialFence, type ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import { readMatchingRelationshipFenceTarget, type ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";

export class AiOutboundContextChanged extends Error {
  readonly code = "AI_OUTBOUND_CONTEXT_CHANGED";
  constructor() { super("Resposta automatica desatualizada: a negociacao ou a mensagem de origem mudou."); }
}

export function checkedCommercialFence(value: unknown): ConversationCommercialFence {
  const row = value as ConversationCommercialFence;
  if (!row || ![row.tenantId, row.chatId, row.leadId].every(item => isExactCrmRecordId(item)) || !isExactCrmRecordId(row.messageId, 300) ||
      ![row.leadGeneration, row.chatGeneration, row.messageVersion].every(item => item instanceof Timestamp) ||
      (row.contactId === null ? row.contactGeneration !== null : !isExactCrmRecordId(row.contactId) || !(row.contactGeneration instanceof Timestamp)) ||
      row.selectionId !== undefined && !isExactCrmRecordId(row.selectionId) ||
      row.historicalSources !== undefined && (!Array.isArray(row.historicalSources) || row.historicalSources.length > 12 ||
        row.historicalSources.some(proof => !proof || !isExactCrmRecordId(proof.messageId, 300) || !(proof.generation instanceof Timestamp) || !(proof.version instanceof Timestamp)))) throw new AiOutboundContextChanged();
  return { tenantId: row.tenantId, chatId: row.chatId, leadId: row.leadId, leadGeneration: row.leadGeneration,
    chatGeneration: row.chatGeneration, contactId: row.contactId, contactGeneration: row.contactGeneration,
    messageId: row.messageId, messageVersion: row.messageVersion, ...(row.selectionId ? { selectionId: row.selectionId } : {}),
    ...(row.historicalSources ? { historicalSources: row.historicalSources.map(proof => ({ ...proof })) } : {}) };
}

export function checkedRelationshipFence(value: unknown): ConversationRelationshipFence {
  const row = value as ConversationRelationshipFence;
  if (!row || ![row.tenantId, row.chatId, row.selectionId].every(item => isExactCrmRecordId(item)) || !isExactCrmRecordId(row.messageId, 300) ||
      ![row.chatGeneration, row.messageVersion].every(item => item instanceof Timestamp) ||
      (row.referenceLeadId === null ? row.referenceLeadGeneration !== null : !isExactCrmRecordId(row.referenceLeadId) || !(row.referenceLeadGeneration instanceof Timestamp)) ||
      (row.contactId === null ? row.contactGeneration !== null : !isExactCrmRecordId(row.contactId) || !(row.contactGeneration instanceof Timestamp))) throw new AiOutboundContextChanged();
  return { tenantId: row.tenantId, chatId: row.chatId, selectionId: row.selectionId, chatGeneration: row.chatGeneration,
    referenceLeadId: row.referenceLeadId, referenceLeadGeneration: row.referenceLeadGeneration, contactId: row.contactId, contactGeneration: row.contactGeneration,
    messageId: row.messageId, messageVersion: row.messageVersion };
}

type OutboundContext = { version: 1; chatGeneration: Timestamp; leadId: string | null; selectionId: string | null; relationshipFence?: ConversationRelationshipFence;
  sourceMessageId: string; sourceVersion: Timestamp | null; commercialFence: ConversationCommercialFence | null };

export function aiOutboundContextDigest(value: unknown): string {
  const canonical = (item: unknown): unknown => item instanceof Timestamp ? ["timestamp", item.seconds, item.nanoseconds]
    : Array.isArray(item) ? item.map(canonical)
    : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]))
    : item;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function sourceAllowed(source: DocumentSnapshot, tenantId: string, chatId: string) {
  const data = source.data();
  return !source.exists || data?.tenantId === tenantId && data.chatId === chatId && data.sender === "client" &&
    !data.deletedAt && data.deleted !== true && data.isDeleted !== true;
}

/** Freeze the original answering authority. An outbox worker must never bind an
 * old answer to whichever purchase happens to be selected when it wakes up. */
export async function prepareAiOutboundContext(job: Record<string, unknown>, chat: DocumentSnapshot, fence?: ConversationCommercialFence, support?: ConversationRelationshipFence) {
  if (job.origin !== "ai") {
    if (fence || support) throw new AiOutboundContextChanged();
    return null;
  }
  const tenantId = String(job.tenantId), chatId = String(job.chatId), sourceMessageId = String(job.aiSourceMessageId || "");
  if (sourceMessageId && !isExactCrmRecordId(sourceMessageId, 300)) throw new AiOutboundContextChanged();
  const selectionId = aiCommercialSelectionId(chat.data());
  const commercialFence = fence ? checkedCommercialFence(fence) : null;
  const relationshipFence = support ? checkedRelationshipFence(support) : undefined;
  if (commercialFence && relationshipFence || selectionId && !commercialFence && !relationshipFence ||
      relationshipFence && (relationshipFence.tenantId !== tenantId || relationshipFence.chatId !== chatId || relationshipFence.messageId !== sourceMessageId || relationshipFence.selectionId !== selectionId) ||
      commercialFence && (commercialFence.tenantId !== tenantId || commercialFence.chatId !== chatId ||
      commercialFence.messageId !== sourceMessageId || (commercialFence.selectionId || null) !== selectionId)) throw new AiOutboundContextChanged();
  return adminDb.runTransaction(async tx => {
    const current = await tx.get(chat.ref);
    if (!current.exists || current.get("tenantId") !== tenantId || !current.createTime?.isEqual(chat.createTime!) ||
        aiCommercialSelectionId(current.data()) !== selectionId) throw new AiOutboundContextChanged();
    if (commercialFence && !await matchesConversationCommercialFence(tx, commercialFence)) throw new AiOutboundContextChanged();
    if (relationshipFence && !await readMatchingRelationshipFenceTarget(tx, relationshipFence)) throw new AiOutboundContextChanged();
    const source = sourceMessageId ? await tx.get(adminDb.collection("messages").doc(sourceMessageId)) : null;
    if (source && !sourceAllowed(source, tenantId, chatId)) throw new AiOutboundContextChanged();
    return { version: 1, chatGeneration: current.createTime!, leadId: current.get("leadId") || null, selectionId, sourceMessageId,
      sourceVersion: source?.exists ? source.updateTime! : null, commercialFence, ...(relationshipFence ? { relationshipFence } : {}) } satisfies OutboundContext;
  }, { readOnly: true });
}

export async function assertAiOutboundConversationContext(job: Record<string, unknown>, transaction?: Transaction) {
  if (job.origin !== "ai") return;
  const check = async (tx: Transaction) => {
    const tenantId = String(job.tenantId), chatId = String(job.chatId);
    const chat = await tx.get(adminDb.collection("chats").doc(chatId));
    if (!chat.exists || chat.get("tenantId") !== tenantId) throw new AiOutboundContextChanged();
    const context = job.aiConversationContext as OutboundContext | undefined;
    // Pre-upgrade jobs have no frozen selection. They can never authorize a
    // delivery in an explicitly selected purchase (including relationship mode).
    if (context === undefined) {
      if (job.aiConversationContextDigest !== undefined || chat.get("commercialContext") !== undefined) throw new AiOutboundContextChanged();
      return;
    }
    if (!context || job.aiConversationContextDigest !== aiOutboundContextDigest(context) || context.version !== 1 || !(context.chatGeneration instanceof Timestamp) ||
        !chat.createTime?.isEqual(context.chatGeneration) || context.selectionId !== aiCommercialSelectionId(chat.data()) ||
        context.leadId !== (chat.get("leadId") || null) ||
        context.sourceMessageId !== String(job.aiSourceMessageId || "") ||
        context.sourceMessageId && !isExactCrmRecordId(context.sourceMessageId, 300) ||
        context.sourceVersion !== null && !(context.sourceVersion instanceof Timestamp)) throw new AiOutboundContextChanged();
    if (context.relationshipFence) {
      const fence = checkedRelationshipFence(context.relationshipFence);
      if (context.commercialFence || fence.tenantId !== tenantId || fence.chatId !== chatId || fence.messageId !== context.sourceMessageId || fence.selectionId !== context.selectionId ||
          !context.sourceVersion?.isEqual(fence.messageVersion) || !await readMatchingRelationshipFenceTarget(tx, fence)) throw new AiOutboundContextChanged();
    } else if (context.commercialFence) {
      const fence = checkedCommercialFence(context.commercialFence);
      if (fence.tenantId !== tenantId || fence.chatId !== chatId || fence.messageId !== context.sourceMessageId ||
          (fence.selectionId || null) !== context.selectionId || !context.sourceVersion?.isEqual(fence.messageVersion) ||
          !await matchesConversationCommercialFence(tx, fence)) throw new AiOutboundContextChanged();
    } else if (context.selectionId) throw new AiOutboundContextChanged();
    if (context.sourceMessageId) {
      const source = await tx.get(adminDb.collection("messages").doc(context.sourceMessageId));
      if (!sourceAllowed(source, tenantId, chatId) || (context.sourceVersion === null ? source.exists : !source.updateTime?.isEqual(context.sourceVersion))) throw new AiOutboundContextChanged();
    }
  };
  return transaction ? check(transaction) : adminDb.runTransaction(check, { readOnly: true });
}
