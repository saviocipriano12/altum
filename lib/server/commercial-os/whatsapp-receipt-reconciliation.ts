import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelForTenant } from "@/app/lib/server/whatsapp-channel";
import { EvolutionMessagingProvider } from "@/lib/server/messaging/evolution-provider";
import { isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import { directWhatsAppAddress, evolutionLidForPhone } from "@/lib/server/messaging/whatsapp-address";
import { whatsappDeliveryStateRef } from "@/lib/server/whatsapp-delivery-status";
import { getCommercialAction, recordCommercialActionReceipt } from "./action-store";
import { getCommercialCase } from "./case-store";
import { enqueueCommercialRepair, resolveCommercialRepair } from "./repair-queue";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Reads a persisted channel receipt; an arbitrary action or message field is never enough to claim delivery. */
export async function reconcileCommercialWhatsAppReceipt(input: {
  tenantId: string; caseId: string; actionId: string;
}, options: { checkEvolution?: boolean } = {}): Promise<"recorded" | "duplicate" | "pending"> {
  const action = await getCommercialAction(input);
  if (!action || !["send_text", "send_media"].includes(action.kind) || !action.providerReference || !action.providerChannelId ||
      !action.providerPhoneNumberId || !["accepted", "delivered", "rejected"].includes(action.status)) {
    return "pending";
  }
  const currentCase = await getCommercialCase(input);
  const chatId = String((currentCase as { primaryChatId?: string } | null)?.primaryChatId || "");
  if (!chatId) throw new Error("receipt_case_has_no_conversation");
  const messageId = digest(action.tenantId, action.caseId, action.actionId, "outbound");
  const [messageSnapshot, stateSnapshot] = await Promise.all([
    adminDb.collection("messages").doc(messageId).get(),
    whatsappDeliveryStateRef(action.tenantId, action.providerPhoneNumberId, action.providerReference).get(),
  ]);
  const message = messageSnapshot.data(), state = stateSnapshot.data();
  if (!message || message.tenantId !== action.tenantId || message.chatId !== chatId ||
      message.source !== "commercial_os" || message.commercialCaseId !== action.caseId ||
      message.commercialActionId !== action.actionId || message.metaMessageId !== action.providerReference ||
      message.channelId !== action.providerChannelId || message.channelPhoneNumberId !== action.providerPhoneNumberId) {
    throw new Error("receipt_message_binding_mismatch");
  }
  if (!state) {
    if (!options.checkEvolution && action.status === "accepted") {
      await enqueueCommercialRepair({ ...input, kind: "whatsapp_receipt", reason: "whatsapp_final_receipt_pending" });
    }
    return "pending";
  }
  if (state.recordType !== "state" || state.tenantId !== action.tenantId ||
      state.phoneNumberId !== action.providerPhoneNumberId || state.metaMessageId !== action.providerReference ||
      state.localMessageId !== messageId || state.chatId !== chatId) {
    throw new Error("receipt_provider_binding_mismatch");
  }
  const status = String(state.deliveryStatus || state.status || "").toLowerCase();
  if (!["delivered", "read", "failed"].includes(status)) {
    if (!options.checkEvolution && action.status === "accepted") {
      await enqueueCommercialRepair({ ...input, kind: "whatsapp_receipt", reason: "whatsapp_final_receipt_pending" });
    }
    return "pending";
  }
  const outcome = status === "failed" ? "rejected" : "delivered";
  if (action.status !== "accepted" && action.status !== outcome && !(action.status === "rejected" && outcome === "delivered")) {
    throw new Error("receipt_action_state_conflict");
  }
  const recipient = String(state.deliveryRecipientId || "");
  const address = directWhatsAppAddress(state.deliveryRecipientJid);
  const evidenceKey = digest(action.providerReference, status, recipient, String(state.deliveryRecipientJid || ""));
  if (action.status === outcome && message.commercialDeliveryVerified === true &&
      message.commercialDeliveryEvidenceKey === evidenceKey) return "duplicate";
  if (!options.checkEvolution) {
    await enqueueCommercialRepair({ ...input, kind: "whatsapp_receipt", reason: "whatsapp_recipient_verification_pending",
      receiptEvidenceKey: evidenceKey });
  }
  if (state.deliveryRecipientJid && (!address || address.id !== recipient) ||
      address?.kind === "phone" && recipient !== action.targetId) throw new Error("receipt_recipient_mismatch");
  let recipientVerification: "phone" | "evolution_lid" | "provider_reference" = recipient ? "phone" : "provider_reference";
  if (address?.kind === "lid" || recipient && recipient !== action.targetId) {
    if (!options.checkEvolution) return "pending";
    const channel = await getWhatsAppChannelForTenant(action.tenantId, {
      channelId: action.providerChannelId, phoneNumberId: action.providerPhoneNumberId,
    });
    if (!channel || channel.tenantId !== action.tenantId || channel.id !== action.providerChannelId ||
        channel.phoneNumberId !== action.providerPhoneNumberId || !isEvolutionWhatsAppProvider(channel.provider)) {
      throw new Error("receipt_recipient_channel_unavailable");
    }
    const key = await new EvolutionMessagingProvider(channel).findOutgoingMessageKey(action.providerReference)
      .catch(() => { throw new Error("evolution_receipt_lookup_unavailable"); });
    if (evolutionLidForPhone(key, action.targetId) !== recipient) {
      throw new Error("evolution_receipt_recipient_unverified");
    }
    recipientVerification = "evolution_lid";
  }
  if (!stateSnapshot.updateTime) return "pending";
  const receiptId = `whatsapp-${status}-${digest(action.providerReference)}`;
  const receipt = await recordCommercialActionReceipt({ ...input, receiptId, status: outcome,
    provider: "whatsapp_delivery_status", providerReference: action.providerReference,
    channelId: action.providerChannelId, phoneNumberId: action.providerPhoneNumberId,
    whatsappProjection: { messageId, stateUpdateTime: stateSnapshot.updateTime, evidenceKey, recipientVerification } });
  if (!options.checkEvolution) await resolveCommercialRepair({ ...input, kind: "whatsapp_receipt", receiptEvidenceKey: evidenceKey });
  return receipt.status;
}
