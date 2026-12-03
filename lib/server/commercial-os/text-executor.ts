import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelForTenant, isOfficialWhatsAppProvider,
  type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { persistChatMessageAcknowledgement } from "@/lib/server/chat-message-acknowledgement";
import { getWhatsAppMessagingProvider } from "@/lib/server/messaging/registry";
import type { MessagingResult } from "@/lib/server/messaging/types";
import { getCommercialAction, claimCommercialAction, recordCommercialActionReceipt,
  repairCommercialDeferredHandoff, verifyCommercialDispatch,
  type CommercialAction } from "./action-store";
import { getCommercialCase, recordCommercialEvent } from "./case-store";
import { reconcileCommercialWhatsAppReceipt } from "./whatsapp-receipt-reconciliation";
import { enqueueCommercialRepair, resolveCommercialRepair } from "./repair-queue";
import { fulfillmentNoticeJobId } from "./offer-fulfillment-confirmation";

export type ChannelResolver = (tenantId: string, options: { channelId: string; phoneNumberId: string | null }) =>
  Promise<WhatsAppChannelConfig | null>;
type TextSender = (channel: WhatsAppChannelConfig, input: { to: string; text: string }) => Promise<MessagingResult>;
type ExecutorDependencies = { resolveChannel?: ChannelResolver; sendText?: TextSender; nowMs?: () => number };

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function millis(value: unknown): number {
  if (value && typeof value === "object" && "toMillis" in value &&
      typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

export async function preflightCommercialWhatsAppAction(action: CommercialAction, resolveChannel: ChannelResolver, nowMs: number) {
  const currentCase = await getCommercialCase({ tenantId: action.tenantId, caseId: action.caseId });
  const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
  if (!chatId) throw new Error("case_has_no_conversation");
  const chat = (await adminDb.collection("chats").doc(chatId).get()).data();
  if (chat?.tenantId !== action.tenantId || chat.channel !== "whatsapp" ||
      String(chat.contactPhone || "").replace(/\D/g, "") !== action.targetId || !chat.channelId) {
    throw new Error("action_destination_changed");
  }
  const channelId = String(chat.channelId), phoneNumberId = String(chat.channelPhoneNumberId || "");
  const channel = await resolveChannel(action.tenantId, { channelId, phoneNumberId: phoneNumberId || null });
  if (!channel || channel.id !== channelId || channel.tenantId !== action.tenantId ||
      (phoneNumberId && channel.phoneNumberId !== phoneNumberId)) throw new Error("action_channel_changed");
  if (isOfficialWhatsAppProvider(channel.provider)) {
    const lastClientMessageAt = millis(chat.lastClientMessageAt);
    if (!Number.isFinite(lastClientMessageAt) || lastClientMessageAt > nowMs ||
        nowMs - lastClientMessageAt >= 24 * 60 * 60 * 1000) throw new Error("whatsapp_service_window_closed");
  }
  return { chatId, channel };
}

/** Repairs only the Inbox/case projection of an already accepted send; never calls the provider again. */
export async function projectAcceptedCommercialTextAction(input: { tenantId: string; caseId: string; actionId: string }) {
  const action = await getCommercialAction(input);
  if (!action || action.kind !== "send_text" || !action.text ||
      !["accepted", "delivered", "rejected"].includes(action.status) || !action.providerReference || !action.providerChannelId) {
    throw new Error("accepted_text_action_not_ready_for_projection");
  }
  const currentCase = await getCommercialCase(input);
  const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
  if (!chatId) throw new Error("case_has_no_conversation");
  const messageId = digest(action.tenantId, action.caseId, action.actionId, "outbound");
  const messageRef = adminDb.collection("messages").doc(messageId);
  const existing = await messageRef.get();
  const acceptedAt = action.updatedAt;
  if (!Number.isFinite(millis(acceptedAt))) throw new Error("accepted_text_missing_timestamp");
  const projection = await persistChatMessageAcknowledgement(messageRef, {
    tenantId: action.tenantId, chatId, text: action.text, sender: "agent",
    senderId: action.requestedBy.id, senderName: action.requestedBy.kind === "agent" ? "Altum" : action.requestedBy.id,
    ...(action.requestedBy.kind === "agent" ? { aiGenerated: true } : {}),
    type: "text", status: "sent", deliveryStatus: "sent", source: "commercial_os",
    channel: "whatsapp", channelId: action.providerChannelId,
    ...(action.providerPhoneNumberId ? { channelPhoneNumberId: action.providerPhoneNumberId } : {}),
    metaMessageId: action.providerReference, commercialActionId: action.actionId,
    commercialCaseId: action.caseId,
    ...(existing.exists ? {} : { createdAt: acceptedAt, agentAcknowledgedAt: acceptedAt }),
  }, { merge: true });
  if (projection !== "live") throw new Error("accepted_text_chat_not_live");
  const chatRef = adminDb.collection("chats").doc(chatId);
  await adminDb.runTransaction(async (tx) => {
    const chat = (await tx.get(chatRef)).data();
    if (chat?.tenantId !== action.tenantId) throw new Error("accepted_text_chat_scope_changed");
    const patch: Record<string, unknown> = {};
    if (!Number.isFinite(millis(chat.lastMessageTime)) || millis(chat.lastMessageTime) <= millis(acceptedAt)) {
      Object.assign(patch, { lastMessage: action.text, lastMessageTime: acceptedAt });
    }
    if (!Number.isFinite(millis(chat.lastAgentMessageAt)) || millis(chat.lastAgentMessageAt) <= millis(acceptedAt)) {
      Object.assign(patch, { lastAgentMessageAt: acceptedAt, lastAgentMessageId: messageId });
    }
    if (Object.keys(patch).length) tx.update(chatRef, { ...patch, updatedAt: FieldValue.serverTimestamp() });
  });
  await recordCommercialEvent({ tenantId: action.tenantId, caseId: action.caseId,
    sourceId: `message:${messageId}`, kind: action.requestedBy.kind === "agent" ? "assistant_message" : "human_message",
    referenceId: messageId });
  await reconcileCommercialWhatsAppReceipt(input);
  await finishDeferredHandoff(input);
  return { messageId, chatId };
}

async function finishDeferredHandoff(input: { tenantId: string; caseId: string; actionId: string }) {
  try {
    await repairCommercialDeferredHandoff(input);
  } catch (error) {
    await enqueueCommercialRepair({ ...input, kind: "deferred_handoff",
      reason: String(error instanceof Error ? error.message : "deferred_handoff_failed").slice(0, 160) });
  }
}

/** Safe to run after an uncertain projection: only replays database projection, never the provider send. */
export async function repairCommercialTextProjection(input: { tenantId: string; caseId: string; actionId: string }) {
  const result = await projectAcceptedCommercialTextAction(input);
  const action = await getCommercialAction(input);
  if (action?.offerFulfillmentConfirmationProof) {
    const proof = action.offerFulfillmentConfirmationProof;
    const jobId = fulfillmentNoticeJobId(input.tenantId, input.caseId, proof.taskId, proof.appointmentChange?.version);
    const jobRef = adminDb.collection("commercial_os_fulfillment_notice_jobs_v1").doc(jobId);
    await adminDb.runTransaction(async (tx) => {
      const snapshot = await tx.get(jobRef), job = snapshot.data();
      if (!job || job.tenantId !== input.tenantId || job.caseId !== input.caseId ||
          job.taskId !== action.offerFulfillmentConfirmationProof?.taskId ||
          job.actionId !== input.actionId) throw new Error("fulfillment_notice_job_projection_conflict");
      if (job.status === "completed") return;
      if (job.status !== "projection_pending") throw new Error("fulfillment_notice_job_projection_not_ready");
      tx.update(jobRef, { status: "completed", lastResult: "projection_repaired",
        completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    });
  }
  if (action?.proposalDeliveryProof) {
    const { finalizeProposalDelivery } = await import("./proposal-delivery-job");
    await finalizeProposalDelivery(input);
  }
  if (action?.proposalQuestionAnswerProof) {
    const { finalizeProposalQuestion } = await import("./proposal-question-job");
    await finalizeProposalQuestion(input);
  }
  await resolveCommercialRepair({ ...input, kind: "text_projection" });
  return result;
}

/** One provider attempt per action. Unknown outcomes stay uncertain until a trusted receipt reconciles them. */
export async function executeCommercialTextAction(input: { tenantId: string; caseId: string; actionId: string },
  dependencies: ExecutorDependencies = {}): Promise<
    | { status: "accepted"; externalMessageId: string; messageId: string }
    | { status: "projection_pending"; externalMessageId: string }
    | { status: "uncertain" | "failed_preflight" }
  > {
  const resolveChannel: ChannelResolver = dependencies.resolveChannel ??
    ((tenantId, options) => getWhatsAppChannelForTenant(tenantId, options));
  const sendText: TextSender = dependencies.sendText ??
    ((channel, message) => getWhatsAppMessagingProvider(channel).sendText(message));
  const nowMs = dependencies.nowMs?.() ?? Date.now();
  const pending = await getCommercialAction(input);
  if (!pending || pending.kind !== "send_text" || pending.status !== "proposed" || !pending.text) {
    throw new Error("text_action_not_ready");
  }
  if (!pending.genericHandoffProof) await preflightCommercialWhatsAppAction(pending, resolveChannel, nowMs);
  const claimed = await claimCommercialAction(input);
  let delivery: Awaited<ReturnType<typeof preflightCommercialWhatsAppAction>>;
  try {
    delivery = await preflightCommercialWhatsAppAction(claimed, resolveChannel, dependencies.nowMs?.() ?? Date.now());
    await verifyCommercialDispatch(claimed, delivery.chatId, dependencies.nowMs?.() ?? Date.now());
  } catch {
    await recordCommercialActionReceipt({ ...input, receiptId: "preflight-failed", status: "failed",
      provider: "commercial_os_preflight", providerReference: digest(input.tenantId, input.caseId, input.actionId) });
    if (claimed.genericHandoffProof) await finishDeferredHandoff(input);
    return { status: "failed_preflight" };
  }
  let sent: MessagingResult;
  try {
    sent = await sendText(delivery.channel, { to: claimed.targetId, text: claimed.text as string });
  } catch {
    await recordCommercialActionReceipt({ ...input, receiptId: "provider-uncertain", status: "uncertain",
      provider: delivery.channel.provider, providerReference: digest(input.tenantId, input.caseId, input.actionId),
      channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
    if (claimed.genericHandoffProof) await finishDeferredHandoff(input);
    return { status: "uncertain" };
  }
  if (!sent.externalMessageId) {
    await recordCommercialActionReceipt({ ...input, receiptId: "provider-uncertain", status: "uncertain",
      provider: sent.provider, providerReference: digest(input.tenantId, input.caseId, input.actionId),
      channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
    if (claimed.genericHandoffProof) await finishDeferredHandoff(input);
    return { status: "uncertain" };
  }
  await recordCommercialActionReceipt({ ...input, receiptId: "provider-accepted", status: "accepted",
    provider: sent.provider, providerReference: sent.externalMessageId,
    channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
  try {
    const projection = await projectAcceptedCommercialTextAction(input);
    if (claimed.genericHandoffProof) await resolveCommercialRepair({ ...input, kind: "text_projection" });
    return { status: "accepted", externalMessageId: sent.externalMessageId, messageId: projection.messageId };
  } catch (error) {
    console.error("[commercial-os] accepted text needs projection repair", { ...input, error });
    await enqueueCommercialRepair({ ...input, kind: "text_projection", reason: "accepted_send_projection_failed" });
    return { status: "projection_pending", externalMessageId: sent.externalMessageId };
  }
}
