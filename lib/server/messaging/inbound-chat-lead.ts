import { adminDb } from "@/app/lib/server/firebase-admin";
import { shouldAdvanceConversationCursor } from "./inbound-event";

export type InboundOpportunityScope = {
  tenantId: string;
  channelId: string;
  channel: "whatsapp" | "instagram" | "messenger";
  identityId: string;
  contact: string;
};

export class InboundOpportunityUnlinked extends Error {}

export function requireInboundOpportunityIntake(input: InboundOpportunityScope) {
  return async (tx: FirebaseFirestore.Transaction) => {
    if (await isInboundOpportunityUnlinked(input, tx)) throw new InboundOpportunityUnlinked();
  };
}

export function skipUnlinkedOpportunityIntake(error: unknown): null {
  if (error instanceof InboundOpportunityUnlinked) return null;
  throw error;
}

/** Read the exact channel conversation. A detached chat still receives messages but skips CRM intake. */
export async function isInboundOpportunityUnlinked(input: InboundOpportunityScope, tx?: FirebaseFirestore.Transaction) {
  const field = input.channel === "whatsapp" ? "contactPhone" : "contactExternalId";
  const identityRef = adminDb.collection("chat_identities").doc(input.identityId);
  const identity = tx ? await tx.get(identityRef) : await identityRef.get();
  if (identity.exists && identity.get("tenantId") === input.tenantId && identity.get("channelId") === input.channelId &&
      identity.get("channel") === input.channel && identity.get(field) === input.contact) {
    const chatId = identity.get("chatId");
    if (typeof chatId === "string" && chatId && !chatId.includes("/")) {
      const chatRef = adminDb.collection("chats").doc(chatId);
      const chat = tx ? await tx.get(chatRef) : await chatRef.get();
      if (chat.get("tenantId") === input.tenantId && chat.get("channelId") === input.channelId &&
          chat.get("channel") === input.channel && chat.get(field) === input.contact) return chat.get("opportunityUnlinked") === true;
    }
  }
  const candidates = adminDb.collection("chats").where("tenantId", "==", input.tenantId)
    .where("channel", "==", input.channel).where("channelId", "==", input.channelId)
    .where(field, "==", input.contact).where("opportunityUnlinked", "==", true).limit(1);
  const rows = tx ? await tx.get(candidates) : await candidates.get();
  return !rows.empty;
}

/** A message already in flight may retain an old lead ID after the operator detaches it. */
export async function updateExistingInboundOpportunity(scope: InboundOpportunityScope, leadId: string,
  patch: FirebaseFirestore.DocumentData) {
  const ref = adminDb.collection("leads").doc(leadId);
  return adminDb.runTransaction(async tx => {
    const [lead, unlinked] = await Promise.all([tx.get(ref), isInboundOpportunityUnlinked(scope, tx)]);
    if (lead.get("tenantId") !== scope.tenantId || unlinked) return false;
    tx.update(ref, patch);
    return true;
  });
}

/** Inbound metadata may initialize a lead link. Only the operator can replace a populated link. */
export async function mergeInboundChatPreservingLead(input: {
  chatRef: FirebaseFirestore.DocumentReference;
  tenantId: string;
  patch: FirebaseFirestore.DocumentData;
  observedLeadId: unknown;
  discoveredLeadId: string | null;
  orderedUpdate?: { occurredAtMs: number; patch: FirebaseFirestore.DocumentData };
}) {
  const { chatRef, tenantId, patch, observedLeadId, discoveredLeadId, orderedUpdate } = input;
  const initializeLead = discoveredLeadId && !(typeof observedLeadId === "string" && observedLeadId.trim());
  if (!orderedUpdate && !initializeLead) {
    await chatRef.set(patch, { merge: true });
    return true;
  }
  return adminDb.runTransaction(async (tx) => {
    const fresh = await tx.get(chatRef);
    if (fresh.get("tenantId") !== tenantId) throw new Error("inbound_chat_scope_changed");
    const linked = fresh.get("leadId");
    const locked = fresh.get("opportunityUnlinked") === true || typeof linked === "string" && linked.trim();
    const advances = !orderedUpdate || shouldAdvanceConversationCursor({
      previousOccurredAtMs: fresh.get("lastInboundOccurredAtMs"), incomingOccurredAtMs: orderedUpdate.occurredAtMs,
    });
    tx.set(chatRef, { ...patch, ...(initializeLead && !locked ? { leadId: discoveredLeadId } : {}),
      ...(orderedUpdate && advances ? { ...orderedUpdate.patch, lastInboundOccurredAtMs: orderedUpdate.occurredAtMs } : {}),
    }, { merge: true });
    return advances;
  });
}
