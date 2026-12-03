import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelForTenant, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { persistChatMessageAcknowledgement } from "@/lib/server/chat-message-acknowledgement";
import { getWhatsAppMessagingProvider } from "@/lib/server/messaging/registry";
import type { MessagingProvider, MessagingResult } from "@/lib/server/messaging/types";
import { getCommercialAction, claimCommercialAction, recordCommercialActionReceipt, verifyCommercialDispatch } from "./action-store";
import { getCommercialCase, recordCommercialEvent } from "./case-store";
import { enqueueCommercialRepair, resolveCommercialRepair } from "./repair-queue";
import { preflightCommercialWhatsAppAction, type ChannelResolver } from "./text-executor";
import { reconcileCommercialWhatsAppReceipt } from "./whatsapp-receipt-reconciliation";
import { loadOfferMedia } from "./offer-media-proof";

type MediaInput = Parameters<MessagingProvider["sendMedia"]>[0];
type MediaSender = (channel: WhatsAppChannelConfig, input: MediaInput) =>
  Promise<MessagingResult>;
type Dependencies = { resolveChannel?: ChannelResolver; sendMedia?: MediaSender; nowMs?: () => number };
type Target = { tenantId: string; caseId: string; actionId: string };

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

/** Projects a provider-accepted image once. Projection repair never contacts WhatsApp. */
export async function projectAcceptedCommercialMediaAction(input: Target) {
  const action = await getCommercialAction(input);
  if (!action || action.kind !== "send_media" || !action.catalogMediaProof ||
      !["accepted", "delivered", "rejected"].includes(action.status) ||
      !action.providerReference || !action.providerChannelId) {
    throw new Error("accepted_media_action_not_ready_for_projection");
  }
  const asset = action.catalogMediaProof;
  const currentCase = await getCommercialCase(input);
  const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
  if (!chatId) throw new Error("case_has_no_conversation");
  const messageId = digest(action.tenantId, action.caseId, action.actionId, "outbound");
  const messageRef = adminDb.collection("messages").doc(messageId);
  const existing = await messageRef.get();
  const acceptedAt = action.updatedAt;
  if (!Number.isFinite(millis(acceptedAt))) throw new Error("accepted_media_missing_timestamp");
  const text = "[Imagem do produto]";
  const projection = await persistChatMessageAcknowledgement(messageRef, {
    tenantId: action.tenantId, chatId, text, sender: "agent", senderId: action.requestedBy.id,
    senderName: action.requestedBy.kind === "agent" ? "Altum" : action.requestedBy.id,
    ...(action.requestedBy.kind === "agent" ? { aiGenerated: true } : {}),
    type: "image", mediaUrl: asset.mediaUrl,
    sourceMediaUrl: asset.mediaUrl,
    mediaName: "Imagem do produto", status: "sent", deliveryStatus: "sent",
    source: "commercial_os", channel: "whatsapp", channelId: action.providerChannelId,
    ...(action.providerPhoneNumberId ? { channelPhoneNumberId: action.providerPhoneNumberId } : {}),
    metaMessageId: action.providerReference, commercialActionId: action.actionId,
    commercialCaseId: action.caseId, catalogMediaId: asset.mediaId,
    ...(asset.source === "shopify_variant_media" ? { catalogProductId: asset.productId, catalogVariantId: asset.variantId }
      : { commercialOfferId: asset.offerId }),
    ...(existing.exists ? {} : { createdAt: acceptedAt, agentAcknowledgedAt: acceptedAt }),
  }, { merge: true });
  if (projection !== "live") throw new Error("accepted_media_chat_not_live");
  const chatRef = adminDb.collection("chats").doc(chatId);
  await adminDb.runTransaction(async (tx) => {
    const chat = (await tx.get(chatRef)).data();
    if (chat?.tenantId !== action.tenantId) throw new Error("accepted_media_chat_scope_changed");
    const patch: Record<string, unknown> = {};
    if (!Number.isFinite(millis(chat.lastMessageTime)) || millis(chat.lastMessageTime) <= millis(acceptedAt)) {
      Object.assign(patch, { lastMessage: text, lastMessageTime: acceptedAt });
    }
    if (!Number.isFinite(millis(chat.lastAgentMessageAt)) || millis(chat.lastAgentMessageAt) <= millis(acceptedAt)) {
      Object.assign(patch, { lastAgentMessageAt: acceptedAt, lastAgentMessageId: messageId });
    }
    if (Object.keys(patch).length) tx.update(chatRef, { ...patch, updatedAt: FieldValue.serverTimestamp() });
  });
  await recordCommercialEvent({ tenantId: action.tenantId, caseId: action.caseId,
    sourceId: `message:${messageId}`, kind: action.requestedBy.kind === "agent" ? "assistant_message" : "human_message",
    referenceId: messageId,
    ...(asset.source === "shopify_variant_media" && asset.series ? { acceptedAtCaseVersion: action.caseVersion } : {}) });
  await reconcileCommercialWhatsAppReceipt(input);
  return { messageId, chatId };
}

export async function repairCommercialMediaProjection(input: Target) {
  const result = await projectAcceptedCommercialMediaAction(input);
  await resolveCommercialRepair({ ...input, kind: "media_projection" });
  return result;
}

/** Makes one provider attempt. An unknown result is never retried automatically. */
export async function executeCommercialMediaAction(input: Target, dependencies: Dependencies = {}): Promise<
  | { status: "accepted"; externalMessageId: string; messageId: string }
  | { status: "projection_pending"; externalMessageId: string }
  | { status: "uncertain" | "failed_preflight" }
> {
  const resolveChannel: ChannelResolver = dependencies.resolveChannel ??
    ((tenantId, options) => getWhatsAppChannelForTenant(tenantId, options));
  const sendMedia: MediaSender = dependencies.sendMedia ??
    ((channel, message) => getWhatsAppMessagingProvider(channel).sendMedia(message));
  const pending = await getCommercialAction(input);
  if (!pending || pending.kind !== "send_media" || pending.status !== "proposed" ||
      !pending.catalogMediaProof) throw new Error("media_action_not_ready");
  await preflightCommercialWhatsAppAction(pending, resolveChannel, dependencies.nowMs?.() ?? Date.now());
  const claimed = await claimCommercialAction(input);
  let delivery: Awaited<ReturnType<typeof preflightCommercialWhatsAppAction>>;
  let message: MediaInput;
  try {
    delivery = await preflightCommercialWhatsAppAction(claimed, resolveChannel, dependencies.nowMs?.() ?? Date.now());
    const asset = claimed.catalogMediaProof;
    if (!asset) throw new Error("media_action_requires_verified_asset");
    message = { to: claimed.targetId, mediaType: "image", ...(asset.source === "tenant_offer_media"
      ? await loadOfferMedia(claimed.tenantId, asset) : { mediaUrl: asset.mediaUrl }) };
    await verifyCommercialDispatch(claimed, delivery.chatId, dependencies.nowMs?.() ?? Date.now());
  } catch {
    await recordCommercialActionReceipt({ ...input, receiptId: "preflight-failed", status: "failed",
      provider: "commercial_os_preflight", providerReference: digest(input.tenantId, input.caseId, input.actionId) });
    return { status: "failed_preflight" };
  }
  let sent: MessagingResult;
  try {
    sent = await sendMedia(delivery.channel, message);
  } catch {
    await recordCommercialActionReceipt({ ...input, receiptId: "provider-uncertain", status: "uncertain",
      provider: delivery.channel.provider, providerReference: digest(input.tenantId, input.caseId, input.actionId),
      channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
    return { status: "uncertain" };
  }
  if (!sent.externalMessageId) {
    await recordCommercialActionReceipt({ ...input, receiptId: "provider-uncertain", status: "uncertain",
      provider: sent.provider, providerReference: digest(input.tenantId, input.caseId, input.actionId),
      channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
    return { status: "uncertain" };
  }
  await recordCommercialActionReceipt({ ...input, receiptId: "provider-accepted", status: "accepted",
    provider: sent.provider, providerReference: sent.externalMessageId,
    channelId: delivery.channel.id, phoneNumberId: delivery.channel.phoneNumberId || undefined });
  try {
    const projected = await projectAcceptedCommercialMediaAction(input);
    if (pending.catalogMediaProof.source === "shopify_variant_media" && pending.catalogMediaProof.series) {
      await resolveCommercialRepair({ ...input, kind: "media_projection" });
    }
    return { status: "accepted", externalMessageId: sent.externalMessageId, messageId: projected.messageId };
  } catch (error) {
    console.error("[commercial-os] accepted media needs projection repair", { ...input, error });
    await enqueueCommercialRepair({ ...input, kind: "media_projection", reason: "accepted_send_projection_failed" });
    return { status: "projection_pending", externalMessageId: sent.externalMessageId };
  }
}
