import { deliverAiConversationText } from "./text-delivery";
import { voiceReplyWrittenCompanion } from "./voice";
import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { AiVoicePreparationError, AiVoiceDeliveryPendingError } from "./voice-delivery-errors";
import type { ConversationCommercialFence } from "@/lib/server/crm/conversation-commercial-context";
import type { ConversationRelationshipFence } from "@/lib/server/crm/conversation-relationship-context";

export async function deliverAiConversationVoice(input: {
  conversationFence?: ConversationCommercialFence;
  relationshipFence?: ConversationRelationshipFence;
  tenantId: string; chatId: string; sourceMessageId: string; text: string; agentName: string;
  voice?: string; maxChars?: number; freshUntil?: Date;
}) {
  if (!input.sourceMessageId.trim()) throw new Error("Resposta em voz sem mensagem de origem.");
  const key = createHash("sha256").update(JSON.stringify(["ai-voice-v1", input.sourceMessageId, "primary"])).digest("hex");
  const outbound = await import("@/lib/server/chat-outbound");
  const accepted = await outbound.queueTenantChatVoice({ ...input, aiSourceMessageId: input.sourceMessageId,
    aiDeliveryExpiresAt: input.freshUntil, actor: { id: "altum_ai", name: input.agentName }, clientRequestId: `ai-voice-${key}` });
  await outbound.processChatOutboundJobs({ jobId: accepted.jobId, limit: 1 });
  const job = (await adminDb.collection("chat_outbound_jobs").doc(accepted.jobId).get()).data();
  if (job?.status !== "completed") {
    if (job?.status === "dead_letter" && job.voicePreparationFailed === true && !job.providerAttemptStartedAt) {
      throw new AiVoicePreparationError(String(job.error || "Falha na preparacao da voz."));
    }
    // Uncertain outcome, blocked predecessor, pause and integrity failures must
    // never produce a second delivery through the old text fallback.
    throw new AiVoiceDeliveryPendingError();
  }
  const message = (await adminDb.collection("messages").doc(accepted.messageId).get()).data();
  if (!message || message.tenantId !== input.tenantId || message.chatId !== input.chatId || message.type !== "audio" ||
    !message.metaMessageId || !message.mediaUrl) throw new AiVoiceDeliveryPendingError();
  return { messageId: accepted.messageId, jobId: accepted.jobId, externalMessageId: String(message?.metaMessageId || "") || null,
    durationMs: Number(message?.voiceReplyDurationMs || 0), durationSource: message?.voiceReplyDurationSource as "measured_wav" | "estimated_text" };
}

/** A confirmed companion already contains the full answer. Only a proven
 * pre-dispatch failure permits a new text, and only when none was sent. */
export async function deliverAiVoiceTurn(input: Parameters<typeof deliverAiConversationVoice>[0]) {
  const details = voiceReplyWrittenCompanion(input.text, input.maxChars);
  const written = details
    ? await deliverAiConversationText({ ...input, slot: "voice_details", text: details })
    : null;
  try {
    const receipt = await deliverAiConversationVoice(input);
    return { kind: "voice", receipt } as const;
  } catch (error) {
    if (!(error instanceof AiVoicePreparationError)) throw error;
    const text = details || `Não consegui enviar o áudio agora. Segue por escrito:\n\n${input.text}`;
    const receipt = written ?? await deliverAiConversationText({ ...input, slot: "primary", text });
    return { kind: "text", receipt, text, error } as const;
  }
}
