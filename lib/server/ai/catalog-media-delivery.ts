import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import type { CatalogMediaRequest } from "./catalog-media-outbox";
import { AiKnowledgeMediaPreparationError, AiKnowledgeMediaPendingError } from "./knowledge-media-outbox";

export async function deliverAiCatalogMedia(input: CatalogMediaRequest & { tenantId: string; chatId: string;
  sourceMessageId: string; agentName: string; conversationFence: ConversationCommercialFence }) {
  const outbound = await import("@/lib/server/chat-outbound");
  const key = createHash("sha256").update(JSON.stringify(["catalog-photo-v1", input.sourceMessageId, input.mediaId])).digest("hex");
  const accepted = await outbound.queueTenantChatCatalogMedia({ ...input, aiSourceMessageId: input.sourceMessageId,
    actor: { id: "altum_ai", name: input.agentName }, clientRequestId: `ai-catalog-photo-${key}` });
  await outbound.processChatOutboundJobs({ jobId: accepted.jobId, limit: 1 });
  const job = (await adminDb.collection("chat_outbound_jobs").doc(accepted.jobId).get()).data();
  if (job?.status !== "completed") {
    if (job?.status === "dead_letter" && job.mediaPreparationFailed === true && !job.providerAttemptStartedAt) throw new AiKnowledgeMediaPreparationError(String(job.error));
    throw new AiKnowledgeMediaPendingError();
  }
  const message = (await adminDb.collection("messages").doc(accepted.messageId).get()).data();
  if (!message || message.tenantId !== input.tenantId || message.chatId !== input.chatId || !message.mediaUrl) throw new AiKnowledgeMediaPendingError();
  return { messageId: accepted.messageId, externalMessageId: String(message.metaMessageId || "") || null };
}
