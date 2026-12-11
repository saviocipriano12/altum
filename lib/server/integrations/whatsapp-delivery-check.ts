import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { Timestamp, type DocumentSnapshot, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhone } from "@/app/lib/server/phone";
import { isOfficialWhatsAppProvider } from "@/app/lib/server/whatsapp-channel";
import { commercialRecordId } from "@/lib/client-commercial-navigation";
import { canAccessAssignedCommercialRecord } from "@/lib/server/commercial-access";
import { observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";
import type { TenantMembership } from "@/lib/server/tenant";
import { whatsappDeliveryStateRef } from "@/lib/server/whatsapp-delivery-status";
import { readWhatsAppWebhookClaim } from "@/lib/server/messaging/whatsapp-webhook-claim";
import { projectTenantChannelReadiness } from "./channel-readiness";

export class WhatsAppDeliveryCheckError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export const whatsappDeliveryCheckRef = (tenantId: string, channelId: string) => adminDb.collection("tenant_channel_delivery_checks")
  .doc(createHash("sha256").update(JSON.stringify([tenantId, channelId])).digest("hex"));

export function whatsappDeliveryCheckChannel(snapshot: DocumentSnapshot) {
  const row = snapshot.data();
  if (!row || row.type !== "whatsapp" || row.channelScope === "personal" || !isOfficialWhatsAppProvider(row.provider)) return null;
  const phoneNumberId = commercialRecordId(row.phoneNumberId);
  const { inboundReady, outboundReady } = projectTenantChannelReadiness(row, { metaWebhookConfigured: false });
  if (!phoneNumberId || !inboundReady || !outboundReady) return null;
  const generation = observationSnapshotVersion(snapshot.createTime);
  const version = createHash("sha256").update(JSON.stringify([
    generation, phoneNumberId, row.provider, row.accessToken, row.appSecret, row.verifyToken, row.metadata?.appSecret,
    row.metadata?.verifyToken, row.metadata?.webhookVerifyToken,
  ])).digest("hex");
  return { phoneNumberId, generation, version };
}

type CheckContext = { tenantId: string; channelId: string; userId: string; membership: TenantMembership };
type CheckStage = "waiting_inbound" | "waiting_reply" | "waiting_delivery" | "delivery_failed" | "verified";
type Stored = FirebaseFirestore.DocumentData;
const millis = (value: unknown) => value instanceof Timestamp ? value.toMillis() : 0;

function validChat(snapshot: DocumentSnapshot, context: CheckContext, phoneNumberId: string) {
  const chat = snapshot.data();
  return chat && chat.tenantId === context.tenantId && chat.channel === "whatsapp" && chat.channelId === context.channelId &&
    chat.channelPhoneNumberId === phoneNumberId && !chat.deletedAt && chat.status !== "merged" &&
    chat.isGroup !== true && chat.channelScope !== "personal" &&
    canAccessAssignedCommercialRecord(context.membership, context.userId, chat);
}

function view(row: Stored | undefined, version: string, chatId?: string | null) {
  const verifiedAt = row?.verifiedVersion === version && millis(row.verifiedAt)
    ? new Date(millis(row.verifiedAt)).toISOString() : null;
  const active = row && row.version === version && typeof row.code === "string";
  if (!active) return { stage: "not_started", verifiedAt };
  const expired = row.stage !== "verified" && millis(row.expiresAt) <= Date.now();
  if (expired) return { stage: "expired", verifiedAt };
  return { stage: row.stage as CheckStage, code: row.code, responseText: "OK " + row.code,
    expiresAt: new Date(millis(row.expiresAt)).toISOString(), verifiedAt, chatId: chatId || null };
}

async function findIncoming(tx: Transaction, context: CheckContext, row: Stored, channel: NonNullable<ReturnType<typeof whatsappDeliveryCheckChannel>>) {
  const collection = adminDb.collection("messages"), acceptedId = commercialRecordId(row.incomingMessageId);
  const messages = acceptedId ? [await tx.get(collection.doc(acceptedId))]
    : (await tx.get(collection.where("tenantId", "==", context.tenantId).where("channelId", "==", context.channelId)
      .where("sender", "==", "client").where("text", "==", row.code).limit(12))).docs;
  for (const message of messages) {
    const data = message.data();
    if (!data || data.tenantId !== context.tenantId || data.channelId !== context.channelId || data.sender !== "client" || data.text !== row.code) continue;
    const chatId = commercialRecordId(data.chatId);
    const eventKey = commercialRecordId(data.inboundEventKey);
    if (!chatId || (acceptedId && row.chatId !== chatId) || !eventKey || data.source !== "whatsapp_webhook" || data.channelPhoneNumberId !== channel.phoneNumberId ||
        data.type !== "text" || data.deletedAt || millis(message.createTime) < millis(row.startedAt)) continue;
    const claim = await readWhatsAppWebhookClaim({
      tenantId: context.tenantId, phoneNumberId: channel.phoneNumberId, inboundEventKey: eventKey,
    }, { tx });
    const admissionId = commercialRecordId(claim.data?.admissionId);
    if (!admissionId || claim.data?.messageDocId !== message.id || claim.data?.chatId !== chatId) continue;
    const [admission, chat] = await Promise.all([
      tx.get(adminDb.collection("inbound_admissions_internal").doc(admissionId)),
      tx.get(adminDb.collection("chats").doc(chatId)),
    ]);
    if (admission.get("tenantId") === context.tenantId && admission.get("channelId") === context.channelId &&
        admission.get("channelSource") === "tenant_channel" && admission.get("chatId") === chatId &&
        admission.get("messageId") === message.id && admission.get("eventKey") === eventKey &&
        admission.get("sourceIdentity.createdKey") === channel.generation && admission.get("isGroup") === false &&
        validChat(chat, context, channel.phoneNumberId)) return { message, chat };
  }
  return null;
}

async function replyStage(tx: Transaction, context: CheckContext, row: Stored, incoming: NonNullable<Awaited<ReturnType<typeof findIncoming>>>,
  phoneNumberId: string): Promise<CheckStage> {
  const { chat, message: first } = incoming;
  const replies = await tx.get(adminDb.collection("messages").where("tenantId", "==", context.tenantId)
    .where("chatId", "==", chat.id).where("sender", "==", "agent").where("text", "==", "OK " + row.code).limit(12));
  let waiting = false, failed = false;
  for (const reply of replies.docs) {
    const data = reply.data();
    const jobId = commercialRecordId(data.outboundJobId);
    if (!jobId || data.channel !== "whatsapp" || data.type !== "text" || data.deletedAt ||
        data.aiGenerated || data.automationGenerated || millis(reply.createTime) <= millis(first.createTime)) continue;
    const job = await tx.get(adminDb.collection("chat_outbound_jobs").doc(jobId));
    if (job.get("tenantId") !== context.tenantId || job.get("chatId") !== chat.id || job.get("messageId") !== reply.id ||
        job.get("kind") !== "text" || job.get("origin") === "ai" || job.get("origin") === "automation") continue;
    if (["dead_letter", "cancelled"].includes(job.get("status")) || data.deliveryStatus === "failed") {
      failed = true;
      continue;
    }
    waiting = true;
    const metaMessageId = typeof data.metaMessageId === "string" && data.metaMessageId.length <= 512 ? data.metaMessageId : null;
    if (!metaMessageId || data.channelPhoneNumberId !== phoneNumberId) continue;
    const receipt = await tx.get(whatsappDeliveryStateRef(context.tenantId, phoneNumberId, metaMessageId));
    const recipient = normalizePhone(String(receipt.get("deliveryRecipientId") || ""));
    if (receipt.get("tenantId") === context.tenantId && receipt.get("phoneNumberId") === phoneNumberId &&
        receipt.get("metaMessageId") === metaMessageId && receipt.get("localMessageId") === reply.id && receipt.get("chatId") === chat.id &&
        recipient && recipient === normalizePhone(String(chat.get("contactPhone") || "")) &&
        ["delivered", "read"].includes(receipt.get("deliveryStatus"))) return "verified";
  }
  return waiting ? "waiting_delivery" : failed ? "delivery_failed" : "waiting_reply";
}

export async function whatsappDeliveryCheck(context: CheckContext, action: "read" | "start" | "check") {
  const { tenantId, channelId, userId } = context;
  return adminDb.runTransaction(async tx => {
    const ref = whatsappDeliveryCheckRef(tenantId, channelId);
    const [channelSnapshot, checkSnapshot] = await Promise.all([
      tx.get(adminDb.collection("tenant_channels").doc(channelId)), tx.get(ref),
    ]);
    const row = checkSnapshot.data();
    if (!channelSnapshot.exists || channelSnapshot.get("tenantId") !== tenantId ||
        (row && (row.tenantId !== tenantId || row.channelId !== channelId))) throw new WhatsAppDeliveryCheckError("Número não encontrado nesta empresa.", 404);
    const channel = whatsappDeliveryCheckChannel(channelSnapshot);
    if (!channel) throw new WhatsAppDeliveryCheckError("Confira a entrada e o envio do número oficial compartilhado antes de iniciar o teste.");
    const projection = view(row, channel.version);
    if (action === "start") {
      if (projection.stage !== "not_started" && projection.stage !== "expired" && projection.stage !== "verified") {
        return projection;
      }
      const startedAt = Timestamp.now();
      const started = { tenantId, channelId, version: channel.version, startedAt,
        expiresAt: Timestamp.fromMillis(startedAt.toMillis() + 60 * 60_000), startedBy: userId,
        code: "CYPR-" + randomBytes(5).toString("hex").toUpperCase(), stage: "waiting_inbound", chatId: null, incomingMessageId: null };
      tx.set(ref, started, { merge: true });
      return view({ ...row, ...started }, channel.version);
    }
    if (!row || projection.stage === "not_started" || projection.stage === "expired") return projection;
    const recordedChatId = commercialRecordId(row.chatId);
    if (action === "read" || projection.stage === "verified") {
      const chat = recordedChatId ? await tx.get(adminDb.collection("chats").doc(recordedChatId)) : null;
      return view(row, channel.version, chat && validChat(chat, context, channel.phoneNumberId) ? chat.id : null);
    }
    const incoming = await findIncoming(tx, context, row, channel);
    const stage = incoming ? await replyStage(tx, context, row, incoming, channel.phoneNumberId) : "waiting_inbound";
    const result = { stage, ...(incoming ? { chatId: incoming.chat.id, incomingMessageId: incoming.message.id } : {}),
      ...(stage === "verified" ? { verifiedAt: Timestamp.now(), verifiedVersion: channel.version } : {}) };
    tx.update(ref, result);
    return view({ ...row, ...result }, channel.version, incoming?.chat.id || null);
  });
}
