import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type DocumentReference, type DocumentData } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelById, getAgencyWhatsAppChannelFromEnv, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { runLeadAutomations } from "@/lib/server/automations";
import { enqueueIncomingMessageJob } from "@/lib/server/ai/queue";
import { isCommercialOsManaged } from "@/lib/server/commercial-os/activation-readiness";
import { buildInboundObservationJob } from "@/lib/server/commercial-os/observation-job";
import { commercialObservationEnabled } from "@/lib/server/commercial-os/shadow-ingest";
import { isEvolutionWhatsAppProvider } from "./registry";
import { appendCampaignPhoneOptOut } from "../whatsapp-campaign-opt-out";

const STORE = "inbound_admissions_internal";
const LEASE_MS = 60_000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const refFor = (receipt: DocumentReference) => adminDb.collection(STORE).doc(receipt.id);
const text = (value: unknown) => typeof value === "string" ? value : "";

// Only an opaque digest is persisted. Provider credentials and callback bodies are never copied.
function fingerprint(channel: WhatsAppChannelConfig, archiveOnly = false) {
  return hash(JSON.stringify([channel.id, channel.tenantId, channel.source, channel.provider,
    channel.phoneNumberId, channel.wabaId || "", channel.gatewayEndpoint || "", channel.sessionId || "",
    archiveOnly ? "" : channel.channelScope || "", archiveOnly ? "" : channel.ownerUserId || "", hash(channel.accessToken), hash(channel.appSecret || "")]));
}

async function sourceIdentity(channel: WhatsAppChannelConfig, archiveOnly = false) {
  const current = channel.source === "agency_env" ? getAgencyWhatsAppChannelFromEnv() : await getWhatsAppChannelById(channel.id);
  if (!current || fingerprint(current, archiveOnly) !== fingerprint(channel, archiveOnly)) throw new Error("INBOUND_ADMISSION_SOURCE_CHANGED");
  const snapshot = channel.source === "tenant_channel"
    ? await adminDb.collection("tenant_channels").doc(channel.id).get() : null;
  if (snapshot && (!snapshot.exists || snapshot.data()?.tenantId !== channel.tenantId)) throw new Error("INBOUND_ADMISSION_SOURCE_CHANGED");
  let generation = "";
  if (isEvolutionWhatsAppProvider(channel.provider)) {
    const binding = await adminDb.collection("evolution_webhook_bindings_internal").doc("channel_" + hash(channel.id)).get();
    if (binding.data()?.status !== "active" || binding.data()?.tenantId !== channel.tenantId) throw new Error("INBOUND_ADMISSION_SOURCE_CHANGED");
    generation = text(binding.data()?.generation);
    if (!generation) throw new Error("INBOUND_ADMISSION_SOURCE_CHANGED");
  }
  return { fingerprint: fingerprint(current), createdKey: snapshot?.createTime ? snapshot.createTime.seconds + ":" + snapshot.createTime.nanoseconds : "agency_env", generation };
}

type Admission = {
  protocolVersion: 1; tenantId: string; channelId: string; channelSource: WhatsAppChannelConfig["source"]; chatId: string; messageId: string;
  eventKey: string; receiptId: string; leadId: string | null; source: "whatsapp_gateway" | "whatsapp_webhook";
  outOfOrder: boolean; isGroup: boolean; sourceIdentity: Awaited<ReturnType<typeof sourceIdentity>>;
  phoneOptOutRecorded?: true;
};

export async function persistInboundMessageWithAdmission(input: {
  messageRef: DocumentReference; receiptRef: DocumentReference | null; channel: WhatsAppChannelConfig;
  message: DocumentData; leadId: string | null; outOfOrder: boolean; isGroup?: boolean; requireHumanReview?: boolean;
  senderPhone: string;
}) {
  if (!input.receiptRef) throw new Error("INBOUND_ADMISSION_RECEIPT_REQUIRED");
  const { message, channel, messageRef, receiptRef } = input;
  if (message.tenantId !== channel.tenantId || message.channelId !== channel.id || message.sender !== "client" || !text(message.chatId) || !text(message.inboundEventKey)) throw new Error("INBOUND_ADMISSION_IDENTITY_INVALID");
  const [chat, settings] = await adminDb.getAll(adminDb.collection("chats").doc(message.chatId),
    adminDb.collection("tenant_settings").doc(channel.tenantId));
  if (!chat.exists || chat.data()?.tenantId !== channel.tenantId || chat.data()?.channelId !== channel.id) throw new Error("INBOUND_ADMISSION_IDENTITY_INVALID");
  const admission: Admission = { protocolVersion: 1, tenantId: channel.tenantId, channelId: channel.id, channelSource: channel.source,
    chatId: message.chatId, messageId: messageRef.id, eventKey: message.inboundEventKey, receiptId: receiptRef.id,
    leadId: input.leadId || null, source: message.source, outOfOrder: input.outOfOrder, isGroup: input.isGroup === true,
    sourceIdentity: await sourceIdentity(channel, input.outOfOrder) };
  const batch = adminDb.batch();
  // One commit closes the crash window: no new message can exist without its durable handoff.
  // create() preserves the first accepted message instead of rewriting it during replay.
  batch.create(messageRef, message);
  const phoneOptOutRecorded = !admission.isGroup && isWhatsAppOptOutMessage(text(message.text))
    && appendCampaignPhoneOptOut(batch, { tenantId: channel.tenantId, phone: input.senderPhone, source: "whatsapp_keyword", sourceId: receiptRef.id });
  const observation = commercialObservationEnabled(settings.data())
    ? buildInboundObservationJob(messageRef, message, chat.createTime ?? null, settings.data(), input.requireHumanReview || input.isGroup)
    : undefined;
  if (observation) batch.create(observation.ref, observation.data);
  batch.create(refFor(receiptRef), { ...admission, ...(phoneOptOutRecorded ? { phoneOptOutRecorded: true } : {}),
    status: "pending", attempts: 0, availableAt: new Date(Date.now() + LEASE_MS),
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  batch.set(receiptRef, { admissionId: receiptRef.id, messageDocId: messageRef.id, chatId: message.chatId,
    updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const writes = await batch.commit();
  return { writeTime: writes[0].writeTime, observationRef: observation?.ref };
}

export function isWhatsAppOptOutMessage(value: string) {
  const normalized = value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return ["parar", "stop", "sair", "cancelar", "remover", "descadastrar"].includes(normalized) ||
    ["parar de receber", "pare de mandar", "nao quero receber", "nao mandar mensagem", "remova meu contato", "remover meu contato", "tirar meu contato", "cancelar inscricao"].some(phrase => normalized.includes(phrase));
}

class AdmissionScopeError extends Error {}
type QueueResult = Awaited<ReturnType<typeof import("@/lib/server/ai/queue").enqueueIncomingMessageJob>>;
type DispatchResult = { queue: QueueResult | null; outOfOrder: boolean; optOut: boolean };

export async function dispatchInboundAdmission(receiptRef: DocumentReference): Promise<DispatchResult | null> {
  const ref = refFor(receiptRef), token = randomUUID();
  const claimed = await adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data()!;
    if (data.status === "done") return { done: true, data };
    if (data.status === "reconciliation_required") throw new Error("INBOUND_ADMISSION_RECONCILIATION_REQUIRED");
    if (data.status === "processing" && data.availableAt?.toMillis() > Date.now()) throw new Error("INBOUND_ADMISSION_IN_PROGRESS");
    tx.update(ref, { status: "processing", token, availableAt: new Date(Date.now() + LEASE_MS), attempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    return { done: false, data };
  });
  if (!claimed) return null;
  const data = claimed.data as Admission & DocumentData;
  if (claimed.done) return { queue: data.queueResult || null, outOfOrder: data.effectiveOutOfOrder === true, optOut: data.optOut === true };

  const stillOwned = async () => {
    const snap = await ref.get();
    if (snap.data()?.token !== token || snap.data()?.status !== "processing" || snap.data()?.availableAt?.toMillis() <= Date.now()) throw new Error("INBOUND_ADMISSION_LEASE_LOST");
  };
  try {
    const channel = data.channelSource === "agency_env" ? getAgencyWhatsAppChannelFromEnv() : await getWhatsAppChannelById(data.channelId);
    if (data.protocolVersion !== 1 || data.receiptId !== receiptRef.id || !channel || channel.tenantId !== data.tenantId ||
      JSON.stringify(await sourceIdentity(channel)) !== JSON.stringify(data.sourceIdentity)) throw new AdmissionScopeError("INBOUND_ADMISSION_SOURCE_CHANGED");
    const [messageSnap, chatSnap, leadSnap] = await Promise.all([
      adminDb.collection("messages").doc(data.messageId).get(), adminDb.collection("chats").doc(data.chatId).get(),
      data.leadId ? adminDb.collection("leads").doc(data.leadId).get() : null,
    ]);
    const message = messageSnap.data(), chat = chatSnap.data();
    if (!message || !chat || message.tenantId !== data.tenantId || message.chatId !== data.chatId || message.channelId !== data.channelId ||
      message.inboundEventKey !== data.eventKey || message.sender !== "client" || chat.tenantId !== data.tenantId || chat.channelId !== data.channelId ||
      data.leadId && (!leadSnap?.exists || leadSnap.data()?.tenantId !== data.tenantId)) throw new AdmissionScopeError("INBOUND_ADMISSION_IDENTITY_INVALID");
    const outOfOrder = data.outOfOrder || Number(chat.lastInboundOccurredAtMs || 0) > Number(message.createdAt?.toMillis() || 0);
    const isOptOut = isWhatsAppOptOutMessage(text(message.text));
    const settings = await adminDb.collection("tenant_settings").doc(data.tenantId).get();
    const commercialManaged = isCommercialOsManaged(settings.data());
    let queue: QueueResult | null = null;
    await stillOwned();
    if (data.source === "whatsapp_webhook" && !outOfOrder) {
      const deliveries = await adminDb.collection("outbound_campaign_deliveries").where("chatId", "==", data.chatId).limit(20).get();
      const last = deliveries.docs.filter(doc => doc.data().tenantId === data.tenantId && !doc.data().respondedAt)
        .sort((a, b) => Number(b.data().sentAt?.seconds || b.data().createdAt?.seconds || 0) - Number(a.data().sentAt?.seconds || a.data().createdAt?.seconds || 0))[0];
      if (last) await last.ref.set({ respondedAt: FieldValue.serverTimestamp(), responseMessageId: data.messageId, responseText: text(message.text).slice(0, 500), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    if (isOptOut) {
      const patch = { whatsappOptOut: true, marketingOptOut: true, doNotContact: true, optOutReason: "whatsapp_keyword",
        optOutKeywordText: text(message.text).slice(0, 180), optOutAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() };
      const batch = adminDb.batch();
      if (!data.isGroup && data.phoneOptOutRecorded !== true) {
        appendCampaignPhoneOptOut(batch, { tenantId: data.tenantId, phone: text(chat.contactPhone), source: "whatsapp_keyword", sourceId: receiptRef.id });
      }
      batch.set(chatSnap.ref, { ...patch, aiPaused: true, aiPausedReason: "Contato pediu para parar mensagens no WhatsApp.", status: "open" }, { merge: true });
      if (data.leadId) {
        batch.set(leadSnap!.ref, { ...patch, tags: FieldValue.arrayUnion("whatsapp_opt_out") }, { merge: true });
        batch.set(adminDb.collection("lead_events").doc("whatsapp_optout_" + hash(ref.id)), { tenantId: data.tenantId, leadId: data.leadId,
          chatId: data.chatId, type: "whatsapp_opt_out", title: "Opt-out registrado pelo WhatsApp",
          detail: "Contato pediu para parar mensagens. IA e campanhas devem respeitar bloqueio.", createdAt: FieldValue.serverTimestamp(), actorId: "whatsapp_webhook", actorName: "WhatsApp Webhook" }, { merge: true });
      }
      await batch.commit();
    } else if (!outOfOrder && !data.isGroup && !commercialManaged) {
      if (data.leadId) await runLeadAutomations({ tenantId: data.tenantId, trigger: "message_received", sourceMessageId: data.messageId,
        leadId: data.leadId, chatId: data.chatId, channel: "whatsapp", messageText: text(message.text), actorId: data.source,
        actorName: data.source === "whatsapp_gateway" ? "WhatsApp Gateway" : "WhatsApp Webhook" });
      await stillOwned();
      queue = await enqueueIncomingMessageJob({ tenantId: data.tenantId, chatId: data.chatId, messageId: data.messageId, source: "webhook_whatsapp", dedupeKey: data.eventKey });
    }
    await adminDb.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (snap.data()?.token !== token || snap.data()?.status !== "processing") throw new Error("INBOUND_ADMISSION_LEASE_LOST");
      tx.update(ref, { status: "done", token: FieldValue.delete(), queueResult: queue, effectiveOutOfOrder: outOfOrder, optOut: isOptOut,
        completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      tx.set(receiptRef, { status: isOptOut ? "processed_opt_out" : outOfOrder ? "processed_out_of_order" : "processed", tenantId: data.tenantId,
        chatId: data.chatId, messageDocId: data.messageId, inboundEventKey: data.eventKey, queueJobId: queue?.jobId || null,
        queueStatus: queue?.status || (isOptOut ? "skipped_opt_out" : outOfOrder ? "skipped_out_of_order"
          : data.isGroup ? "skipped_group" : "skipped_commercial_os_managed"),
        processedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    return { queue, outOfOrder, optOut: isOptOut };
  } catch (error) {
    await adminDb.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (snap.data()?.token !== token || snap.data()?.status !== "processing") return;
      tx.update(ref, { status: error instanceof AdmissionScopeError ? "reconciliation_required" : "pending", token: FieldValue.delete(),
        lastErrorCode: error instanceof AdmissionScopeError ? error.message : "INBOUND_ADMISSION_DISPATCH_FAILED",
        availableAt: new Date(), updatedAt: FieldValue.serverTimestamp() });
    });
    throw error;
  }
}

export async function recoverInboundAdmissions(limit = 20) {
  const candidates = await adminDb.collection(STORE).where("status", "in", ["pending", "processing"])
    .where("availableAt", "<=", new Date()).orderBy("availableAt", "asc").limit(Math.min(100, Math.max(1, limit))).get();
  const result = { recovered: 0, failed: 0 };
  for (const candidate of candidates.docs) {
    try { if (await dispatchInboundAdmission(adminDb.collection("whatsapp_webhook_events").doc(candidate.id))) result.recovered += 1; }
    catch { result.failed += 1; }
  }
  return result;
}
