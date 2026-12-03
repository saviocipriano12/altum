import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentReference, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { commercialObservationEnabled, observePersistedInboundMessage, observePersistedOutboundMessage } from "./shadow-ingest";
import { commercialProviderDispatchFenceRef } from "./provider-dispatch-fence";
import { commercialProviderMessageBindingRef } from "./provider-message-binding";

function id(value: string, field: string) {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

export function commercialObservationJobRef(input: { tenantId: string; messageId: string }, db: Firestore = adminDb) {
  return db.collection("commercial_os_observation_jobs_v1").doc(createHash("sha256")
    .update(JSON.stringify([id(input.tenantId, "tenant_id"), id(input.messageId, "message_id")])).digest("hex"));
}

export const humanObservationJobRef = commercialObservationJobRef;

export function buildInboundObservationJob(ref: DocumentReference, data: FirebaseFirestore.DocumentData,
  chatCreatedAt: Timestamp | null, settings: FirebaseFirestore.DocumentData | undefined, requireHumanReview?: boolean) {
  const { tenantId, chatId, inboundEventKey } = data;
  const commercial = settings?.commercialOs;
  const marker = commercial?.activation;
  const admittedCertificateId = process.env.COMMERCIAL_OS_EXECUTION_ENABLED === "1" && settings?.ai?.enabled === false &&
    commercial?.executor === "commercial_os" && commercial.executionEnabled === true && marker?.status === "active" &&
    typeof marker.certificateId === "string" && marker.certificateId ? marker.certificateId : null;
  return { ref: commercialObservationJobRef({ tenantId, messageId: ref.id }, ref.firestore), data: {
    kind: "customer_message", tenantId, chatId, messageId: ref.id, inboundEventKey, admittedCertificateId,
    ...(chatCreatedAt ? { chatCreatedAt } : { chatRecoveredWithMessage: true }),
    ...(requireHumanReview ? { requireHumanReview: true } : {}),
    status: "pending", attempts: 0, dueAtMs: Date.now(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  } };
}

/** Preserve the commit revision for media caching and journal eligible messages in the same write. */
export async function persistCommercialInboundMessage(ref: DocumentReference, data: FirebaseFirestore.DocumentData,
  input: { requireHumanReview?: boolean } = {}) {
  const db = ref.firestore;
  const { tenantId, chatId, inboundEventKey } = data;
  if (typeof tenantId !== "string" || typeof chatId !== "string" || typeof inboundEventKey !== "string" || !inboundEventKey ||
    data.sender !== "client" || ref.parent.path !== "messages") throw new Error("invalid_inbound_observation_source");
  const settings = (await db.collection("tenant_settings").doc(tenantId).get()).data();
  if (!commercialObservationEnabled(settings)) return { writeTime: (await ref.set(data, { merge: true })).writeTime };
  const chat = await db.collection("chats").doc(chatId).get();
  if (!chat.createTime || chat.get("tenantId") !== tenantId) throw new Error("invalid_inbound_observation_chat");

  const observation = buildInboundObservationJob(ref, data, chat.createTime, settings, input.requireHumanReview);
  const observationRef = observation.ref;
  try {
    const [write] = await db.batch().set(ref, data, { merge: true }).create(observationRef, observation.data).commit();
    return { writeTime: write.writeTime, observationRef };
  } catch (error) {
    if (typeof error !== "object" || !error || !("code" in error) || error.code !== 6) throw error;
    const [message, job] = await db.getAll(ref, observationRef);
    if (!message.updateTime || message.get("sender") !== "client" || message.get("tenantId") !== tenantId ||
      message.get("chatId") !== chatId || message.get("inboundEventKey") !== inboundEventKey ||
      job.get("kind") !== "customer_message" || job.get("tenantId") !== tenantId || job.get("chatId") !== chatId ||
      job.get("messageId") !== ref.id || job.get("inboundEventKey") !== inboundEventKey) throw new Error("inbound_observation_source_conflict");
    return { writeTime: message.updateTime, observationRef };
  }
}

async function reconcileInboundObservation(row: DocumentSnapshot) {
  const job = row.data();
  const db = row.ref.firestore;
  if (!job || job.status !== "pending") return { observation: "disabled" as const, state: "unchanged" as const };

  const attempts = Number(job.attempts) || 0;
  let observation: Awaited<ReturnType<typeof observePersistedInboundMessage>> = "disabled";
  let state: "resolved" | "waiting" | "attention";
  let patch: FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>;
  try {
    if (job.kind !== "customer_message" || typeof job.chatId !== "string" || typeof job.messageId !== "string" ||
      typeof job.tenantId !== "string" || (job.admittedCertificateId !== null && typeof job.admittedCertificateId !== "string") ||
      typeof job.inboundEventKey !== "string" || (!(job.chatCreatedAt instanceof Timestamp) && job.chatRecoveredWithMessage !== true) ||
      commercialObservationJobRef({ tenantId: job.tenantId, messageId: job.messageId }, db).id !== row.id) {
      throw new Error("invalid_inbound_observation_job");
    }
    const message = await db.collection("messages").doc(job.messageId).get();
    if (message.get("tenantId") !== job.tenantId || message.get("chatId") !== job.chatId ||
      message.get("sender") !== "client" || message.get("inboundEventKey") !== job.inboundEventKey ||
      !message.createTime || message.createTime.valueOf() > row.createTime!.valueOf()) throw new Error("observation_message_scope_conflict");
    let chatCreatedAt: Timestamp = job.chatCreatedAt;
    if (!(chatCreatedAt instanceof Timestamp)) {
      const chat = await db.collection("chats").doc(job.chatId).get();
      if (!chat.createTime || chat.get("tenantId") !== job.tenantId || chat.get("historyRecoverySourceId") !== message.id ||
          message.get("source") !== "whatsapp_history_recovery" || chat.createTime.valueOf() > row.createTime!.valueOf()) {
        throw new Error("invalid_routed_chat_scope");
      }
      chatCreatedAt = chat.createTime;
    }
    observation = await observePersistedInboundMessage({ tenantId: job.tenantId, chatId: job.chatId, messageId: job.messageId,
      admittedCertificateId: job.admittedCertificateId, requireHumanReview: job.requireHumanReview === true,
      inboundSource: { eventKey: job.inboundEventKey, createdAt: message.createTime, chatCreatedAt } }, db);
    state = observation === "disabled" ? "waiting" : "resolved";
    patch = state === "resolved" ? { status: "resolved", attempts: attempts + 1, resolvedAt: FieldValue.serverTimestamp(),
      lastErrorCode: FieldValue.delete() } : { dueAtMs: Date.now() + 60_000 };
  } catch (error) {
    const code = error instanceof Error ? error.message : "observation_unknown_failure";
    state = permanentObservationFailure(code) || code === "invalid_inbound_observation_job" || attempts >= 3 ? "attention" : "waiting";
    patch = { attempts: attempts + 1, lastErrorCode: code.slice(0, 120), ...(state === "attention" ? { status: "needs_attention" }
      : { dueAtMs: Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** attempts) }) };
  }

  const changed = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(row.ref);
    if (!fresh.updateTime?.isEqual(row.updateTime!)) return false;
    tx.update(row.ref, { ...patch, updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
  return { observation, state: changed ? state : "unchanged" as const };
}

export async function observeCommittedInboundMessage(observationRef?: DocumentReference) {
  if (!observationRef) return "disabled" as const;
  return (await reconcileInboundObservation(await observationRef.get())).observation;
}

function permanentObservationFailure(code: string) {
  return ["observation_message_scope_conflict", "provider_message_binding_conflict", "provider_dispatch_fence_conflict",
    "invalid_routed_message_scope", "invalid_routed_chat_scope", "source_event_conflict"].includes(code);
}

/** This worker only reads a persisted message and records its case event. It never sends to a provider. */
export async function runCommercialObservationRepairPass(input: { limit?: number }, db: Firestore = adminDb) {
  const limit = input.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("invalid_observation_repair_limit");
  const pending = await db.collection("commercial_os_observation_jobs_v1")
    .where("status", "==", "pending").where("dueAtMs", "<=", Date.now())
    .orderBy("dueAtMs", "asc").limit(limit).get();
  let resolved = 0, waiting = 0, attention = 0;
  for (const row of pending.docs) {
    const job = row.data();
    if (job.kind === "customer_message") {
      const { state } = await reconcileInboundObservation(row);
      if (state === "resolved") resolved++;
      if (state === "waiting") waiting++;
      if (state === "attention") attention++;
      continue;
    }
    const attempts = Number(job.attempts) || 0;
    const matches = job.kind === "human_message" && typeof job.tenantId === "string" &&
      typeof job.chatId === "string" && typeof job.messageId === "string" &&
      humanObservationJobRef({ tenantId: job.tenantId, messageId: job.messageId }, db).id === row.id;
    if (!matches) {
      await row.ref.update({ status: "needs_attention", lastErrorCode: "invalid_observation_job",
        updatedAt: FieldValue.serverTimestamp() });
      attention++;
      continue;
    }
    try {
      const messageRef = db.collection("messages").doc(job.messageId);
      const message = (await messageRef.get()).data();
      if (!message) throw new Error("message_not_yet_persisted");
      if (message.tenantId !== job.tenantId || message.chatId !== job.chatId ||
          message.sender !== "agent" || message.aiGenerated === true || message.automationGenerated === true) {
        throw new Error("observation_message_scope_conflict");
      }
      if (message.source === "whatsapp_external" && message.metaMessageId && message.channelPhoneNumberId) {
        const binding = (await commercialProviderMessageBindingRef({ tenantId: job.tenantId,
          phoneNumberId: String(message.channelPhoneNumberId),
          externalMessageId: String(message.metaMessageId) }, db).get()).data();
        if (!binding) {
          const fenceRef = commercialProviderDispatchFenceRef({ tenantId: job.tenantId, chatId: job.chatId }, db);
          const fenceSnapshot = await fenceRef.get();
          const fence = fenceSnapshot.data();
          if (fence && (fence.tenantId !== job.tenantId || fence.chatId !== job.chatId ||
              !fence.caseId || !fence.actionId || !["agent", "human"].includes(fence.requestedBy?.kind) ||
              !fence.requestedBy?.id)) throw new Error("provider_dispatch_fence_conflict");
          const providerReference = String(fence?.externalMessageId || fence?.providerReference || "");
          if (fence && providerReference === String(message.metaMessageId)) {
            await messageRef.update({ commercialCaseId: fence.caseId,
              commercialActionId: fence.actionId, providerBoundSenderKind: fence.requestedBy.kind,
              providerBoundSenderId: fence.requestedBy.id, updatedAt: FieldValue.serverTimestamp() });
            await row.ref.update({ status: "resolved", resolution: "provider_fence_echo",
              resolvedAt: FieldValue.serverTimestamp(), attempts: attempts + 1,
              updatedAt: FieldValue.serverTimestamp() });
            resolved++;
            continue;
          }
          if (fence && ["dispatching", "uncertain", "needs_attention"].includes(fence.status)) {
            const expiresAtMs = Number(fence.expiresAtMs);
            if (Number.isFinite(expiresAtMs) && Date.now() < expiresAtMs) {
              await row.ref.update({ dueAtMs: Math.max(Date.now() + 1_000, expiresAtMs),
                lastErrorCode: "provider_dispatch_origin_pending", updatedAt: FieldValue.serverTimestamp() });
              waiting++;
              continue;
            }
            const parked = await db.runTransaction(async (tx) => {
              const [freshFence, freshJob] = await Promise.all([tx.get(fenceRef), tx.get(row.ref)]);
              if (!freshFence.updateTime || !fenceSnapshot.updateTime?.isEqual(freshFence.updateTime) ||
                  freshJob.get("status") !== "pending") return false;
              const now = FieldValue.serverTimestamp();
              tx.update(fenceRef, { status: "needs_attention", lastErrorCode: "provider_dispatch_origin_unresolved", updatedAt: now });
              tx.update(row.ref, { status: "needs_attention", attempts: attempts + 1,
                lastErrorCode: "provider_dispatch_origin_unresolved", updatedAt: now });
              return true;
            });
            if (parked) attention++;
            else waiting++;
            continue;
          }
          const createdAtMs = job.createdAt?.toMillis?.() ?? 0;
          const settleAtMs = createdAtMs + 30_000;
          if (!createdAtMs || Date.now() < settleAtMs) {
            await row.ref.update({ dueAtMs: Math.max(Date.now() + 1_000, settleAtMs),
              lastErrorCode: "provider_origin_pending", updatedAt: FieldValue.serverTimestamp() });
            waiting++;
            continue;
          }
        } else {
          if (binding.tenantId !== job.tenantId || binding.phoneNumberId !== message.channelPhoneNumberId ||
              binding.externalMessageId !== message.metaMessageId || !binding.caseId || !binding.actionId ||
              !["agent", "human"].includes(binding.requestedBy?.kind) || !binding.requestedBy?.id) {
            throw new Error("provider_message_binding_conflict");
          }
          await messageRef.update({ commercialCaseId: binding.caseId,
            commercialActionId: binding.actionId, providerBoundSenderKind: binding.requestedBy.kind,
            providerBoundSenderId: binding.requestedBy.id, updatedAt: FieldValue.serverTimestamp() });
          await row.ref.update({ status: "resolved", resolution: "provider_bound_echo",
            resolvedAt: FieldValue.serverTimestamp(), attempts: attempts + 1,
            updatedAt: FieldValue.serverTimestamp() });
          resolved++;
          continue;
        }
      }
      const result = await observePersistedOutboundMessage({ tenantId: job.tenantId,
        chatId: job.chatId, messageId: job.messageId, kind: "human_message" }, db);
      if (result === "disabled") {
        await row.ref.update({ dueAtMs: Date.now() + 60_000, updatedAt: FieldValue.serverTimestamp() });
        waiting++;
        continue;
      }
      await row.ref.update({ status: "resolved", resolvedAt: FieldValue.serverTimestamp(),
        attempts: attempts + 1, updatedAt: FieldValue.serverTimestamp() });
      resolved++;
    } catch (error) {
      const code = error instanceof Error ? error.message : "observation_unknown_failure";
      if (permanentObservationFailure(code) || attempts >= 3) {
        await row.ref.update({ status: "needs_attention", attempts: attempts + 1,
          lastErrorCode: code.slice(0, 120), updatedAt: FieldValue.serverTimestamp() });
        attention++;
      } else {
        await row.ref.update({ attempts: attempts + 1, lastErrorCode: code.slice(0, 120),
          dueAtMs: Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** attempts),
          updatedAt: FieldValue.serverTimestamp() });
        waiting++;
      }
    }
  }
  return { scanned: pending.size, resolved, waiting, attention };
}

export const runHumanObservationRepairPass = runCommercialObservationRepairPass;
