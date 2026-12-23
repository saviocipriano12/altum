import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { AppointmentNoticeProof } from "@/lib/appointment-notice-proof";
import type { HandoffAckAuthorization } from "./handoff-delivery";
import { createChatOutboundIdentity } from "@/lib/server/chat-outbound-idempotency";
import type { ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import type { ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";

/** A source turn and message slot refer to one durable delivery, not one LLM attempt. */
export type AiConversationTextInput = {
  conversationFence?: ConversationCommercialFence;
  relationshipFence?: ConversationRelationshipFence;
  tenantId: string; chatId: string; sourceMessageId: string; slot: "primary" | "secondary" | "checkout" | "asset_caption" | "asset_failure" | "handoff_ack" | "voice_details";
  text: string; agentName: string; freshUntil?: Date;
  handoffAckAuthorization?: HandoffAckAuthorization;
  appointmentNoticeProof?: AppointmentNoticeProof;
};
export function aiConversationTextIdentity(input: Pick<AiConversationTextInput, "tenantId" | "chatId" | "sourceMessageId" | "slot">) {
  const key = createHash("sha256").update(JSON.stringify(["ai-text-v1", input.sourceMessageId, input.slot])).digest("hex");
  return createChatOutboundIdentity({tenantId: input.tenantId, chatId: input.chatId, clientRequestId: `ai-text-${key}`});
}

export async function queueAiConversationText(input: AiConversationTextInput) {
  if (input.handoffAckAuthorization && input.slot !== "handoff_ack") throw new Error("Autorizacao restrita a confirmacao do encaminhamento.");
  if (input.appointmentNoticeProof && input.slot !== "primary") throw new Error("Confirmação restrita à resposta principal.");
  if (!input.sourceMessageId.trim()) throw new Error("Resposta da IA sem mensagem de origem.");
  const {clientRequestId} = aiConversationTextIdentity(input);
  // Dynamic import avoids a static agent -> outbox -> agent initialization cycle.
  const outbound = await import("@/lib/server/chat-outbound");
  return outbound.queueTenantChatText({ tenantId: input.tenantId, chatId: input.chatId,
    text: input.text, origin: "ai", aiSourceMessageId: input.sourceMessageId,
    conversationFence: input.conversationFence,
    relationshipFence: input.relationshipFence,
    aiDeliveryExpiresAt: input.freshUntil, handoffAckAuthorization: input.handoffAckAuthorization, appointmentNoticeProof: input.appointmentNoticeProof,
    actor: { id: "altum_ai", name: input.agentName }, clientRequestId });
}
export async function deliverAiConversationText(input: AiConversationTextInput) {
  const accepted = await queueAiConversationText(input);
  const outbound = await import("@/lib/server/chat-outbound");
  await outbound.processChatOutboundJobs({ jobId: accepted.jobId, limit: 1 });
  const [job, message] = await adminDb.getAll(
    adminDb.collection("chat_outbound_jobs").doc(accepted.jobId),
    adminDb.collection("messages").doc(accepted.messageId),
  );
  if (job.data()?.status !== "completed") {
    // The durable outbox owns retry/reconciliation. Never fall back to direct send.
    throw new Error("Resposta da IA registrada na fila, mas a entrega ainda nao foi confirmada.");
  }
  return { messageId: accepted.messageId, jobId: accepted.jobId,
    externalMessageId: typeof message.data()?.metaMessageId === "string" ? message.data()!.metaMessageId as string : null };
}
