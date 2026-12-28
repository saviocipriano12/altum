import { verifyInboundPhone, holdIdentityConflict, IntakeIdentityConflict } from "@/lib/server/messaging/inbound-identity-review";
import { after, NextResponse } from "next/server";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import {
  extractWebhookPhoneNumberId,
  getWhatsAppChannelById,
  getWhatsAppChannelByPhoneNumberId,
  getWhatsAppChannelByVerifyToken,
  verifyMetaSignature,
} from "@/app/lib/server/whatsapp-channel";
import { normalizePhone, normalizePhoneBR } from "@/app/lib/server/phone";
import { processAiJobAfterSettle } from "@/lib/server/ai/queue";
import { observeCommittedInboundMessage } from "@/lib/server/commercial-os/observation-job";
import { runQueuedCommercialCaseWork } from "@/lib/server/commercial-os/case-work-queue";
import { cacheInboundMessageMedia } from "@/lib/server/ai/multimodal";
import { captureMessageMediaSource, markMessageMediaCacheFailed, type MessageMediaSource } from "@/lib/server/message-media-source";
import { evolutionMediaReference } from "@/lib/server/messaging/evolution-media-recovery";
import { persistExternalWhatsAppMessage } from "@/lib/server/messaging/whatsapp-external-message";
import { isInboundOpportunityUnlinked, requireInboundOpportunityIntake,
  skipUnlinkedOpportunityIntake, updateExistingInboundOpportunity } from "@/lib/server/messaging/inbound-chat-lead";
import { resolveWhatsAppGroupName } from "@/lib/server/messaging/whatsapp-group-name";
import { dispatchInboundAdmission, persistInboundMessageWithAdmission } from "@/lib/server/messaging/inbound-admission";
import { isWhatsAppOptOutMessage } from "@/lib/whatsapp-opt-out-message";
import { buildIncomingChatOperationalPatch, resolveFirstResponseSlaMinutes } from "@/lib/server/chat-operations";
import { findContactProfile, upsertContactProfile } from "@/lib/server/contact-profile";
import { applyInboundCampaignAttribution, recordInboundLead } from "@/lib/server/lead-intake";
import { getTenantSettings } from "@/lib/server/tenant";
import { reserveExternalInboxAssignment } from "@/lib/server/messaging/inbound-assignment";
import { readGatewayWhatsAppGroup } from "@/lib/server/messaging/whatsapp-group";
import { parseEvolutionWebhook, type EvolutionInbound } from "@/lib/server/messaging/evolution-webhook";
import { admitEvolutionWebhook } from "@/lib/server/messaging/evolution-webhook-binding";
import { projectInboundChat } from "@/lib/server/messaging/inbound-chat-projection";
import { cacheEvolutionProfilePicture, downloadEvolutionInboundMedia, evolutionInstanceName, fetchEvolutionProfilePicture } from "@/lib/server/messaging/evolution-provider";
import { resolveCanonicalWhatsAppChat, whatsappChatIdentityId } from "@/lib/server/whatsapp-chat-identity";
import { isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import { getMetaEnv } from "@/app/lib/server/integration-oauth";
import {
  normalizeCanonicalInboundEvent,
} from "@/lib/server/messaging/inbound-event";
import { recordInboundEventMetricSafe } from "@/lib/server/messaging/inbound-observability";
import { persistWhatsappStatusEvents } from "@/lib/server/whatsapp-delivery-status";
import { captureCommercialHandoffEcho } from "@/lib/server/commercial-os/handoff-notice";
import { isLiveWhatsAppWebhookClaim, isProcessedWhatsAppWebhookClaim, readWhatsAppWebhookClaim } from "@/lib/server/messaging/whatsapp-webhook-claim";

export const maxDuration = 300;

function cleanString(value: unknown, max = 320) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeInboundMessageType(value: unknown) {
  const raw = String(value || "").trim().toLowerCase();
  if (["audio", "image", "video", "document", "sticker", "location", "contact", "interactive", "template", "text"].includes(raw)) {
    return raw;
  }
  return "text";
}

function buildWhatsappMediaText(message: Record<string, unknown>, fallbackText: string) {
  if (fallbackText) return fallbackText;
  const type = normalizeInboundMessageType(message.type);
  if (type === "audio") return "[Audio recebido]";
  if (type === "image") return "[Imagem recebida]";
  if (type === "video") return "[Video recebido]";
  if (type === "document") return "[Arquivo recebido]";
  if (type === "sticker") return "[Sticker recebido]";
  if (type === "location") return "[Localizacao recebida]";
  return "";
}

function extractWhatsappMediaMeta(message: Record<string, unknown>) {
  const type = normalizeInboundMessageType(message.type);
  const payload =
    type !== "text" && message[type] && typeof message[type] === "object"
      ? (message[type] as Record<string, unknown>)
      : {};

  return {
    type,
    text: buildWhatsappMediaText(message, String((message as { text?: { body?: unknown } }).text?.body || "").trim()),
    mediaUrl: "",
    mediaName: String(payload.filename || payload.caption || "").trim() || null,
    mediaMimeType: cleanString(payload.mime_type, 180) || null,
    mediaDuration: cleanNumber(payload.duration) ?? cleanNumber(payload.duration_ms),
    mediaWidth: cleanNumber(payload.width),
    mediaHeight: cleanNumber(payload.height),
    mediaSize: cleanNumber(payload.file_size),
    mediaThumbnail: null as string | null,
    mediaId: String(payload.id || "").trim() || null,
  };
}

function extractWhatsappProfilePhoto(valueObj: Record<string, unknown> | undefined) {
  const contacts = Array.isArray(valueObj?.contacts) ? valueObj.contacts : [];
  const firstContact = contacts[0] && typeof contacts[0] === "object" ? (contacts[0] as Record<string, unknown>) : {};
  const profile =
    firstContact.profile && typeof firstContact.profile === "object"
      ? (firstContact.profile as Record<string, unknown>)
      : {};

  return (
    cleanString(profile.photo_url, 1200) ||
    cleanString(profile.avatar_url, 1200) ||
    cleanString(profile.profile_pic_url, 1200) ||
    null
  );
}

type WhatsAppDeliveryStatus = "sent" | "delivered" | "read" | "failed";

type ParsedWhatsAppStatusEvent = {
  messageId: string;
  status: WhatsAppDeliveryStatus;
  timestampMs: number | null;
  recipientId: string;
  errorCode: string;
  errorMessage: string;
};

function normalizeWhatsAppDeliveryStatus(value: unknown): WhatsAppDeliveryStatus | null {
  const normalized = cleanString(value, 40).toLowerCase();
  if (normalized === "sent" || normalized === "delivered" || normalized === "read" || normalized === "failed") {
    return normalized;
  }
  return null;
}

function parseWhatsAppTimestampMs(value: unknown) {
  const raw = cleanString(value, 40);
  if (!raw) return null;
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  // Meta pode enviar em segundos.
  return numeric > 1_000_000_000_000 ? Math.floor(numeric) : Math.floor(numeric * 1000);
}

function extractWhatsappStatusEvents(valueObj: Record<string, unknown> | undefined) {
  const statuses = Array.isArray(valueObj?.statuses) ? valueObj.statuses : [];
  return statuses
    .map((item) => {
      const statusEntry = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      const normalizedStatus = normalizeWhatsAppDeliveryStatus(statusEntry.status);
      const messageId = cleanString(statusEntry.id, 260);
      if (!normalizedStatus || !messageId) return null;

      const errors = Array.isArray(statusEntry.errors) ? statusEntry.errors : [];
      const firstError = errors[0] && typeof errors[0] === "object" ? (errors[0] as Record<string, unknown>) : {};

      return {
        messageId,
        status: normalizedStatus,
        timestampMs: parseWhatsAppTimestampMs(statusEntry.timestamp),
        recipientId: cleanString(statusEntry.recipient_id, 80),
        errorCode: cleanString(firstError.code, 80),
        errorMessage: cleanString(firstError.title, 240) || cleanString(firstError.message, 240),
      } satisfies ParsedWhatsAppStatusEvent;
    })
    .filter((item): item is ParsedWhatsAppStatusEvent => Boolean(item));
}


async function resolveLeadOwner(phone: string, tenantId: string, phoneIncludesCountryCode = false) {
  const [contact, scopedSnap] = await Promise.all([
    findContactProfile({tenantId,phone,phoneIncludesCountryCode}),
    adminDb.collection("leads").where("telefone","==",phone).where("tenantId","==",tenantId).limit(2).get(),
  ]);
  if (scopedSnap.size > 1) throw new IntakeIdentityConflict("Telefone com múltiplos cadastros.", "ambiguous");
  const contactLeadId = cleanString(contact?.primaryLeadId || contact?.leadId, 180);
  if (contactLeadId) {
    if (contactLeadId.includes("/") || (scopedSnap.size && scopedSnap.docs[0].id !== contactLeadId)) {
      throw new IntakeIdentityConflict("Perfil e telefone apontam para cadastros diferentes.");
    }
    const linked = scopedSnap.docs[0] || await adminDb.collection("leads").doc(contactLeadId).get();
    if (!linked.exists) throw new IntakeIdentityConflict("Cadastro ausente.", "missing");
    const normalize = phoneIncludesCountryCode || linked.get("phoneIncludesCountryCode") === true ? normalizePhone : normalizePhoneBR;
    if (linked.get("tenantId") !== tenantId || normalize(String(linked.get("telefone") || "")) !== normalize(phone)) {
      throw new IntakeIdentityConflict("Perfil sem telefone correspondente.");
    }
    return {ownerId:cleanString(linked.get("ownerId"),180) || null,leadId:linked.id,tenantId};
  }
  if (!scopedSnap.empty) {
    const leadDoc = scopedSnap.docs[0];
    const leadData = leadDoc.data() as { ownerId?: string; tenantId?: string };
    return {
      ownerId: leadData.ownerId || null,
      leadId: leadDoc.id,
      tenantId: leadData.tenantId || tenantId,
    };
  }

  return {
    ownerId: null as string | null,
    leadId: null as string | null,
    tenantId,
  };
}

async function resolveOwnerName(ownerId: string | null) {
  if (!ownerId) return null;
  const userSnap = await adminDb.collection("users").doc(ownerId).get();
  if (!userSnap.exists) return null;
  const userData = userSnap.data() as { name?: string };
  return userData.name || null;
}

async function claimWebhookEvent(input: {
  tenantId: string;
  phoneNumberId: string;
  metaMessageId: string;
}) {
  const metaMessageId = input.metaMessageId.trim();
  if (!metaMessageId) {
    return {
      shouldProcess: true,
      eventRef: null as DocumentReference | null,
      reason: "missing_meta_message_id",
    };
  }

  const result = await adminDb.runTransaction(async (tx) => {
    const { ref: eventRef, data, currentExists, matchedRef } = await readWhatsAppWebhookClaim({
      tenantId: input.tenantId, phoneNumberId: input.phoneNumberId, inboundEventKey: metaMessageId,
    }, { tx });
    if (matchedRef && data?.admissionId === matchedRef.id && !isProcessedWhatsAppWebhookClaim(data)) {
      return { shouldProcess: false, eventRef: matchedRef, reason: "resume_admission" };
    }
    if (isProcessedWhatsAppWebhookClaim(data)) {
      return { shouldProcess: false, eventRef, reason: "duplicate_processed" };
    }

    if (isLiveWhatsAppWebhookClaim(data)) {
      throw new Error("INBOUND_ADMISSION_IN_PROGRESS");
    }

    const previousAttempts = data?.attempts;
    const attempts = typeof previousAttempts === "number" && Number.isSafeInteger(previousAttempts) && previousAttempts >= 0 ? previousAttempts : 0;
    const now = FieldValue.serverTimestamp();
    tx.set(eventRef, { tenantId: input.tenantId, phoneNumberId: input.phoneNumberId, metaMessageId, status: "claimed",
      attempts: attempts + 1, claimedAt: now, updatedAt: now,
      ...(currentExists ? {} : { createdAt: data?.createdAt ?? now }) }, { merge: true });

    const status = String(data?.status || "").toLowerCase();
    return { shouldProcess: true, eventRef, attempt: attempts + 1,
      reason: !data ? "claimed_new" : status === "failed" ? "reclaimed_failed" : "reclaimed_stale" };
  });
  if (result.reason === "resume_admission") {
    if (!await dispatchInboundAdmission(result.eventRef)) throw new Error("INBOUND_ADMISSION_MISSING");
    return { ...result, reason: "duplicate_processed" };
  }
  return result;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode !== "subscribe" || !token || !challenge) {
    return new Response("Forbidden", { status: 403 });
  }

  const channel = await getWhatsAppChannelByVerifyToken(token);
  if (!channel) {
    return new Response("Forbidden", { status: 403 });
  }

  return new Response(challenge, { status: 200 });
}

async function persistGenericWhatsAppInbound(input: {
  channel: NonNullable<Awaited<ReturnType<typeof getWhatsAppChannelById>>>;
  from: string;
  text: string;
  group?: Pick<EvolutionInbound, "isGroup" | "groupJid" | "groupName" | "participantJid" | "participantName">;
  contactName?: string;
  messageId?: string;
  messageType?: string;
  occurredAt?: unknown;
  receivedAt?: unknown;
  quotedMessage?: { providerMessageId?: string; senderExternalId?: string; text?: string } | null;
  media?: Pick<EvolutionInbound, "mediaUrl" | "mediaBase64" | "mediaMimeType" | "mediaName" | "mediaThumbnail" | "rawMessage">;
}) {
  const tenantId = input.channel.tenantId;
  const phoneNumberId = input.channel.phoneNumberId || input.channel.id;
  if (input.group?.isGroup && !/@g\.us$/i.test(input.group.groupJid)) return { status: "ignored_invalid_group_identity" };
  const isGroup = input.group?.isGroup === true && /@g\.us$/i.test(input.group.groupJid);
  const from = isGroup ? input.group!.groupJid : normalizePhone(input.from);
  const rawText = cleanString(input.text, 4000);
  let contactName = isGroup ? cleanString(input.group?.groupName, 180) || "Grupo do WhatsApp" : cleanString(input.contactName, 180) || from || "Contato";
  const rawMessageType = normalizeInboundMessageType(input.messageType || "text");

  if (!from) {
    return { status: "ignored_invalid_phone" };
  }

  const normalizedInbound = normalizeCanonicalInboundEvent({
    tenantId,
    channel: "whatsapp",
    channelId: input.channel.id,
    provider: input.channel.provider || "whatsapp_gateway",
    providerEventId: input.messageId,
    senderExternalId: from,
    recipientExternalId: phoneNumberId,
    occurredAt: input.occurredAt,
    receivedAt: input.receivedAt,
    text: rawText,
    attachments: rawMessageType === "text"
      ? []
      : [{
          type: rawMessageType,
          url: input.media?.mediaUrl,
          name: input.media?.mediaName,
          mimeType: input.media?.mediaMimeType,
          thumbnailUrl: input.media?.mediaThumbnail,
          caption: rawText,
        }],
    quotedMessage: input.quotedMessage,
  });
  if (!normalizedInbound.accepted) {
    await recordInboundEventMetricSafe({
      tenantId,
      channel: "whatsapp",
      outcome: "invalid",
      reason: normalizedInbound.reason,
    });
    return { status: "ignored_invalid_inbound", reason: normalizedInbound.reason };
  }
  const inbound = normalizedInbound.event;
  const text = inbound.text;
  const inboundMessageId = inbound.providerEventId || inbound.eventKey;
  const messageType = inbound.messageType;

  const tenantSettings = await getTenantSettings(tenantId);
  const slaMinutes = resolveFirstResponseSlaMinutes(tenantSettings as Record<string, unknown> | null);
  const claim = await claimWebhookEvent({ tenantId, phoneNumberId, metaMessageId: inbound.eventKey });
  if (!claim.shouldProcess) {
    await recordInboundEventMetricSafe({
      tenantId,
      channel: "whatsapp",
      outcome: "duplicate",
      reason: claim.reason,
      deliveryClass: inbound.deliveryClass,
      attachmentCount: inbound.attachments.length,
    });
    return {
      status: "ignored_duplicate_message",
      reason: claim.reason,
      tenantId,
      phoneNumberId,
    };
  }

  try {
  const opportunityScope = { tenantId, channelId: input.channel.id, contact: from, channel: "whatsapp" as const,
    identityId: whatsappChatIdentityId({ tenantId, channelId: input.channel.id, phone: from }) };
  const unlinked = !isGroup && await isInboundOpportunityUnlinked(opportunityScope);
  const ownerFromLead = isGroup || unlinked ? { leadId: null, ownerId: null } : await resolveLeadOwner(from, tenantId);
  if (!isGroup && !unlinked) await verifyInboundPhone(tenantId, from, false, ownerFromLead.leadId);
  let resolvedLeadId = ownerFromLead.leadId;
  const personalOwner = input.channel.channelScope === "personal" && input.channel.ownerUserId
    ? { userId: input.channel.ownerUserId, name: input.channel.ownerUserName || await resolveOwnerName(input.channel.ownerUserId) || "Vendedor" } : null;
  const allowAutomatic = !isGroup && !unlinked && input.channel.channelScope !== "personal" && input.channel.distributionEnabled !== false;

  if (!isGroup && !unlinked && !resolvedLeadId) {
    const inboundAssignee = personalOwner || (allowAutomatic ? await reserveExternalInboxAssignment(opportunityScope) : null);
    const intake = await recordInboundLead({
      tenantId,
      sourceType: "whatsapp_inbound",
      sourceId: `whatsapp_${from}`,
      sourceLabel: input.channel.displayName || "WhatsApp",
      channel: "whatsapp",
      nome: contactName,
      telefone: from,
      mensagem: text,
      tags: ["whatsapp", "inbound"],
      defaultOwnerId: inboundAssignee?.userId || null,
      defaultOwnerName: inboundAssignee?.name || null,
      automationActorId: "whatsapp_gateway",
      automationActorName: "WhatsApp Gateway",
    }, requireInboundOpportunityIntake(opportunityScope)).catch(skipUnlinkedOpportunityIntake);
    if (intake) resolvedLeadId = intake.leadId;
  }

  const canonicalChat = await resolveCanonicalWhatsAppChat({
    tenantId,
    channelId: input.channel.id,
    phone: from,
    createData: {
      isGroup,
      conversationType: isGroup ? "group" : "direct",
      ...(isGroup ? { groupJid: from, groupName: contactName, aiEnabled: false } : {}),
      contactName,
      contactPhone: from,
      contactPhoneNormalized: from,
      channel: "whatsapp",
      channelId: input.channel.id,
      channelPhoneNumberId: phoneNumberId,
      channelScope: input.channel.channelScope,
      channelOwnerUserId: input.channel.ownerUserId || null,
      lastMessage: text,
      lastMessageTime: new Date(inbound.orderingTimestampMs),
      lastInboundOccurredAtMs: inbound.orderingTimestampMs,
      ownerId: personalOwner?.userId || null,
      ownerName: personalOwner?.name || null,
      leadId: resolvedLeadId,
      tenantId,
      ...buildIncomingChatOperationalPatch({
        status: "open",
        assignedTo: personalOwner?.userId,
        slaMinutes,
      }),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
  });

  const chatDoc = await canonicalChat.chatRef.get();
  const chatId = canonicalChat.chatRef.id;
  if (isGroup && !input.group?.groupName) {
    const name = await resolveWhatsAppGroupName(tenantId, chatId, chatDoc.data() || {});
    if (name && input.group) { input.group.groupName = name; contactName = name; }
  }
  const projection = await projectInboundChat({ tenantId, chatId, channelId: input.channel.id,
    channel: "whatsapp", text, incomingOccurredAtMs: inbound.orderingTimestampMs,
    routing: { identityId: opportunityScope.identityId, leadId: resolvedLeadId, personalOwner,
      allowAutomatic: allowAutomatic && Boolean(resolvedLeadId), preferredOwnerId: !isGroup ? input.channel.ownerUserId : null },
  }, (chatData, advancesCursor, assignedTo) => {
    return {
        isGroup,
        conversationType: isGroup ? "group" : "direct",
        ...(isGroup ? { groupJid: from, groupName: input.group?.groupName || chatData?.groupName || chatData?.contactName || contactName, aiEnabled: false, contactId: null } : {}),
        contactName: isGroup && !input.group?.groupName ? chatData?.contactName || contactName : contactName,
        channel: "whatsapp",
        channelId: input.channel.id,
        channelPhoneNumberId: phoneNumberId,
        channelScope: input.channel.channelScope,
        channelOwnerUserId: input.channel.ownerUserId || null,
        updatedAt: FieldValue.serverTimestamp(),
        ...(isGroup ? { leadId: null }
          : advancesCursor && !chatData.opportunityUnlinked && !chatData.leadId && resolvedLeadId ? { leadId: resolvedLeadId } : {}),
        tenantId,
        ...(advancesCursor
          ? buildIncomingChatOperationalPatch({
              ...chatData,
              status: String(chatData.status || "open"),
              assignedTo,
              slaMinutes,
            })
          : {}),
      };
  });
  const outOfOrder = projection.outOfOrder;
  resolvedLeadId = projection.leadId;

  if (!isGroup) {
    const contactId = await upsertContactProfile({
      tenantId,
      phone: from,
      leadId: resolvedLeadId,
      channel: "whatsapp",
      name: contactName,
    });
    if (contactId) {
      await Promise.all([
        canonicalChat.chatRef.set({ contactId, updatedAt: FieldValue.serverTimestamp() }, { merge: true }),
        resolvedLeadId
          ? updateExistingInboundOpportunity(opportunityScope, resolvedLeadId, { contactId, updatedAt: FieldValue.serverTimestamp() })
          : Promise.resolve(),
      ]);
    }
  }

  const existingPhotoSource = cleanString(chatDoc.data()?.contactPhotoSource, 80);
  // URLs da Evolution expiram. Enquanto a foto ainda não estiver armazenada
  // pela Altum, cada nova interação pode reparar uma URL antiga/quebrada.
  if (!isGroup && isEvolutionWhatsAppProvider(input.channel.provider) && existingPhotoSource !== "whatsapp_profile_cached") {
    after(async () => {
      try {
        const remotePhotoUrl = await fetchEvolutionProfilePicture(input.channel, from);
        if (!remotePhotoUrl) return;
        const cachedPhotoUrl = await cacheEvolutionProfilePicture({ tenantId, phone: from, sourceUrl: remotePhotoUrl });
        const photoUrl = cachedPhotoUrl || remotePhotoUrl;
        await Promise.all([
          canonicalChat.chatRef.set(
            {
              contactPhotoUrl: photoUrl,
              contactPhotoSource: cachedPhotoUrl ? "whatsapp_profile_cached" : "whatsapp_profile",
              contactPhotoUpdatedAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          ),
          upsertContactProfile({
            tenantId,
            phone: from,
            leadId: resolvedLeadId,
            channel: "whatsapp",
            name: contactName,
            photoUrl,
          }),
        ]);
      } catch (error) {
        console.warn("[whatsapp-webhook] profile photo unavailable", {
          tenantId,
          channelId: input.channel.id,
          chatId,
          reason: error instanceof Error ? cleanString(error.message, 180) : "profile_photo_failed",
        });
      }
    });
  }

  const incomingMessageRef = adminDb
    .collection("messages")
    .doc(inbound.messageDocumentId);

  const incomingWrite = await persistInboundMessageWithAdmission({
    messageRef: incomingMessageRef, receiptRef: claim.eventRef, channel: input.channel, leadId: resolvedLeadId, outOfOrder, isGroup,
    senderPhone: from, requireHumanReview: isWhatsAppOptOutMessage(text), message:
    {
      chatId,
      text,
      sender: "client",
      ...(isGroup ? { participantJid: input.group?.participantJid || "", participantName: input.group?.participantName || "", senderName: input.group?.participantName || "Participante", isGroup: true } : {}),
      type: messageType,
      tenantId,
      channel: "whatsapp",
      channelId: input.channel.id,
      channelPhoneNumberId: phoneNumberId,
      inboundMetaMessageId: inboundMessageId,
      inboundEventKey: inbound.eventKey,
      inboundCanonicalVersion: inbound.version,
      conversationIdentityKey: inbound.conversationIdentityKey,
      providerOccurredAtMs: inbound.occurredAtMs,
      providerOccurredAt: new Date(inbound.occurredAtMs),
      receivedAt: FieldValue.serverTimestamp(),
      deliveryClass: inbound.deliveryClass,
      normalizationNotes: inbound.normalizationNotes,
      quotedMessage: inbound.quotedMessage,
      attachments: inbound.attachments,
      ...(input.media && isEvolutionWhatsAppProvider(input.channel.provider) && messageType !== "text" ? {
        mediaRecovery: evolutionMediaReference(input.media.rawMessage), mediaProcessingStatus: "pending",
      } : {}),
      source: "whatsapp_gateway",
      ...(input.media?.mediaName ? { mediaName: input.media.mediaName } : {}),
      ...(input.media?.mediaMimeType ? { mediaMimeType: input.media.mediaMimeType } : {}),
      ...(input.media?.mediaThumbnail
        ? { mediaThumbnail: `data:image/jpeg;base64,${input.media.mediaThumbnail}` }
        : {}),
      createdAt: new Date(inbound.orderingTimestampMs),
    },
  });

  const commercialObservation = await observeCommittedInboundMessage(incomingWrite.observationRef).catch((error) => {
    console.error("[commercial-os-shadow] whatsapp inbound observation failed", { tenantId, chatId, messageId: incomingMessageRef.id, error });
    return "disabled" as const;
  });
  if (typeof commercialObservation === "object" && commercialObservation.status === "queued") after(() =>
    runQueuedCommercialCaseWork({ tenantId, caseId: commercialObservation.caseId }).catch((error) => {
      if (error instanceof Error && error.message === "case_work_not_claimable") return;
      console.error("[commercial-os] whatsapp immediate work failed", { tenantId, chatId, error });
    }));

  let mediaCacheSource: MessageMediaSource | undefined;
  if (["audio", "image", "video", "document"].includes(messageType) && input.media) {
    try {
      mediaCacheSource = await captureMessageMediaSource({tenantId, chatId, messageId: incomingMessageRef.id, expectedRevision: incomingWrite.writeTime});
      let base64 = input.media.mediaBase64;
      let contentType = input.media.mediaMimeType || "application/octet-stream";
      let filename = input.media.mediaName;
      // O webhook da Evolution pode trazer apenas a miniatura em `base64`.
      // Para exibir e analisar o arquivo real, sempre baixamos a midia original.
      if (isEvolutionWhatsAppProvider(input.channel.provider)) {
        const downloaded = await downloadEvolutionInboundMedia(input.channel, input.media.rawMessage);
        base64 = downloaded.base64;
        contentType = downloaded.contentType && downloaded.contentType !== "application/octet-stream" ? downloaded.contentType : contentType;
        filename = downloaded.filename || filename;
      }
      const mediaSource = base64
        ? (base64.startsWith("data:") ? base64 : `data:${contentType};base64,${base64}`)
        : input.media.mediaUrl;
      if (mediaSource) {
        await cacheInboundMessageMedia({
          tenantId,
          chatId,
          messageId: incomingMessageRef.id,
          source: mediaCacheSource,
          message: {
            type: messageType,
            mediaUrl: mediaSource,
            mediaMimeType: contentType,
            mediaName: filename,
          },
        });
      }
    } catch (error) {
      console.error("[whatsapp-webhook] inbound media processing failed", {
        tenantId,
        channelId: input.channel.id,
        chatId,
        messageId: incomingMessageRef.id,
        messageType,
        error: error instanceof Error ? cleanString(error.message, 500) : "evolution_media_failed",
      });
      if (mediaCacheSource) await markMessageMediaCacheFailed(mediaCacheSource, error instanceof Error ? cleanString(error.message, 500) : "evolution_media_failed");
      await recordInboundEventMetricSafe({
        tenantId,
        channel: "whatsapp",
        outcome: "media_failed",
        reason: "evolution_media_processing_failed",
        deliveryClass: inbound.deliveryClass,
        attachmentCount: inbound.attachments.length,
      });
    }
  }

  const dispatch = await dispatchInboundAdmission(claim.eventRef!);
  if (!dispatch) throw new Error("INBOUND_ADMISSION_MISSING");
  const queue = dispatch.queue;
  if (queue) {
    // Keep the claim inside the awaited post-response callback. A detached
    // drain can claim it first and freeze once the webhook returns.
    after(() => processAiJobAfterSettle(queue.jobId, { source: "webhook_whatsapp" }));
  }

  await recordInboundEventMetricSafe({
    tenantId,
    channel: "whatsapp",
    outcome: outOfOrder ? "out_of_order" : "accepted",
    reason: outOfOrder ? "older_than_conversation_cursor" : (isGroup ? "group_ai_disabled" : "queued_for_ai"),
    deliveryClass: inbound.deliveryClass,
    attachmentCount: inbound.attachments.length,
  });

  if (canonicalChat.duplicateRefs.length > 0) {
    console.warn("[whatsapp-webhook] duplicate chats detected", {
      tenantId,
      channelId: input.channel.id,
      canonicalChatId: chatId,
      duplicateCount: canonicalChat.duplicateRefs.length,
    });
  }

  return {
    status: "ok",
    tenantId,
    chatId,
    phoneNumberId,
    queueJobId: queue?.jobId || null,
    queueCreated: queue?.created || false,
    outOfOrder,
  };
  } catch (error) {
    if (error instanceof IntakeIdentityConflict) {
      return holdIdentityConflict(claim.eventRef, inbound, error,
        input.channel.channelScope === "personal" ? input.channel.ownerUserId || "unassigned" : null,
        "attempt" in claim ? claim.attempt : undefined);
    }
    await markClaimFailed(claim.eventRef);
    throw error;
  }
}

async function processOneWebhook(req: Request, originalRaw?: string, fragment?: Record<string, unknown>) {
  let eventRef: DocumentReference | null = null;

  try {
    const webhookReceivedAtMs = Date.now();
    const rawBody = originalRaw ?? await req.text();
    const signature = req.headers.get("x-hub-signature-256");

    const body = fragment ?? JSON.parse(rawBody) as Record<string, unknown>;
    const genericChannelId =
      cleanString(req.headers.get("x-altum-whatsapp-channel-id"), 180) ||
      cleanString(body.channelId, 180);
    if (genericChannelId) {
      const channel = await getWhatsAppChannelById(genericChannelId);
      if (!channel) {
        return NextResponse.json({ status: "ignored_unknown_channel" }, { status: 404 });
      }

      const authHeader = cleanString(req.headers.get("authorization"), 500);
      if (isEvolutionWhatsAppProvider(channel.provider)) {
        const admission = await admitEvolutionWebhook(channel, body, authHeader);
        if (!admission.ok) return NextResponse.json({ error: "Origem do webhook Evolution nao autorizada.", code: admission.code }, { status: admission.status });
      } else if (channel.accessToken && authHeader !== `Bearer ${channel.accessToken}`) {
        return NextResponse.json({ error: "Token do gateway invalido." }, { status: 401 });
      }

      const isEvolutionChannel = isEvolutionWhatsAppProvider(channel.provider);
      if (isEvolutionChannel && typeof body.instance === "string" && body.instance !== evolutionInstanceName(channel)) {
        console.warn("[whatsapp-webhook] Evolution event ignored for a different instance", { channelId: channel.id });
        return NextResponse.json({ status: "ignored_evolution_instance_mismatch" });
      }

      const evolutionEvent = isEvolutionChannel ? parseEvolutionWebhook(body) : null;
      if (evolutionEvent?.kind === "delivery") {
        const result = await persistWhatsappStatusEvents({
          tenantId: channel.tenantId,
          phoneNumberId: channel.phoneNumberId || channel.id,
          events: [{
            messageId: evolutionEvent.messageId,
            status: evolutionEvent.status,
            // Evolution does not supply a receipt timestamp. The stored event must have the same identity on retry.
            timestampMs: null,
            recipientId: evolutionEvent.recipientId,
            recipientJid: evolutionEvent.recipientJid,
            errorCode: evolutionEvent.errorCode,
            errorMessage: evolutionEvent.errorMessage,
          }],
        });
        return NextResponse.json({ status: "ok_status_update", tenantId: channel.tenantId, ...result });
      }
      if (evolutionEvent?.kind === "connection") {
        const connectionStatus = evolutionEvent.status === "connected"
          ? "ready"
          : evolutionEvent.status === "connecting"
            ? "syncing"
            : evolutionEvent.status === "error"
              ? "error"
              : "degraded";
        await adminDb.collection("tenant_channels").doc(channel.id).set(
          {
            connectionStatus,
            lastSyncAt: FieldValue.serverTimestamp(),
            lastActivityAt: FieldValue.serverTimestamp(),
            lastError: evolutionEvent.errorMessage || (connectionStatus === "ready" ? "" : "WhatsApp desconectado."),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return NextResponse.json({ status: "ok_connection_update", tenantId: channel.tenantId, connectionStatus });
      }
      const evolutionInbound = evolutionEvent?.kind === "message" ? evolutionEvent : null;
      if (evolutionInbound?.fromMe) {
        if (await captureCommercialHandoffEcho(channel, evolutionInbound)) {
          return NextResponse.json({ status: "ok_handoff_notice_echo" });
        }
        return NextResponse.json(await persistExternalWhatsAppMessage(channel, evolutionInbound));
      }
      if (isEvolutionChannel && !evolutionInbound) {
        return NextResponse.json({ status: "ignored_evolution_event" });
      }
      const result = await persistGenericWhatsAppInbound({
        channel,
        group: evolutionInbound || readGatewayWhatsAppGroup(body),
        from: evolutionInbound?.from ||
          cleanString(body.from, 80) ||
          cleanString(body.phone, 80) ||
          cleanString(body.contactPhone, 80) ||
          cleanString(body.to, 80),
        text: evolutionInbound?.text ||
          cleanString(body.text, 4000) ||
          cleanString((body.message as { text?: unknown } | undefined)?.text, 4000) ||
          cleanString((body.message as { body?: unknown } | undefined)?.body, 4000),
        contactName: evolutionInbound?.contactName ||
          cleanString(body.contactName, 180) ||
          cleanString(body.name, 180) ||
          cleanString((body.contact as { name?: unknown } | undefined)?.name, 180),
        messageId: evolutionInbound?.messageId ||
          cleanString(body.messageId, 260) ||
          cleanString(body.id, 260) ||
          cleanString((body.message as { id?: unknown } | undefined)?.id, 260),
        messageType: evolutionInbound?.messageType || cleanString(body.type, 40) || cleanString((body.message as { type?: unknown } | undefined)?.type, 40),
        occurredAt: evolutionInbound?.occurredAtMs || body.messageTimestamp || body.timestamp,
        receivedAt: webhookReceivedAtMs,
        quotedMessage: evolutionInbound?.quotedMessageId || evolutionInbound?.quotedMessageText
          ? {
              providerMessageId: evolutionInbound.quotedMessageId,
              text: evolutionInbound.quotedMessageText,
            }
          : null,
        media: evolutionInbound ? {
          mediaUrl: evolutionInbound.mediaUrl,
          mediaBase64: evolutionInbound.mediaBase64,
          mediaThumbnail: evolutionInbound.mediaThumbnail,
          mediaMimeType: evolutionInbound.mediaMimeType,
          mediaName: evolutionInbound.mediaName,
          rawMessage: evolutionInbound.rawMessage,
        } : undefined,
      });

      return NextResponse.json(result);
    }

    const phoneNumberId = extractWebhookPhoneNumberId(body);
    if (!phoneNumberId) {
      return NextResponse.json({ status: "ignored_no_phone_number_id" });
    }

    const channel = await getWhatsAppChannelByPhoneNumberId(phoneNumberId);
    if (!channel) {
      return NextResponse.json({ status: "ignored_unknown_channel" });
    }

    const signatureSecret = channel.appSecret || getMetaEnv().appSecret;
    if (!signatureSecret) {
      console.error("Webhook WhatsApp bloqueado: canal sem appSecret configurado.", {
        tenantId: channel.tenantId,
        phoneNumberId: channel.phoneNumberId,
      });
      return NextResponse.json({ error: "Canal sem segredo de assinatura configurado." }, { status: 503 });
    }

    if (!verifyMetaSignature(rawBody, signature, signatureSecret)) {
      return NextResponse.json({ error: "Assinatura invalida." }, { status: 401 });
    }

    const entry = Array.isArray(body.entry)
      ? ((body.entry[0] as Record<string, unknown> | undefined) ?? undefined)
      : undefined;
    const changes = entry && Array.isArray(entry.changes)
      ? (entry.changes as Array<Record<string, unknown>>)
      : [];
    const firstChange = changes[0];
    const valueObj =
      firstChange &&
      typeof firstChange.value === "object" &&
      firstChange.value
        ? (firstChange.value as Record<string, unknown>)
        : undefined;
    const message = Array.isArray(valueObj?.messages)
      ? (valueObj.messages[0] as Record<string, unknown> | undefined)
      : undefined;
    const statusEvents = extractWhatsappStatusEvents(valueObj);

    if ((!message || typeof message !== "object") && statusEvents.length === 0) {
      return NextResponse.json({ status: "ignored_no_message" });
    }

    const tenantId = channel.tenantId;

    if (statusEvents.length > 0) {
      const result = await persistWhatsappStatusEvents({
        tenantId,
        phoneNumberId: channel.phoneNumberId,
        events: statusEvents,
      });

      if (!message || typeof message !== "object") {
        return NextResponse.json({
          status: "ok_status_update",
          tenantId,
          phoneNumberId: channel.phoneNumberId,
          processedEvents: result.processedEvents,
          matchedMessages: result.matchedMessages,
          updatedChats: result.updatedChats,
        });
      }
    }

    if (!message || typeof message !== "object") {
      return NextResponse.json({ status: "ignored_no_message" });
    }
    const inboundMessage = message as Record<string, unknown>;

    const tenantSettings = await getTenantSettings(tenantId);
    const slaMinutes = resolveFirstResponseSlaMinutes(tenantSettings as Record<string, unknown> | null);
    const inboundMetaMessageId = cleanString(inboundMessage.id, 260);
    const from = normalizePhone(cleanString(inboundMessage.from, 40));
    const mediaMeta = extractWhatsappMediaMeta(inboundMessage);
    const messageContext = inboundMessage.context && typeof inboundMessage.context === "object"
      ? (inboundMessage.context as Record<string, unknown>)
      : {};
    const referral = inboundMessage.referral && typeof inboundMessage.referral === "object"
      ? (inboundMessage.referral as Record<string, unknown>)
      : {};
    const contacts = Array.isArray(valueObj?.contacts) ? valueObj.contacts as Array<Record<string, unknown>> : [];
    const contact = contacts.find(item => normalizePhone(cleanString(item.wa_id, 80)) === from)
      || (contacts.length === 1 && !contacts[0].wa_id ? contacts[0] : undefined);
    const contactName = cleanString((contact?.profile as Record<string, unknown> | undefined)?.name, 180) || from || "Contato";
    const contactPhotoUrl = extractWhatsappProfilePhoto({ contacts: contact ? [contact] : [] });

    if (!from) {
      return NextResponse.json({ status: "ignored_invalid_phone" });
    }

    const normalizedInbound = normalizeCanonicalInboundEvent({
      tenantId,
      channel: "whatsapp",
      channelId: channel.id,
      provider: channel.provider || "meta_whatsapp",
      providerEventId: inboundMetaMessageId,
      senderExternalId: from,
      recipientExternalId: channel.phoneNumberId,
      occurredAt: inboundMessage.timestamp,
      receivedAt: webhookReceivedAtMs,
      text: mediaMeta.text,
      attachments: mediaMeta.type === "text"
        ? []
        : [{
            type: mediaMeta.type,
            url: mediaMeta.mediaUrl,
            providerMediaId: mediaMeta.mediaId,
            name: mediaMeta.mediaName,
            mimeType: mediaMeta.mediaMimeType,
            caption: mediaMeta.text,
            durationMs: mediaMeta.mediaDuration,
            width: mediaMeta.mediaWidth,
            height: mediaMeta.mediaHeight,
            sizeBytes: mediaMeta.mediaSize,
            thumbnailUrl: mediaMeta.mediaThumbnail,
          }],
      quotedMessage: Object.keys(messageContext).length
        ? {
            providerMessageId: cleanString(messageContext.id, 260),
            senderExternalId: cleanString(messageContext.from, 80),
          }
        : null,
      campaign: Object.keys(referral).length
        ? {
            id: null,
            name: null,
            source: "meta",
            medium: "whatsapp_referral",
            adId: cleanString(referral.source_id, 240),
            clickId: cleanString(referral.ctwa_clid, 300),
          }
        : null,
    });
    if (!normalizedInbound.accepted) {
      await recordInboundEventMetricSafe({
        tenantId,
        channel: "whatsapp",
        outcome: "invalid",
        reason: normalizedInbound.reason,
      });
      return NextResponse.json({ status: "ignored_invalid_inbound", reason: normalizedInbound.reason });
    }
    const inbound = normalizedInbound.event;
    const text = inbound.text;
    const claim = await claimWebhookEvent({
      tenantId,
      phoneNumberId: channel.phoneNumberId,
      metaMessageId: inbound.eventKey,
    });

    if (!claim.shouldProcess) {
      await recordInboundEventMetricSafe({
        tenantId,
        channel: "whatsapp",
        outcome: "duplicate",
        reason: claim.reason,
        deliveryClass: inbound.deliveryClass,
        attachmentCount: inbound.attachments.length,
      });
      return NextResponse.json({
        status: "ignored_duplicate_message",
        reason: claim.reason,
        tenantId,
        phoneNumberId: channel.phoneNumberId,
      });
    }

    eventRef = claim.eventRef;
    try {

    const opportunityScope = { tenantId, channelId: channel.id, contact: from, channel: "whatsapp" as const,
      identityId: whatsappChatIdentityId({ tenantId, channelId: channel.id, phone: from }) };
    const unlinked = await isInboundOpportunityUnlinked(opportunityScope);
    const ownerFromLead = unlinked ? { leadId: null, ownerId: null } : await resolveLeadOwner(from, tenantId, true);
    if (!unlinked) await verifyInboundPhone(tenantId, from, true, ownerFromLead.leadId);
    let resolvedLeadId = ownerFromLead.leadId;
    const personalOwner = channel.channelScope === "personal" && channel.ownerUserId
      ? { userId: channel.ownerUserId, name: channel.ownerUserName || await resolveOwnerName(channel.ownerUserId) || "Vendedor" } : null;
    const allowAutomatic = !unlinked && channel.channelScope !== "personal" && channel.distributionEnabled !== false;

    if (!resolvedLeadId && !unlinked) {
      const inboundAssignee = personalOwner || (allowAutomatic ? await reserveExternalInboxAssignment(opportunityScope) : null);
      const intake = await recordInboundLead({
        tenantId,
        sourceType: "whatsapp_inbound",
        sourceId: `whatsapp_${from}`,
        sourceLabel: "WhatsApp",
        channel: "whatsapp",
        attribution: inbound.campaign ? {
          source: "meta",
          medium: "whatsapp_referral",
          adId: inbound.campaign.adId || "",
          ctwaClid: inbound.campaign.clickId || "",
          channel: "whatsapp",
        } : undefined,
        nome: contactName,
        telefone: from,
        phoneIncludesCountryCode: true,
        mensagem: text,
        tags: ["whatsapp", "inbound"],
        defaultOwnerId: inboundAssignee?.userId || null,
        defaultOwnerName: inboundAssignee?.name || null,
        automationActorId: "whatsapp_webhook",
        automationActorName: "WhatsApp Webhook",
      }, requireInboundOpportunityIntake(opportunityScope)).catch(skipUnlinkedOpportunityIntake);

      if (intake) resolvedLeadId = intake.leadId;
    }

    if (resolvedLeadId && inbound.campaign) {
      await applyInboundCampaignAttribution({
        tenantId,
        leadId: resolvedLeadId,
        channel: "whatsapp",
        sourceType: "whatsapp_inbound",
        sourceLabel: "WhatsApp via anuncio Meta",
        campaign: inbound.campaign,
        occurredAtMs: inbound.orderingTimestampMs,
      });
    }

    const canonicalChat = await resolveCanonicalWhatsAppChat({
      tenantId,
      channelId: channel.id,
      phone: from,
      createData: {
        contactName,
        contactPhone: from,
        contactPhoneNormalized: from,
        channel: "whatsapp",
        channelId: channel.id,
        lastMessage: text,
        lastMessageTime: new Date(inbound.orderingTimestampMs),
        lastInboundOccurredAtMs: inbound.orderingTimestampMs,
        ownerId: personalOwner?.userId || null,
        ownerName: personalOwner?.name || null,
        channelScope: channel.channelScope || "shared",
        channelOwnerUserId: channel.ownerUserId || null,
        leadId: resolvedLeadId,
        tenantId,
        channelPhoneNumberId: channel.phoneNumberId,
        ...buildIncomingChatOperationalPatch({
          status: "open",
          assignedTo: personalOwner?.userId,
          slaMinutes,
        }),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
    });
    const chatId = canonicalChat.chatRef.id;
    const projection = await projectInboundChat({ tenantId, chatId, channelId: channel.id,
      channel: "whatsapp", text, incomingOccurredAtMs: inbound.orderingTimestampMs,
      routing: { identityId: opportunityScope.identityId, leadId: resolvedLeadId, personalOwner, allowAutomatic: allowAutomatic && Boolean(resolvedLeadId) },
    }, (chatData, advancesCursor, assignedTo) => {
      return {
          contactName,
          channel: "whatsapp",
          channelId: channel.id,
          updatedAt: FieldValue.serverTimestamp(),
          channelScope: channel.channelScope || "shared",
          channelOwnerUserId: channel.ownerUserId || null,
          tenantId,
          channelPhoneNumberId: channel.phoneNumberId,
          ...(advancesCursor && !chatData.opportunityUnlinked && !chatData.leadId && resolvedLeadId ? { leadId: resolvedLeadId } : {}),
          ...(advancesCursor
            ? buildIncomingChatOperationalPatch({
                ...chatData,
                status: String(chatData.status || "open"),
                assignedTo,
                slaMinutes,
              })
            : {}),
        };
    });
    resolvedLeadId = projection.leadId;
    const currentOwnerId = projection.ownerId;
    const outOfOrder = projection.outOfOrder;

    let leadEmail = "";
    let leadCompany = "";
    if (resolvedLeadId) {
      const leadSnap = await adminDb.collection("leads").doc(resolvedLeadId).get();
      if (leadSnap.exists) {
        const leadData = leadSnap.data() as { email?: unknown; empresa?: unknown };
        leadEmail = typeof leadData.email === "string" ? leadData.email.trim() : "";
        leadCompany = typeof leadData.empresa === "string" ? leadData.empresa.trim() : "";
      }
    }

    const contactId = await upsertContactProfile({
      tenantId,
      phone: from,
      phoneIncludesCountryCode: true,
      leadId: resolvedLeadId,
      channel: "whatsapp",
      name: contactName,
      email: leadEmail,
      company: leadCompany,
      photoUrl: contactPhotoUrl,
    });
    if (contactId) {
      await Promise.all([
        canonicalChat.chatRef.set({ contactId, updatedAt: FieldValue.serverTimestamp() }, { merge: true }),
        resolvedLeadId
          ? updateExistingInboundOpportunity(opportunityScope, resolvedLeadId, { contactId, updatedAt: FieldValue.serverTimestamp() })
          : Promise.resolve(),
      ]);
    }

    const incomingMessageRef = adminDb.collection("messages").doc(inbound.messageDocumentId);
    const incomingWrite = await persistInboundMessageWithAdmission({
      messageRef: incomingMessageRef, receiptRef: eventRef, channel, leadId: resolvedLeadId, outOfOrder,
      senderPhone: from, requireHumanReview: isWhatsAppOptOutMessage(text), message:
      {
        chatId,
        text,
        sender: "client",
        type: inbound.messageType,
        ownerId: currentOwnerId,
        tenantId,
        channel: "whatsapp",
        channelId: channel.id,
        channelPhoneNumberId: channel.phoneNumberId,
        inboundMetaMessageId: inbound.providerEventId,
        inboundEventKey: inbound.eventKey,
        inboundCanonicalVersion: inbound.version,
        conversationIdentityKey: inbound.conversationIdentityKey,
        providerOccurredAtMs: inbound.occurredAtMs,
        providerOccurredAt: new Date(inbound.occurredAtMs),
        receivedAt: FieldValue.serverTimestamp(),
        deliveryClass: inbound.deliveryClass,
        normalizationNotes: inbound.normalizationNotes,
        quotedMessage: inbound.quotedMessage,
        campaignContext: inbound.campaign,
        attachments: inbound.attachments,
        source: "whatsapp_webhook",
        mediaUrl: mediaMeta.mediaUrl,
        mediaName: mediaMeta.mediaName,
        mediaMimeType: mediaMeta.mediaMimeType,
        mediaDuration: mediaMeta.mediaDuration,
        mediaWidth: mediaMeta.mediaWidth,
        mediaHeight: mediaMeta.mediaHeight,
        mediaSize: mediaMeta.mediaSize,
        mediaThumbnail: mediaMeta.mediaThumbnail,
        mediaId: mediaMeta.mediaId,
        createdAt: new Date(inbound.orderingTimestampMs),
      },
    });

    const commercialObservation = await observeCommittedInboundMessage(incomingWrite.observationRef).catch((error) => {
      console.error("[commercial-os-shadow] whatsapp inbound observation failed", { tenantId, chatId, messageId: incomingMessageRef.id, error });
      return "disabled" as const;
    });
    if (typeof commercialObservation === "object" && commercialObservation.status === "queued") after(() =>
      runQueuedCommercialCaseWork({ tenantId, caseId: commercialObservation.caseId }).catch((error) => {
        if (error instanceof Error && error.message === "case_work_not_claimable") return;
        console.error("[commercial-os] whatsapp immediate work failed", { tenantId, chatId, error });
      }));

    const mediaCacheSource = ["audio", "image", "video", "document"].includes(String(mediaMeta.type || "").toLowerCase())
      ? await captureMessageMediaSource({tenantId, chatId, messageId: incomingMessageRef.id, expectedRevision: incomingWrite.writeTime}).catch(() => null) : null;

    const dispatch = await dispatchInboundAdmission(eventRef!);
    if (!dispatch) throw new Error("INBOUND_ADMISSION_MISSING");
    const queue = dispatch.queue;
    if (dispatch.optOut) {
      await recordInboundEventMetricSafe({ tenantId, channel: "whatsapp", outcome: "ignored_policy",
        reason: "whatsapp_opt_out", deliveryClass: inbound.deliveryClass, attachmentCount: inbound.attachments.length });
      return NextResponse.json({ status: "ok_opt_out", chatId, tenantId, phoneNumberId: channel.phoneNumberId });
    }

    // Only the awaited task below wakes this job. Independent recovery is
    // handled by the durable queue, not competing timers on this request.
    after(async () => {
      if (mediaCacheSource && ["audio", "image", "video", "document"].includes(String(mediaMeta.type || "").toLowerCase())) {
        await cacheInboundMessageMedia({
          tenantId,
          chatId,
          messageId: incomingMessageRef.id,
          source: mediaCacheSource,
          message: {
            type: mediaMeta.type,
            mediaUrl: mediaMeta.mediaUrl,
            mediaName: mediaMeta.mediaName,
            mediaMimeType: mediaMeta.mediaMimeType,
            mediaId: mediaMeta.mediaId,
            channelPhoneNumberId: channel.phoneNumberId,
          },
        }).catch(async (error) => {
          console.error("Falha ao cachear midia inbound do WhatsApp:", error);
          await recordInboundEventMetricSafe({
            tenantId,
            channel: "whatsapp",
            outcome: "media_failed",
            reason: "meta_media_cache_failed",
            deliveryClass: inbound.deliveryClass,
            attachmentCount: inbound.attachments.length,
          });
        });
      }
      if (queue) await processAiJobAfterSettle(queue.jobId, { source: "webhook_whatsapp" });
    });

    await recordInboundEventMetricSafe({
      tenantId,
      channel: "whatsapp",
      outcome: outOfOrder ? "out_of_order" : "accepted",
      reason: outOfOrder ? "older_than_conversation_cursor" : "queued_for_ai",
      deliveryClass: inbound.deliveryClass,
      attachmentCount: inbound.attachments.length,
    });

    return NextResponse.json({
      status: "ok",
      chatId,
      tenantId,
      phoneNumberId: channel.phoneNumberId,
      queueJobId: queue?.jobId || null,
      queueCreated: queue?.created || false,
      outOfOrder,
    });
    } catch (error) {
      if (!(error instanceof IntakeIdentityConflict)) throw error;
      return NextResponse.json(await holdIdentityConflict(eventRef, inbound, error,
        channel.channelScope === "personal" ? channel.ownerUserId || "unassigned" : null,
        "attempt" in claim ? claim.attempt : undefined));
    }
  } catch (error) {
    await markClaimFailed(eventRef);

    console.error("Erro no webhook WhatsApp:", error);
    return NextResponse.json({ error: "Erro" }, { status: 500 });
  }
}



async function markClaimFailed(ref: DocumentReference | null) {
  if (!ref) return;
  await adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || ["processed", "processed_out_of_order", "processed_opt_out", "identity_review"].includes(String(snap.data()?.status))) return;
    tx.set(ref, { status: "failed", lastError: "INBOUND_ADMISSION_FAILED", failedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

// Every server-derived fragment is verified against the ORIGINAL signed bytes.
// No caller-controlled header can select this internal path or bypass authentication.
export async function POST(req: Request) {
  const raw = await req.text();
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "JSON invalido." }, { status: 400 }); }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Payload invalido." }, { status: 400 });
  if (req.headers.get("x-altum-whatsapp-channel-id") || body.channelId || !Array.isArray(body.entry)) return processOneWebhook(req, raw, body);
  const fragments: Record<string, unknown>[] = [];
  for (const entry of body.entry) {
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      const value = change?.value;
      if (!value || typeof value !== "object") continue;
      const messages = Array.isArray(value.messages) ? value.messages : [];
      // Statuses are processed once per change, independently from the message count.
      if (Array.isArray(value.statuses) && value.statuses.length) fragments.push({ ...body, entry: [{ ...entry, changes: [{ ...change, value: { ...value, messages: [] } }] }] });
      for (const message of messages) fragments.push({ ...body, entry: [{ ...entry, changes: [{ ...change, value: { ...value, messages: [message], statuses: [] } }] }] });
      if (!messages.length && !value.statuses?.length) fragments.push({ ...body, entry: [{ ...entry, changes: [change] }] });
    }
  }
  if (!fragments.length) return processOneWebhook(req, raw, body);
  // Authenticate all managed origins before the first business write, including mixed-tenant envelopes.
  for (const fragment of fragments) {
    const phoneId = extractWebhookPhoneNumberId(fragment);
    const channel = phoneId ? await getWhatsAppChannelByPhoneNumberId(phoneId) : null;
    if (!channel) continue;
    const secret = channel.appSecret || getMetaEnv().appSecret;
    if (!secret) return NextResponse.json({ error: "Canal sem segredo de assinatura configurado." }, { status: 503 });
    if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), secret)) return NextResponse.json({ error: "Assinatura invalida." }, { status: 401 });
  }
  const results = [];
  for (const fragment of fragments) {
    const response = await processOneWebhook(req, raw, fragment);
    if (fragments.length === 1) return response;
    results.push({ httpStatus: response.status, ...await response.json() });
  }
  const incomplete = results.some(result => result.httpStatus >= 400);
  return NextResponse.json({ status: incomplete ? "retry_required" : "ok_batch", processedItems: results.length, results }, { status: incomplete ? 503 : 200 });
}
