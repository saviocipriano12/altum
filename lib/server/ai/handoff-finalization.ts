import { adminDb } from "@/app/lib/server/firebase-admin";
import { createChatOutboundIdentity } from "@/lib/server/chat-outbound-idempotency";
import { observationSnapshotVersion as version } from "@/lib/server/crm/observation-receipt-identity";
import { FieldValue } from "firebase-admin/firestore";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { prepareConversationTurn } from "./conversation-turn-store";
import { normalizeOutboundText } from "@/lib/server/chat-outbound-payload";

export const HANDOFF_FINALIZATION_POLICY = "owner_approved_20261105_v1";
export type HandoffFinalizationContext = { tenantId: string; chatId: string; messageId: string };
export type HandoffSource = { chatGeneration: string; messageGeneration: string; messageVersion: string };
export type HandoffFinalizationProof = {
  ackJobId: string; ackMessageId: string; ackJobGeneration: string | null;
  ackMessageGeneration: string | null; requestFingerprint: string | null; pauseAuthorized: boolean;
  acknowledgementOutcome: "confirmed" | "cancelled_before_ack" | "unknown_reconciliation_required";
  cancellationReason?: string;
};

function notOlderThan(timestamp: { seconds: number; nanoseconds: number }, generation: string) {
  const match = /^(-?[0-9]+):([0-9]+)$/.exec(generation);
  if (!match) return false;
  const seconds = Number(match[1]), nanoseconds = Number(match[2]);
  return timestamp.seconds > seconds || timestamp.seconds === seconds && timestamp.nanoseconds >= nanoseconds;
}

/** This permits bookkeeping of an already acknowledged handoff, never another
 * message, commercial action, memory update, or renewal of human authority. */
export async function readConfirmedHandoff(
  tx: FirebaseFirestore.Transaction, context: HandoffFinalizationContext, source: HandoffSource
): Promise<HandoffFinalizationProof | null> {
  const { handoffAcknowledgementRequestId, normalizeHandoffAckAuthorization } = await import("./handoff-delivery");
  const requestId = handoffAcknowledgementRequestId(context.messageId);
  const identity = createChatOutboundIdentity({ ...context, clientRequestId: requestId });
  const [job, message] = await Promise.all([
    tx.get(adminDb.collection("chat_outbound_jobs").doc(identity.jobId)),
    tx.get(adminDb.collection("messages").doc(identity.messageId)),
  ]);
  const row = job.data(), acknowledgement = message.data();
  if (!row || row.status !== "completed" || row.kind !== "text" || row.origin !== "ai" ||
      row.tenantId !== context.tenantId || row.chatId !== context.chatId || row.aiSourceMessageId !== context.messageId ||
      row.clientRequestId !== requestId || row.messageId !== identity.messageId || !row.completedAt ||
      typeof row.requestFingerprint !== "string" || !row.requestFingerprint ||
      !acknowledgement || acknowledgement.tenantId !== context.tenantId || acknowledgement.chatId !== context.chatId ||
      acknowledgement.sender !== "agent" || acknowledgement.aiGenerated !== true ||
      acknowledgement.outboundJobId !== identity.jobId || acknowledgement.clientRequestId !== requestId ||
      !acknowledgement.agentAcknowledgedAt || !job.createTime || !message.createTime ||
      !notOlderThan(job.createTime, source.chatGeneration) || !notOlderThan(job.createTime, source.messageGeneration) ||
      !notOlderThan(message.createTime, source.chatGeneration) || !notOlderThan(message.createTime, source.messageGeneration)) return null;
  let authorization;
  try { authorization = normalizeHandoffAckAuthorization(row.handoffAckAuthorization); }
  catch { return null; }
  if (authorization && authorization.sourceMessageId !== context.messageId) return null;
  return { ackJobId: job.id, ackMessageId: message.id, ackJobGeneration: version(job.createTime),
    ackMessageGeneration: version(message.createTime), requestFingerprint: row.requestFingerprint,
    pauseAuthorized: Boolean(authorization), acknowledgementOutcome: "confirmed" };
}

/** A prepared plan authorizes only cancellation/observation after control moved.
 * It cannot authorize delivery. An uncertain attempted ack stays explicit. */
export async function readHandoffDisposition(tx: FirebaseFirestore.Transaction, context: HandoffFinalizationContext,
  source: HandoffSource, prepared?: { text: string }, previous?: HandoffFinalizationProof) {
  const confirmed = await readConfirmedHandoff(tx, context, source);
  if (confirmed || !prepared) return confirmed;
  const { handoffAcknowledgementRequestId, normalizeHandoffAckAuthorization, handoffPauseMatches } = await import("./handoff-delivery");
  const requestId = handoffAcknowledgementRequestId(context.messageId);
  const identity = createChatOutboundIdentity({ ...context, clientRequestId: requestId });
  const [job, message] = await Promise.all([tx.get(adminDb.collection("chat_outbound_jobs").doc(identity.jobId)),
    tx.get(adminDb.collection("messages").doc(identity.messageId))]);
  const row = job.data();
  if (row && (row.tenantId !== context.tenantId || row.chatId !== context.chatId || row.origin !== "ai" || row.kind !== "text" ||
      row.aiSourceMessageId !== context.messageId || row.clientRequestId !== requestId || row.messageId !== identity.messageId ||
      row.text !== normalizeOutboundText(prepared.text) || !job.createTime || !notOlderThan(job.createTime, source.chatGeneration) ||
      !notOlderThan(job.createTime, source.messageGeneration) || typeof row.requestFingerprint !== "string")) return null;
  const attempted = Boolean(row?.providerAttemptStartedAt);
  if (attempted && typeof row?.providerAttemptStartedAt?.toMillis !== "function") return null;
  let authorization;
  try { authorization = normalizeHandoffAckAuthorization(row?.handoffAckAuthorization); }
  catch { return null; }
  if (authorization && authorization.sourceMessageId !== context.messageId) return null;
  const proof = { ackJobId: identity.jobId, ackMessageId: identity.messageId, ackJobGeneration: job.exists ? version(job.createTime) : null,
    ackMessageGeneration: message.exists ? version(message.createTime) : null,
    requestFingerprint: row?.requestFingerprint || null, pauseAuthorized: Boolean(authorization) };
  if (row?.status === "reconciliation_required" && attempted) return { ...proof, acknowledgementOutcome: "unknown_reconciliation_required" as const };
  if (row?.status === "completed") return null; // A contradictory completed receipt needs review, never a fabricated success.
  if (previous?.acknowledgementOutcome === "cancelled_before_ack" && !attempted &&
      previous.ackJobId === proof.ackJobId && previous.ackMessageId === proof.ackMessageId &&
      previous.ackJobGeneration === proof.ackJobGeneration && previous.requestFingerprint === proof.requestFingerprint) return previous;
  if (row?.status === "dead_letter" && !attempted) return { ...proof, acknowledgementOutcome: "cancelled_before_ack" as const, cancellationReason: "ack_refused_before_attempt" };
  const [state, turn] = await Promise.all([tx.get(adminDb.collection("chat_state").doc(getChatStateDocId(context.tenantId, context.chatId))),
    prepareConversationTurn(tx, context.tenantId, context.chatId)]);
  const current = state.data();
  if (current && (current.tenantId !== context.tenantId || current.chatId !== context.chatId)) return null;
  const ownPause = current && authorization && handoffPauseMatches(current, authorization);
  const humanControl = current && !ownPause && (current.aiEnabled === false || current.humanOwnerUserId ||
    (current.pausedUntil?.toMillis?.() || 0) > Date.now());
  const latest = turn.snapshot.data()?.latestMessageId;
  const superseded = typeof latest === "string" && latest.length > 0 && latest !== context.messageId;
  if (!attempted && (humanControl || superseded)) return { ...proof, acknowledgementOutcome: "cancelled_before_ack" as const,
    cancellationReason: humanControl ? "human_control_before_ack" : "superseded_before_ack" };
  return null;
}

export async function cancelUnattemptedHandoffAck(tx: FirebaseFirestore.Transaction, context: HandoffFinalizationContext, proof: HandoffFinalizationProof) {
  if (proof.acknowledgementOutcome !== "cancelled_before_ack") return;
  const jobRef = adminDb.collection("chat_outbound_jobs").doc(proof.ackJobId), messageRef = adminDb.collection("messages").doc(proof.ackMessageId);
  const [job, message] = await Promise.all([tx.get(jobRef), tx.get(messageRef)]);
  if (!job.exists) return;
  const row = job.data()!;
  if (row.tenantId !== context.tenantId || row.chatId !== context.chatId || row.aiSourceMessageId !== context.messageId ||
      version(job.createTime) !== proof.ackJobGeneration || row.providerAttemptStartedAt || row.status === "completed") throw new Error("HANDOFF_ACK_CANCELLATION_CONTEXT_CHANGED");
  if (message.exists && (message.data()?.tenantId !== context.tenantId || message.data()?.chatId !== context.chatId ||
      message.data()?.outboundJobId !== job.id || message.data()?.aiGenerated !== true || message.data()?.agentAcknowledgedAt)) throw new Error("HANDOFF_ACK_MESSAGE_CONTEXT_CHANGED");
  tx.update(jobRef, { status: "dead_letter", errorCode: "HANDOFF_CANCELLED", error: "Encaminhamento cancelado antes do envio pelo controle atual.",
    leaseToken: null, leaseUntil: null, updatedAt: FieldValue.serverTimestamp() });
  if (message.exists) tx.update(messageRef, { status: "failed", deliveryStatus: "failed", deliveryErrorCode: "HANDOFF_CANCELLED",
    deliveryError: "Encaminhamento cancelado antes do envio pelo controle atual.", updatedAt: FieldValue.serverTimestamp() });
}

export function handoffEffectIsCommercial(kind: string) {
  return kind === "automation" || kind === "runtime" || kind === "memory";
}
