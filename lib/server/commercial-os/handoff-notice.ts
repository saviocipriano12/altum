import { createHash } from "node:crypto";
import { FieldValue, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getWhatsAppChannelForTenant, type WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { normalizePhone } from "@/app/lib/server/phone";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { getWhatsAppMessagingProvider, isEvolutionWhatsAppProvider } from "@/lib/server/messaging/registry";
import { EvolutionMessagingProvider } from "@/lib/server/messaging/evolution-provider";
import { directWhatsAppAddress, evolutionLidForPhone } from "@/lib/server/messaging/whatsapp-address";
import type { MessagingResult } from "@/lib/server/messaging/types";
import type { EvolutionInbound } from "@/lib/server/messaging/evolution-webhook";
import { assertWhatsAppDeliveryStateScope, whatsappDeliveryStateRef, whatsAppEventFromState,
  type ParsedWhatsAppStatusEvent } from "@/lib/server/whatsapp-delivery-status";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution } from "./activation-readiness";
import { operatingPlanRefs } from "./operating-plan";
import { currentHandoffQuestion, currentHandoffReason, readCurrentHandoffSources, readHandoffChatAuthority } from "./handoff-evidence";
import type { CommercialHandoffPacket } from "./handoff-packet";
import { handoffDestinationRef, isHandoffResponder, isHandoffWhatsAppChannel, readHandoffDestination } from "./handoff-destination";

export const handoffNoticeCollection = "commercial_os_handoff_notices_v1";
type NoticeStatus = "pending" | "dispatching" | "accepted" | "delivered" | "failed" | "uncertain" | "unconfirmed" | "cancelled";
type NoticeScope = { tenantId: string; caseId: string; transferId: string };
const receiptWindowMs = 15 * 60_000;
const receiptCheckIntervalMs = 2 * 60_000;

function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function refFor(scope: NoticeScope, db: Firestore) {
  return db.collection(handoffNoticeCollection).doc(digest(scope.tenantId, scope.caseId, scope.transferId));
}

/** The transfer transaction prepares the notice without calling the provider. */
export async function prepareCommercialHandoffNotice(scope: NoticeScope & { chatId: string; userId: string;
  plan: { versionId: string; revision: number } }, tx: Transaction, db: Firestore) {
  const { revision, destination } = readHandoffDestination(
    (await tx.get(handoffDestinationRef(scope.tenantId, db))).data(), scope.tenantId);
  if (!destination || destination.userId !== scope.userId) return null;
  const activation = (await tx.get(commercialOsActivationRefs(db, scope.tenantId).headRef)).data();
  const certified = activation?.tenantId === scope.tenantId && activation.status === "active" &&
    activation.planVersionId === scope.plan.versionId && activation.planRevision === scope.plan.revision &&
    typeof activation.certificateId === "string";
  return { ref: refFor(scope, db), data: { tenantId: scope.tenantId, chatId: scope.chatId, caseId: scope.caseId,
    transferId: scope.transferId, userId: scope.userId, destinationRevision: revision,
    channelId: destination.channelId, recipientPhone: destination.phone,
    activationCertificateId: certified ? activation.certificateId : null,
    status: certified ? "pending" : "cancelled",
    ...(certified ? { dueAtMs: Date.now() } : { outcome: "activation_changed" }),
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } };
}

function conversationLink(job: DocumentData, noticeId: string) {
  const base = process.env.ALTUM_PUBLIC_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://cyprian.company";
  const url = new URL("/cliente/painel/inbox", base);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("invalid_handoff_public_url");
  url.searchParams.set("tenantId", job.tenantId);
  url.searchParams.set("chatId", job.chatId);
  url.searchParams.set("handoff", noticeId);
  return url.toString();
}

function state(status: NoticeStatus, outcome: string, dueAtMs?: number) {
  return { status, outcome, dueAtMs: dueAtMs ?? FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() };
}

function checked(snapshot: FirebaseFirestore.DocumentSnapshot) {
  const data = snapshot.data();
  if (!data || typeof data.tenantId !== "string" || typeof data.caseId !== "string" ||
      typeof data.transferId !== "string" || digest(data.tenantId, data.caseId, data.transferId) !== snapshot.id) {
    throw new Error("invalid_handoff_notice_scope");
  }
  return data;
}

type NoticeDependencies = {
  resolveChannel?: typeof getWhatsAppChannelForTenant;
  send?: (channel: WhatsAppChannelConfig, message: { to: string; text: string }) => Promise<MessagingResult>;
  now?: () => number;
};

function providerFingerprint(channel: WhatsAppChannelConfig) {
  return digest(channel.tenantId, channel.id, channel.phoneNumberId,
    (channel.gatewayEndpoint || "").trim().replace(/\/+$/, ""), (channel.sessionId || channel.id).trim());
}

async function claimNotice(ref: FirebaseFirestore.DocumentReference, channel: WhatsAppChannelConfig | null, nowMs: number, db: Firestore) {
  return db.runTransaction(async (tx) => {
    const job = checked(await tx.get(ref));
    if (job.status !== "pending") return null;
    const { tenantId, caseId, chatId, transferId, userId } = job;
    const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
    const [active, plan, settings, target, caseSnap, chatSnap, packetSnap, channelSnap, members, user] = await Promise.all([
      tx.get(commercialOsActivationRefs(db, tenantId).headRef), tx.get(operatingPlanRefs(db, tenantId).headRef),
      tx.get(db.collection("tenant_settings").doc(tenantId)), tx.get(handoffDestinationRef(tenantId, db)), tx.get(caseRef),
      tx.get(db.collection("chats").doc(chatId)), tx.get(caseRef.collection("handoffs").doc(digest(transferId))),
      tx.get(db.collection("tenant_channels").doc(job.channelId)),
      tx.get(db.collection("tenant_users").where("tenantId", "==", tenantId).where("userId", "==", userId).limit(1)),
      tx.get(db.collection("users").doc(userId)),
    ]);
    const current = caseSnap.data(), chat = chatSnap.data(), packet = packetSnap.data(), storedChannel = channelSnap.data();
    const { revision, destination } = readHandoffDestination(target.data(), tenantId);
    if (active.data()?.tenantId !== tenantId || active.data()?.certificateId !== job.activationCertificateId ||
        !isCertifiedCommercialOsExecution({ settings: settings.data(), planHead: plan.data(), activation: active.data() }) ||
        revision !== job.destinationRevision || !destination || destination.userId !== userId || destination.phone !== job.recipientPhone ||
        destination.channelId !== job.channelId || !current || current.tenantId !== tenantId || current.caseId !== caseId ||
        current.primaryChatId !== chatId || current.routeActive !== true || current.lastHandoffTransferId !== transferId ||
        current.owner?.kind !== "human" || current.owner.id !== userId || !chat || chat.tenantId !== tenantId ||
        resolveCommercialAssigneeId(chat) !== userId || ["resolved", "archived"].includes(chat.status) ||
        !isHandoffResponder(members.docs[0]?.data(), tenantId, userId) || user.get("status") === "blocked") {
      tx.update(ref, state("cancelled", "authority_changed"));
      return null;
    }
    const origin = await readHandoffChatAuthority(tx, db, tenantId, chat, channelSnap);
    if (!origin || origin.channelScope === "personal" && origin.channelOwnerUserId !== userId) {
      tx.update(ref, state("cancelled", "authority_changed"));
      return null;
    }
    const customerPhone = normalizePhone(typeof chat.contactPhone === "string" ? chat.contactPhone : "");
    if (!packet || packet.tenantId !== tenantId || packet.caseId !== caseId || packet.transferId !== transferId ||
        packet.to?.kind !== "human" || packet.to.id !== userId || !packet.handoffPacketHash ||
        customerPhone && customerPhone === destination.phone ||
        chat.channel === "whatsapp" && !customerPhone) {
      tx.update(ref, state("failed", "destination_unverified"));
      return null;
    }
    if (!channel || channel.id !== job.channelId || channel.tenantId !== tenantId ||
        channel.source !== "tenant_channel" || !isEvolutionWhatsAppProvider(channel.provider) ||
        !isHandoffWhatsAppChannel(storedChannel, tenantId) || storedChannel?.connectionStatus !== "ready" ||
        !channel.phoneNumberId || normalizePhone(channel.phoneNumber) === destination.phone) {
      tx.update(ref, state("failed", "channel_unavailable"));
      return null;
    }
    let link: string;
    try { link = conversationLink(job, ref.id); }
    catch {
      tx.update(ref, state("failed", "public_url_unavailable"));
      return null;
    }
    const name = String(chat.contactName || "Cliente").replace(/[\r\n]+/g, " ").slice(0, 140);
    const snapshot = packet as CommercialHandoffPacket;
    const sources = await readCurrentHandoffSources(tx, db, caseRef, { tenantId, caseId, chatId, caseVersion: current.version },
      [snapshot.latestCustomerRequest?.sourceId]);
    const question = currentHandoffQuestion(snapshot, sources);
    const text = [`A Altum transferiu o atendimento de ${name} para você.`,
      question ? `Mensagem do cliente:\n“${question.text}”` : "Confira o pedido do cliente na conversa.",
      `Motivo: ${String(currentHandoffReason(snapshot, question) || "Atendimento pela equipe").slice(0, 500)}`,
      `Abrir conversa: ${link}`].join("\n\n");
    tx.update(ref, { ...state("dispatching", "provider_attempt_started", nowMs + 90_000),
      dispatchAtMs: nowMs, phoneNumberId: channel.phoneNumberId, textHash: digest(text),
      providerFingerprint: providerFingerprint(channel) });
    return { to: destination.phone, text };
  });
}

async function bindNotice(ref: FirebaseFirestore.DocumentReference, externalId: string, db: Firestore) {
  if (!externalId || externalId.length > 240 || externalId.includes("/")) return false;
  return db.runTransaction(async (tx) => {
    const job = checked(await tx.get(ref));
    if (!["dispatching", "uncertain", "accepted", "unconfirmed", "delivered", "failed"].includes(job.status) ||
        !job.phoneNumberId || (job.externalMessageId && job.externalMessageId !== externalId)) return false;
    const receiptRef = whatsappDeliveryStateRef(job.tenantId, job.phoneNumberId, externalId, db);
    const receipt = (await tx.get(receiptRef)).data();
    assertWhatsAppDeliveryStateScope(receipt, job.tenantId, job.phoneNumberId, externalId);
    if (receipt?.localMessageId || receipt?.localCampaignDeliveryId ||
        receipt?.commercialHandoffNoticeId && receipt.commercialHandoffNoticeId !== ref.id) return false;
    if (!job.externalMessageId) {
      tx.update(ref, { ...state("accepted", "provider_accepted", job.dispatchAtMs + receiptCheckIntervalMs),
        externalMessageId: externalId });
      tx.set(receiptRef, { recordType: "state", tenantId: job.tenantId, phoneNumberId: job.phoneNumberId,
        metaMessageId: externalId, commercialHandoffNoticeId: ref.id }, { merge: true });
    }
    return true;
  });
}

function confirmsRecipient(event: ParsedWhatsAppStatusEvent | null, phone: string) {
  if (!event || event.recipientId !== phone) return false;
  if (!event.recipientJid) return true;
  const address = directWhatsAppAddress(event.recipientJid);
  return address?.kind === "phone" && address.id === phone;
}

function terminalLid(event: ParsedWhatsAppStatusEvent | null) {
  if (!event || event.status === "sent") return null;
  const address = directWhatsAppAddress(event.recipientJid);
  return address?.kind === "lid" && address.id === event.recipientId ? address.id : null;
}

/** The webhook saves the receipt and schedules an identity check in the same transaction. */
export async function prepareCommercialHandoffAliasCheck(input: { tenantId: string; noticeId: string;
  phoneNumberId: string; event: ParsedWhatsAppStatusEvent }, tx: Transaction, db: Firestore = adminDb) {
  const lid = terminalLid(input.event);
  if (!lid || !/^[a-f0-9]{64}$/.test(input.noticeId)) return;
  const ref = db.collection(handoffNoticeCollection).doc(input.noticeId);
  const snapshot = await tx.get(ref);
  if (!snapshot.exists) return;
  const job = checked(snapshot);
  if (job.tenantId !== input.tenantId || job.phoneNumberId !== input.phoneNumberId ||
      job.externalMessageId !== input.event.messageId || !job.providerFingerprint ||
      !["accepted", "failed", "unconfirmed"].includes(job.status)) return;
  const signature = digest(lid, input.event.status);
  const seen = Array.isArray(job.aliasEvidenceKeys) ? job.aliasEvidenceKeys : [];
  if (seen.includes(signature) || seen.length >= 12) return;
  const now = Date.now();
  return () => tx.update(ref, { aliasEvidenceKeys: [...seen, signature],
    aliasCheckUntilMs: Math.max(job.aliasCheckUntilMs || 0, now + receiptCheckIntervalMs),
    dueAtMs: Math.min(job.dueAtMs ?? now, now), updatedAt: FieldValue.serverTimestamp() });
}

type ReceiptProof = { ref: FirebaseFirestore.DocumentReference;
  alias?: { lid: string; phone: string; fingerprint: string } };

async function verifyNoticeHistory(job: DocumentData, resolve: typeof getWhatsAppChannelForTenant, db: Firestore): Promise<ReceiptProof | undefined> {
  const { tenantId, phoneNumberId, externalMessageId, recipientPhone, channelId } = job;
  const history = await db.collection("whatsapp_delivery_events").where("tenantId", "==", tenantId)
    .where("phoneNumberId", "==", phoneNumberId).where("metaMessageId", "==", externalMessageId).limit(50).get();
  const receipts = history.docs.filter((row) => row.get("recordType") === "event")
    .map((row) => ({ ref: row.ref, event: whatsAppEventFromState(row.data(), externalMessageId) }))
    .filter(({ event }) => event && event.status !== "sent");
  const direct = receipts.filter(({ event }) => confirmsRecipient(event, recipientPhone));
  const delivered = direct.find(({ event }) => event?.status === "delivered" || event?.status === "read");
  if (delivered) return { ref: delivered.ref };
  const aliases = receipts.filter(({ event }) => terminalLid(event));
  if (job.providerFingerprint && aliases.length) {
    try {
      const channel = await resolve(tenantId, { channelId, phoneNumberId, allowAgencyFallback: false });
      if (channel?.source === "tenant_channel" && isEvolutionWhatsAppProvider(channel.provider) &&
          providerFingerprint(channel) === job.providerFingerprint) {
        const lid = evolutionLidForPhone(await new EvolutionMessagingProvider(channel)
          .findOutgoingMessageKey(externalMessageId), recipientPhone);
        const matches = lid ? aliases.filter(({ event }) => terminalLid(event) === lid) : [];
        const match = matches.find(({ event }) => event?.status !== "failed") ?? (direct.length ? undefined : matches[0]);
        if (match && lid) return { ref: match.ref, alias: { lid, phone: recipientPhone, fingerprint: job.providerFingerprint } };
      }
    } catch {
      // The queue retries a read-only lookup within the receipt window.
    }
  }
  return direct.length ? { ref: direct[0].ref } : undefined;
}

export async function reconcileCommercialHandoffNotice(input: { tenantId: string; noticeId: string; nowMs?: number;
  receipt?: { phoneNumberId: string; event: ParsedWhatsAppStatusEvent } }, db: Firestore = adminDb,
  sweep?: { proof?: ReceiptProof }) {
  if (!/^[a-f0-9]{64}$/.test(input.noticeId)) return;
  const ref = db.collection(handoffNoticeCollection).doc(input.noticeId), nowMs = input.nowMs ?? Date.now();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const job = checked(snap);
    if (job.tenantId !== input.tenantId || !job.externalMessageId || !job.phoneNumberId || job.status === "delivered") return;
    const raw = (await tx.get(whatsappDeliveryStateRef(job.tenantId, job.phoneNumberId, job.externalMessageId, db))).data();
    assertWhatsAppDeliveryStateScope(raw, job.tenantId, job.phoneNumberId, job.externalMessageId);
    if (raw?.commercialHandoffNoticeId !== input.noticeId || raw.localMessageId || raw.localCampaignDeliveryId) return;
    const incoming = input.receipt;
    const verifiedEvent = incoming && incoming.phoneNumberId === job.phoneNumberId &&
      incoming.event.messageId === job.externalMessageId && confirmsRecipient(incoming.event, job.recipientPhone)
      ? incoming.event : null;
    const summary = whatsAppEventFromState(raw, job.externalMessageId);
    let historicalEvent: ParsedWhatsAppStatusEvent | null = null;
    const proof = sweep?.proof;
    if (proof) {
      const evidence = (await tx.get(proof.ref)).data();
      if (evidence?.recordType === "event" && evidence.tenantId === job.tenantId &&
          evidence.phoneNumberId === job.phoneNumberId && evidence.metaMessageId === job.externalMessageId) {
        const candidate = whatsAppEventFromState(evidence, job.externalMessageId);
        if (proof.alias ? proof.alias.fingerprint === job.providerFingerprint && proof.alias.phone === job.recipientPhone &&
          terminalLid(candidate) === proof.alias.lid
          : confirmsRecipient(candidate, job.recipientPhone)) historicalEvent = candidate;
      }
    }
    const trusted = [verifiedEvent, historicalEvent, confirmsRecipient(summary, job.recipientPhone) ? summary : null];
    const event = trusted.find((item) => item?.status === "read") ?? trusted.find((item) => item?.status === "delivered");
    if (event) {
      const aliasProof = event === historicalEvent ? proof?.alias : undefined;
      tx.update(ref, { ...state("delivered", event.status),
        deliveredAt: event.timestampMs ? new Date(event.timestampMs) : FieldValue.serverTimestamp(),
        recipientVerification: aliasProof ? "evolution_lid" : "phone",
        ...(aliasProof && proof ? { receiptEvidenceId: proof.ref.id } : {}) });
      return;
    }
    const deadline = Math.max(job.dispatchAtMs + receiptWindowMs, job.aliasCheckUntilMs || 0);
    const retryAt = deadline > nowMs ? Math.min(deadline, nowMs + receiptCheckIntervalMs) : undefined;
    if (trusted.some((item) => item?.status === "failed")) {
      tx.update(ref, state("failed", "provider_rejected_delivery", sweep ? retryAt : job.dueAtMs));
    } else if (sweep && job.dueAtMs <= nowMs) {
      if (retryAt) tx.update(ref, { dueAtMs: retryAt });
      else if (job.status === "accepted") tx.update(ref, state("unconfirmed", "receipt_unverified"));
      else tx.update(ref, { dueAtMs: FieldValue.delete() });
    }
  });
}

/** Recognizes the provider's own-device echo, before it can become a customer Inbox message. */
export async function captureCommercialHandoffEcho(channel: WhatsAppChannelConfig, event: EvolutionInbound, db: Firestore = adminDb) {
  const id = event.fromMe && !event.isGroup && event.messageType === "text"
    ? event.text.match(/[?&]handoff=([a-f0-9]{64})$/)?.[1] : undefined;
  if (!id) return false;
  const ref = db.collection(handoffNoticeCollection).doc(id), snap = await ref.get();
  if (!snap.exists) return false;
  const job = checked(snap);
  if (job.tenantId !== channel.tenantId || job.channelId !== channel.id ||
      job.phoneNumberId !== channel.phoneNumberId || job.recipientPhone !== event.from ||
      job.textHash !== digest(event.text)) return false;
  if (!await bindNotice(ref, event.messageId, db)) return false;
  await reconcileCommercialHandoffNotice({ tenantId: channel.tenantId, noticeId: id }, db);
  return true;
}

export async function getCommercialHandoffNoticeStatus(scope: NoticeScope, db: Firestore = adminDb) {
  const snap = await refFor(scope, db).get();
  return snap.exists ? checked(snap).status as NoticeStatus : null;
}

export async function runCommercialHandoffNoticePass(limit = 10, dependencies: NoticeDependencies = {}, db: Firestore = adminDb) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error("invalid_handoff_notice_limit");
  const now = dependencies.now ?? Date.now;
  const pending = await db.collection(handoffNoticeCollection).where("dueAtMs", "<=", now()).orderBy("dueAtMs").limit(limit).get();
  const resolve = dependencies.resolveChannel ?? getWhatsAppChannelForTenant;
  let attempts = 0;
  for (const snapshot of pending.docs) {
    const ref = snapshot.ref;
    try {
      const job = checked(snapshot);
      if (["accepted", "failed", "unconfirmed"].includes(job.status) && job.externalMessageId && job.phoneNumberId) {
        const proof = await verifyNoticeHistory(job, resolve, db);
        await reconcileCommercialHandoffNotice({ tenantId: job.tenantId, noticeId: ref.id, nowMs: now() }, db, { proof });
      } else if (job.status === "dispatching") {
        await db.runTransaction(async (tx) => {
          const current = checked(await tx.get(ref));
          if (current.status === "dispatching" && current.dueAtMs <= now()) tx.update(ref, state("uncertain", "provider_unconfirmed"));
        });
      } else if (job.status === "pending") {
        const channel = await resolve(job.tenantId, { channelId: job.channelId, allowAgencyFallback: false });
        const message = await claimNotice(ref, channel, now(), db);
        if (!message || !channel) continue;
        attempts++;
        try {
          const result = dependencies.send ? await dependencies.send(channel, message)
            : await getWhatsAppMessagingProvider(channel).sendText(message);
          if (result.provider !== "evolution" || !result.externalMessageId || !await bindNotice(ref, result.externalMessageId, db)) {
            throw new Error("handoff_notice_accepted_unverified");
          }
          await reconcileCommercialHandoffNotice({ tenantId: job.tenantId, noticeId: ref.id, nowMs: now() }, db);
        } catch {
          await db.runTransaction(async (tx) => {
            const current = checked(await tx.get(ref));
            if (current.status === "dispatching") tx.update(ref, state("uncertain", "provider_unconfirmed"));
          });
        }
      }
    } catch {
      console.error("[commercial-os] handoff notice requires review", { noticeId: ref.id });
    }
  }
  return { scanned: pending.size, attempts };
}
