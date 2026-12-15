import { adminDb } from "@/app/lib/server/firebase-admin";
import { readBuyerIntent, detectBuyerIntent, qualificationDisposition, isBuyingIntent, type BuyerIntent } from "@/lib/buyer-intent";
import { getUnambiguousConversationLead } from "./conversation-commercial-context";
import { observedMessageContent } from "@/lib/server/ai/inbound-enrichment-source";
import { Timestamp } from "firebase-admin/firestore";
import type { ConversationCommercialFence } from "./conversation-commercial-context";

export const intentVersion = (value?: FirebaseFirestore.Timestamp | null) => value ? `${value.seconds}:${value.nanoseconds}` : "";
const stamp = (value: string) => { const [seconds, nanos] = value.split(":").map(Number); return new Timestamp(seconds, nanos); };
export const buyerIntentFence = (intent: BuyerIntent): ConversationCommercialFence => ({
  tenantId: intent.tenantId, leadId: intent.leadId, chatId: intent.chatId, messageId: intent.messageId,
  leadGeneration: stamp(intent.leadGeneration), chatGeneration: stamp(intent.chatGeneration), messageVersion: stamp(intent.messageVersion),
  contactId: intent.contactId, contactGeneration: intent.contactGeneration ? stamp(intent.contactGeneration) : null,
  ...(intent.selectionId ? { selectionId: intent.selectionId } : {}),
});

export function buyerIntentSourceMatches(intent: BuyerIntent, snapshot: FirebaseFirestore.DocumentSnapshot) {
  const row = snapshot.data();
  return !!row && row.tenantId === intent.tenantId && row.chatId === intent.chatId && row.sender === "client" &&
    intentVersion(snapshot.createTime) === intent.messageGeneration && intentVersion(snapshot.updateTime) === intent.messageVersion &&
    detectBuyerIntent(observedMessageContent(row, snapshot.createTime).text)?.kind === intent.kind;
}

/** A cached customer intent is not proof after its source or commercial selection changes. */
export async function leadWithCurrentBuyerIntent(tenantId: string, leadId: string, lead: Record<string, unknown>) {
  const intent = readBuyerIntent(lead);
  if (!intent) return { ...lead, aiBuyerIntent: null };
  if (intent.tenantId !== tenantId || intent.leadId !== leadId) return { ...lead, aiBuyerIntent: null };
  const [target, source] = await Promise.all([
    getUnambiguousConversationLead({ tenantId, chatId: intent.chatId }),
    adminDb.collection("messages").doc(intent.messageId).get(),
  ]);
  const valid = target.ok && target.leadId === leadId && intentVersion(target.generation) === intent.leadGeneration &&
    intentVersion(target.chatGeneration) === intent.chatGeneration && (target.selectionId || null) === intent.selectionId &&
    target.contactId === intent.contactId && (target.contactGeneration ? intentVersion(target.contactGeneration) : null) === intent.contactGeneration && buyerIntentSourceMatches(intent, source);
  return valid ? lead : { ...lead, aiBuyerIntent: null };
}

/** Refresh cached status for display without rewriting history or a manually chosen stage. */
export function withBuyerReadinessPresentation(lead: Record<string, unknown>) {
  const qualification = lead.qualification;
  if (!qualification || typeof qualification !== "object" || Array.isArray(qualification)) return lead;
  const cached = qualification as Record<string, unknown>, intent = readBuyerIntent(lead);
  const disposition = qualificationDisposition(Number(cached.score) || 0, typeof lead.aiNextAction === "string" ? lead.aiNextAction : null, intent);
  return { ...lead, qualification: { ...cached, ...disposition, buyerIntent: intent,
    ...(!isBuyingIntent(intent) ? { recommendedStage: lead.pipelineStage || lead.stage || "captado" } : {}) } };
}
