import { FieldValue } from "firebase-admin/firestore";

const whatsappJobKinds = new Set(["text", "template", "media", "ai_voice", "ai_knowledge_media"]);
const confirmedStatuses = new Set(["sent", "delivered", "read"]);

export function confirmedWhatsAppOutboundId(jobId: string, job: Record<string, unknown>, messageId: string,
  message: Record<string, unknown> | undefined) {
  if (!message || !whatsappJobKinds.has(String(job.kind)) || job.messageId !== messageId ||
    message.outboundJobId !== jobId || message.tenantId !== job.tenantId || message.chatId !== job.chatId ||
    message.sender !== "agent" || message.channel !== "whatsapp" || message.source === "commercial_os" ||
    typeof message.channelPhoneNumberId !== "string" || !message.channelPhoneNumberId.trim() ||
    !confirmedStatuses.has(String(message.deliveryStatus || message.status))) return null;

  const externalId = message.metaMessageId;
  if (typeof externalId !== "string" || !externalId.trim() || (job.externalMessageId && job.externalMessageId !== externalId)) return null;
  return externalId;
}

export function whatsappOutboundCompletion(externalMessageId: string) {
  return {
    status: "completed",
    externalMessageId,
    dueAt: null,
    error: "",
    errorCode: "",
    reconciliationReason: null,
    leaseUntil: null,
    leaseToken: null,
    completedAt: FieldValue.serverTimestamp(),
    deliveryReconciledAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}
