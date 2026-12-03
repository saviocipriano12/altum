import { FieldValue, type DocumentSnapshot, type Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { normalizePhone } from "@/app/lib/server/phone";
import { buildIncomingChatOperationalPatch, resolveFirstResponseSlaMinutes } from "@/lib/server/chat-operations";
import { buildInboundObservationJob } from "@/lib/server/commercial-os/observation-job";
import { commercialObservationEnabled } from "@/lib/server/commercial-os/shadow-ingest";
import { matchesWhatsAppChatIdentity, whatsappChatIdentityId, whatsappChatIdentityRefs } from "@/lib/server/whatsapp-chat-identity";
import { evolutionMediaReference } from "./evolution-media-recovery";
import { assertEvolutionHistoryChannelGeneration } from "./evolution-pairing";
import type { EvolutionInbound } from "./evolution-webhook";
import { normalizeCanonicalInboundEvent, shouldAdvanceConversationCursor } from "./inbound-event";
import { isLiveWhatsAppWebhookClaim, isProcessedWhatsAppWebhookClaim, readWhatsAppWebhookClaim } from "./whatsapp-webhook-claim";

/** Restore inbound history without re-running live inbound side effects. */
export async function recoverEvolutionInboundMessage(channel: WhatsAppChannelConfig,
  sourceChat: DocumentSnapshot | null, event: EvolutionInbound, channelGeneration: Timestamp) {
  if (event.fromMe || !event.messageId || !event.occurredAtMs || (sourceChat ? !sourceChat.createTime : event.isGroup)) return false;
  const { tenantId, id: channelId, phoneNumberId } = channel;
  const normalized = normalizeCanonicalInboundEvent({
    tenantId, channel: "whatsapp", channelId, provider: channel.provider,
    providerEventId: event.messageId, senderExternalId: event.isGroup ? event.groupJid : normalizePhone(event.from),
    recipientExternalId: phoneNumberId, occurredAt: event.occurredAtMs, text: event.text,
    attachments: event.messageType === "text" ? [] : [{ type: event.messageType,
      name: event.mediaName, mimeType: event.mediaMimeType, caption: event.text }],
    quotedMessage: { providerMessageId: event.quotedMessageId, text: event.quotedMessageText },
  });
  if (!normalized.accepted) return false;
  const inbound = normalized.event;
  const phone = inbound.senderExternalId;
  const scope = { tenantId, channelId, phone };
  const chatId = sourceChat?.id ?? whatsappChatIdentityId(scope);
  const chatRef = sourceChat?.ref ?? adminDb.collection("chats").doc(chatId);
  const messageRef = adminDb.collection("messages").doc(inbound.messageDocumentId);
  return adminDb.runTransaction(async (tx) => {
    const [[chat, message, channelRecord, settingsRecord], webhook] = await Promise.all([
      tx.getAll(chatRef, messageRef, adminDb.collection("tenant_channels").doc(channelId), adminDb.collection("tenant_settings").doc(tenantId)),
      readWhatsAppWebhookClaim({ tenantId, phoneNumberId, inboundEventKey: inbound.eventKey }, { tx }),
    ]);
    if (message.exists || isProcessedWhatsAppWebhookClaim(webhook.data) || isLiveWhatsAppWebhookClaim(webhook.data)) return false;
    await assertEvolutionHistoryChannelGeneration(tx, channel, channelRecord, channelGeneration);

    const settings = settingsRecord.data();
    const createdAt = new Date(inbound.orderingTimestampMs);
    const now = FieldValue.serverTimestamp();
    let data = chat.data() || {};
    if (sourceChat) {
      const contact = event.isGroup ? data.groupJid || data.contactPhone : normalizePhone(String(data.contactPhone || ""));
      if (!chat.createTime?.isEqual(sourceChat.createTime!) || data.tenantId !== tenantId || data.channel !== "whatsapp" ||
          data.channelId !== channelId || contact !== phone) throw new Error("Conversa alterada durante sincronizacao.");
    } else {
      if (chat.exists) return false;
      const { ref: identityRef, legacy: legacyRef } = whatsappChatIdentityRefs(scope);
      const chats = adminDb.collection("chats").where("tenantId", "==", tenantId);
      const [[identity, legacy], exact, normalizedPhone] = await Promise.all([
        tx.getAll(identityRef, ...(legacyRef ? [legacyRef] : [])),
        tx.get(chats.where("contactPhone", "==", phone)), tx.get(chats.where("contactPhoneNormalized", "==", phone)),
      ]);
      if (identity.exists || matchesWhatsAppChatIdentity(legacy?.data(), scope) || [...exact.docs, ...normalizedPhone.docs].some(row => {
        const existing = row.data();
        return (!existing.channel || existing.channel === "whatsapp") && (!existing.channelId || existing.channelId === channelId);
      })) return false;
      const owner = channel.channelScope === "personal" ? channel.ownerUserId || null : null;
      data = { tenantId, channelId, channel: "whatsapp", channelPhoneNumberId: phoneNumberId,
        channelScope: channel.channelScope || "shared", channelOwnerUserId: channel.ownerUserId || null,
        contactName: event.contactName || phone, contactPhone: phone, contactPhoneNormalized: phone,
        conversationType: "direct", isGroup: false, ownerId: owner, assignedTo: owner, status: "open", leadId: null,
        createdAt: now, historyRecoverySourceId: messageRef.id };
      tx.create(identityRef, { tenantId, channelId, channel: "whatsapp", contactPhone: phone, chatId, createdAt: now, updatedAt: now });
    }
    const last = data.lastMessageTime?.toMillis?.() ?? new Date(data.lastMessageTime ?? 0).getTime();
    const historical = last > inbound.orderingTimestampMs || !shouldAdvanceConversationCursor({
      previousOccurredAtMs: data.lastInboundOccurredAtMs, incomingOccurredAtMs: inbound.orderingTimestampMs,
    });
    const messageData = { tenantId, chatId, channelId, channel: "whatsapp", channelPhoneNumberId: phoneNumberId,
      sender: "client", type: inbound.messageType, text: inbound.text, source: "whatsapp_history_recovery", recoveredForHistory: historical,
      inboundMetaMessageId: event.messageId, inboundEventKey: inbound.eventKey, inboundCanonicalVersion: inbound.version,
      conversationIdentityKey: inbound.conversationIdentityKey, providerOccurredAtMs: inbound.occurredAtMs,
      providerOccurredAt: new Date(inbound.occurredAtMs), createdAt, receivedAt: now,
      deliveryClass: inbound.deliveryClass, normalizationNotes: inbound.normalizationNotes,
      quotedMessage: inbound.quotedMessage, attachments: inbound.attachments,
      ...(event.isGroup ? { isGroup: true, participantJid: event.participantJid, senderName: event.participantName || "Participante" } : {}),
      ...(event.messageType !== "text" ? { mediaRecovery: evolutionMediaReference(event.rawMessage), mediaProcessingStatus: "pending",
        mediaName: event.mediaName || null, mediaMimeType: event.mediaMimeType || null, mediaDuration: event.mediaDuration ?? null } : {}),
    };
    tx.create(messageRef, messageData);
    tx.set(webhook.ref, { tenantId, phoneNumberId, metaMessageId: inbound.eventKey, inboundEventKey: inbound.eventKey,
      status: historical ? "processed_out_of_order" : "processed", messageDocId: messageRef.id, processedAt: now, updatedAt: now,
      ...(webhook.currentExists ? {} : { createdAt: webhook.data?.createdAt ?? now }) }, { merge: true });
    if (commercialObservationEnabled(settings)) {
      const job = buildInboundObservationJob(messageRef, messageData, chat.createTime ?? null, settings, true);
      tx.create(job.ref, job.data);
    }
    if (!historical) {
      const patch = { ...buildIncomingChatOperationalPatch({ ...data, slaMinutes: resolveFirstResponseSlaMinutes(settings || null) }),
        lastClientMessageAt: createdAt, lastMessage: inbound.text, lastMessageTime: createdAt,
        lastInboundOccurredAtMs: inbound.orderingTimestampMs, updatedAt: now };
      if (sourceChat) tx.update(chatRef, patch);
      else tx.create(chatRef, { ...data, ...patch });
    }
    return messageRef.id;
  });
}
