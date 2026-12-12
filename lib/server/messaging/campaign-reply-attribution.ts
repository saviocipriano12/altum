import { FieldValue, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { conversationMessageReference, observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";
import { readTimestampMs } from "@/lib/server/whatsapp-compliance";
import { whatsappDeliveryStateRef } from "@/lib/server/whatsapp-delivery-status";

type RecordData = FirebaseFirestore.DocumentData;
const campaignDeliveries = () => adminDb.collection("outbound_campaign_deliveries");

function quotedProviderId(message?: RecordData) {
  const id = message?.quotedMessage?.providerMessageId;
  return typeof id === "string" && id.length <= 320 && id.trim() === id ? id : "";
}

async function quotedCampaignReceipt(tx: Transaction, scope: {
  tenantId: string; chatId: string; channelId: string; phoneNumberId: string; providerMessageId: string;
}) {
  const { tenantId, chatId, channelId, phoneNumberId, providerMessageId } = scope;
  if (phoneNumberId) {
    const state = await tx.get(whatsappDeliveryStateRef(tenantId, phoneNumberId, providerMessageId));
    if (state.exists && (state.get("tenantId") !== tenantId || state.get("phoneNumberId") !== phoneNumberId ||
        state.get("metaMessageId") !== providerMessageId || state.get("chatId") && state.get("chatId") !== chatId)) return null;
    if (state.get("localCampaignDeliveryId")) {
      const id = commercialRecordId(state.get("localCampaignDeliveryId"));
      return id ? tx.get(campaignDeliveries().doc(id)) : null;
    }
  }

  // Older receipts can predate the provider-message mapping.
  const found = await tx.get(campaignDeliveries().where("tenantId", "==", tenantId)
    .where("metaMessageId", "==", providerMessageId).limit(20));
  const matches = found.docs.filter(doc => doc.get("chatId") === chatId && doc.get("channelId") === channelId);
  return found.size < 20 && matches.length === 1 ? matches[0] : null;
}

export async function appendCampaignReplyAttribution(tx: Transaction, input: {
  chat: DocumentSnapshot; message: DocumentSnapshot; outOfOrder: boolean;
}) {
  const priorQuote = quotedProviderId(input.message.data());
  if (!priorQuote && input.message.get("quotedMessage")) return;
  if (!priorQuote && (input.outOfOrder || !commercialRecordId(input.chat.get("lastOutboundCampaignContext.deliveryId")))) return;

  const [chatSnapshot, messageSnapshot] = await tx.getAll(input.chat.ref, input.message.ref);
  const reference = conversationMessageReference(messageSnapshot.id, messageSnapshot.createTime);
  const chat = chatSnapshot.data(), message = messageSnapshot.data();
  if (!chat || !message || !reference || !chatSnapshot.createTime?.isEqual(input.chat.createTime!) ||
      !messageSnapshot.createTime?.isEqual(input.message.createTime!) || message.deletedAt || message.deleted === true ||
      message.isDeleted === true || chat.deletedAt || chat.status === "merged" || chat.isGroup === true ||
      message.isGroup === true || message.sender !== "client" || message.channel !== "whatsapp" ||
      message.tenantId !== chat.tenantId || message.chatId !== chatSnapshot.id || message.channelId !== chat.channelId) return;

  const { tenantId, channelId } = message;
  const chatId = chatSnapshot.id;
  const phoneNumberId = typeof message.channelPhoneNumberId === "string" ? message.channelPhoneNumberId : "";
  const quote = quotedProviderId(message);
  const latest = commercialRecordId(chat.lastOutboundCampaignContext?.deliveryId);
  if (!quote && (message.quotedMessage || input.outOfOrder || !latest)) return;
  const receipt = quote ? await quotedCampaignReceipt(tx, { tenantId, chatId, channelId, phoneNumberId, providerMessageId: quote })
    : await tx.get(campaignDeliveries().doc(latest!));
  const row = receipt?.data();
  if (!receipt || !row || row.tenantId !== tenantId || row.chatId !== chatId || row.channelId !== channelId ||
      row.channelPhoneNumberId && phoneNumberId && row.channelPhoneNumberId !== phoneNumberId ||
      row.respondedAt || !row.metaMessageId || quote && row.metaMessageId !== quote ||
      !["sent", "delivered", "read"].includes(row.deliveryStatus || row.status)) return;

  const sentAt = readTimestampMs(row.sentAt);
  const inboundAt = readTimestampMs(message.createdAt);
  // Provider timestamps may have second precision. Receipt storage must still precede the incoming document.
  if (sentAt === null || inboundAt === null || sentAt > messageSnapshot.createTime!.toMillis() ||
      Math.floor(sentAt / 1000) > Math.floor(inboundAt / 1000)) return;
  if (!quote && (chat.lastAgentMessageId !== row.localMessageId || !row.localMessageId ||
      (readTimestampMs(chat.lastAgentMessageAt) ?? 0) > sentAt ||
      (Number(chat.lastInboundOccurredAtMs) || 0) > inboundAt)) return;

  tx.update(receipt.ref, {
    respondedAt: new Date(inboundAt),
    responseMessageId: messageSnapshot.id,
    responseMessageGeneration: reference.generation,
    responseChatGeneration: observationSnapshotVersion(chatSnapshot.createTime),
    responseAttribution: quote ? "quoted" : "conversation",
    responseText: typeof message.text === "string" ? message.text.slice(0, 500) : "",
    updatedAt: FieldValue.serverTimestamp(),
  });
}
