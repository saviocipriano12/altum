import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { aiCommercialSelectionId } from "@/lib/ai-commercial-selection";
import { randomUUID } from "node:crypto";
import { AI_EXECUTION_LEASE_MS, AiExecutionAuthorityError, withAiExecutionAuthority, withoutAiExecutionAuthority } from "./execution-authority";
import { AiOutboundContextChanged } from "./outbound-conversation-context";
import { HandlerContinuationReviewError, resumeConfirmedHandoffEffects, processPendingHandoffFinalizations } from "./handler-continuation";
import { handleIncomingMessage } from "@/lib/server/ai/agent";
import { getRelationshipConversationFence } from "@/lib/server/crm/conversation-relationship-context";
import { versionAfter } from "@/lib/server/crm/observation-source-binding";
import {
  AI_QUEUE_DEAD_LETTER_ALERT_THRESHOLD,
  AI_QUEUE_RECURRING_AUTH_ALERT_THRESHOLD,
  AI_QUEUE_RECURRING_QUOTA_ALERT_THRESHOLD,
  classifyAiQueueError,
  getAiQueueMetricDocId,
  normalizeReasonCode,
  readTodayAiQueueMetric,
  resolveAiOperationalAlert,
  sanitizeMetricKey,
  toCounterMap,
  updateAiWorkerHealth,
  upsertAiOperationalAlert,
} from "@/lib/server/ai/observability";
import {
  isSupersededConversationTurn,
  resolveConversationDebounceMs,
  pilotSettleDelay,
  remainingConversationSettleMs,
} from "@/lib/server/ai/turn-coordinator";
import { configuredServiceProfile } from "@/lib/ai-service-pilot";
import { prepareConversationTurn, writeConversationTurn } from "@/lib/server/ai/conversation-turn-store";
import { assertChatStateScope, ChatStateIdentityError, ChatStateContextError } from "@/lib/chat-state-scope";
import { getChatStateDocId } from "@/lib/server/chat-state-identity";
import { prepareChatStateWrite, applyChatStateWrite } from "@/lib/server/chat-state-store";
import {
  enqueueConversationCommercialObservation,
  prepareConversationCommercialObservation,
  processConversationCommercialObservationJobs,
} from "@/lib/server/crm/conversation-observation-queue";
import { crmObservationIdentity } from "@/lib/crm-observation-identity";
import { observationSnapshotVersion } from "@/lib/server/crm/observation-receipt-identity";

const JOB_TYPE = "ai_incoming_message";
const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_BATCH_LIMIT = 10;
const LOCK_TTL_MS = AI_EXECUTION_LEASE_MS;
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 15 * 60_000;

type JobStatus = "pending" | "processing" | "retrying" | "done" | "dead_letter" | "reconciliation_required";

type AiJobDoc = {
  type?: string;
  tenantId?: string;
  chatId?: string;
  messageId?: string;
  source?: string;
  status?: JobStatus;
  attempts?: number;
  maxAttempts?: number;
  priority?: number;
  dedupeKey?: string;
  availableAt?: unknown;
  lockedAt?: unknown;
  lastErrorCode?: string;
  lastReasonCode?: string;
  preparedRelationshipResponse?: unknown;
};

type AiConversationTurnDoc = {
  latestMessageId?: string;
  latestMessageCreatedAtMs?: number | null;
  settleAt?: unknown;
  lockJobId?: string;
  lockClaimToken?: string;
  lockedAt?: unknown;
};

type ClaimedJob = {
  id: string;
  tenantId: string;
  chatId: string;
  messageId: string;
  attempts: number;
  maxAttempts: number;
  originNotAfter: string;
  claimToken: string;
  chatGeneration: FirebaseFirestore.Timestamp;
  commercialSelectionId?: string | null;
  hasPreparedRelationshipResponse?: boolean;
};

type ExecutionResult = { decision: "respond" | "ask_more" | "handoff" | "skip"; reason: string };

function ownsClaim(snapshot: FirebaseFirestore.DocumentSnapshot, job: ClaimedJob) {
  const row = snapshot.data();
  return snapshot.exists && observationSnapshotVersion(snapshot.createTime) === job.originNotAfter && row?.type === JOB_TYPE &&
    row.tenantId === job.tenantId && row.chatId === job.chatId && row.messageId === job.messageId && row.status === "processing" &&
    row.claimToken === job.claimToken && row.attempts === job.attempts;
}

function recordedExecutionResult(row: FirebaseFirestore.DocumentData, job: ClaimedJob): ExecutionResult | null {
  const receipt = row.executionResult;
  if (row.executionProtocolVersion !== 1 || row.executionPhase !== "result_recorded" || !receipt ||
      receipt.claimToken !== job.claimToken || receipt.rootGeneration !== job.originNotAfter || receipt.attempts !== job.attempts ||
      receipt.tenantId !== job.tenantId || receipt.chatId !== job.chatId || receipt.messageId !== job.messageId ||
      !["respond", "ask_more", "handoff", "skip"].includes(receipt.decision) || typeof receipt.reason !== "string") return null;
  return { decision: receipt.decision, reason: receipt.reason };
}

async function advanceExecution(job: ClaimedJob, result?: ExecutionResult) {
  return adminDb.runTransaction(async tx => {
    const ref = adminDb.collection("jobs").doc(job.id), snapshot = await tx.get(ref);
    if (!ownsClaim(snapshot, job) || snapshot.data()?.executionPhase !== (result ? "executing" : "claimed")) return false;
    tx.update(ref, result ? { executionPhase: "result_recorded", executionResult: { ...result, claimToken: job.claimToken,
      rootGeneration: job.originNotAfter, tenantId: job.tenantId, chatId: job.chatId, messageId: job.messageId, attempts: job.attempts },
      resultRecordedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }
      : { executionPhase: "executing", executionStartedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
}

function isRetryableQueueErrorCode(errorCode: string) {
  const normalized = String(errorCode || "").trim().toLowerCase();
  if (!normalized) return true;

  if (normalized === "auth_invalid") return false;
  if (normalized === "quota_exceeded") return false;
  if (normalized === "payload_invalid") return false;
  return true;
}

function chatStateProcessingPatch(input: {
  tenantId: string;
  chatId: string;
  jobId: string;
  messageId: string;
  jobStatus: JobStatus;
  decision?: "respond" | "ask_more" | "handoff" | "skip";
  decisionReason?: string;
  decisionReasonCode?: string;
  lastError?: string | null;
  lastErrorCode?: string | null;
}) {
  return {
      tenantId: input.tenantId,
      chatId: input.chatId,
      lastJobStatus: input.jobStatus,
      lastDecision: input.decision || null,
      lastDecisionReason: input.decisionReason || null,
      lastDecisionReasonCode: input.decisionReasonCode || null,
      lastJobError: input.lastError || null,
      lastJobErrorCode: input.lastErrorCode || null,
      lastProcessedAt: FieldValue.serverTimestamp(),
      lastJobId: input.jobId,
      lastMessageId: input.messageId,
      updatedAt: FieldValue.serverTimestamp(),
    };
}

export type EnqueueIncomingMessageJobInput = {
  tenantId: string;
  chatId: string;
  messageId: string;
  source?: string;
  dedupeKey?: string;
  maxAttempts?: number;
  priority?: number;
  debounceMs?: number;
};

export type EnqueueIncomingMessageJobResult = {
  jobId: string;
  created: boolean;
  status: JobStatus;
};

export type ProcessAiQueueResult = {
  requested: number;
  claimed: number;
  processed: number;
  retried: number;
  deadLetter: number;
  failed: number;
  skipped: number;
  batches: number;
};

type KickAiQueueNowOptions = {
  limit?: number;
  drain?: boolean;
  maxBatches?: number;
  timeoutMs?: number;
};

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  if (typeof value === "number") return new Date(value);
  return null;
}

function sanitizeId(value: string, max = 220) {
  const normalized = value.replace(/[^a-zA-Z0-9_-]/g, "_");
  return normalized.slice(0, max) || `job_${Date.now()}`;
}

function normalizeStatus(value: unknown): JobStatus {
  const raw = String(value || "").toLowerCase();
  if (raw === "pending") return "pending";
  if (raw === "processing") return "processing";
  if (raw === "retrying") return "retrying";
  if (raw === "done") return "done";
  if (raw === "dead_letter") return "dead_letter";
  return "reconciliation_required";
}

function getIncomingMessageJobId(dedupeKey: string) {
  return sanitizeId(`${JOB_TYPE}_${dedupeKey}`);
}

export async function readIncomingMessageAdmission({ tenantId, chatId, messageId }: {
  tenantId: string; chatId: string; messageId: string;
}) {
  const jobId = getIncomingMessageJobId(`${tenantId}_${messageId}`);
  const data = (await adminDb.collection("jobs").doc(jobId).get()).data();
  if (data?.type !== JOB_TYPE || data.tenantId !== tenantId || data.chatId !== chatId || data.messageId !== messageId) return null;
  return { jobId, status: normalizeStatus(data.status) };
}

function canClaimStatus(status: JobStatus) {
  return status === "pending" || status === "retrying";
}

function getTodayKey() {
  return new Date().toISOString().slice(0, 10);
}

async function recordQueueMetrics(input: {
  tenantId: string;
  enqueued?: number;
  deduped?: number;
  claimed?: number;
  processed?: number;
  failed?: number;
  retried?: number;
  deadLetter?: number;
  skipped?: number;
  decision?: "respond" | "ask_more" | "handoff" | "skip";
  reasonCode?: string;
  errorCode?: string;
}) {
  const metricRef = adminDb.collection("metrics").doc(getAiQueueMetricDocId(input.tenantId));

  const counters: Record<string, unknown> = {};
  if (input.enqueued) counters.enqueued = FieldValue.increment(input.enqueued);
  if (input.deduped) counters.deduped = FieldValue.increment(input.deduped);
  if (input.claimed) counters.claimed = FieldValue.increment(input.claimed);
  if (input.processed) counters.processed = FieldValue.increment(input.processed);
  if (input.failed) counters.failed = FieldValue.increment(input.failed);
  if (input.retried) counters.retried = FieldValue.increment(input.retried);
  if (input.deadLetter) counters.deadLetter = FieldValue.increment(input.deadLetter);
  if (input.skipped) counters.skipped = FieldValue.increment(input.skipped);

  const decisions: Record<string, unknown> = {};
  if (input.decision) decisions[input.decision] = FieldValue.increment(1);

  const reasonCounters: Record<string, unknown> = {};
  if (input.reasonCode) {
    reasonCounters[sanitizeMetricKey(input.reasonCode)] = FieldValue.increment(1);
  }

  const errorCounters: Record<string, unknown> = {};
  if (input.errorCode) {
    errorCounters[sanitizeMetricKey(input.errorCode)] = FieldValue.increment(1);
  }

  const payload: Record<string, unknown> = {
    tenantId: input.tenantId,
    type: "ai_queue_daily",
    dateRef: getTodayKey(),
    updatedAt: FieldValue.serverTimestamp(),
    createdAt: FieldValue.serverTimestamp(),
  };

  if (Object.keys(counters).length > 0) payload.counters = counters;
  if (Object.keys(decisions).length > 0) payload.decisions = decisions;
  if (Object.keys(reasonCounters).length > 0) payload.reasonCounters = reasonCounters;
  if (Object.keys(errorCounters).length > 0) payload.errorCounters = errorCounters;
  if (input.enqueued) payload.lastEnqueuedAt = FieldValue.serverTimestamp();
  if (input.claimed) payload.lastClaimedAt = FieldValue.serverTimestamp();
  if (input.processed) payload.lastProcessedAt = FieldValue.serverTimestamp();
  if (input.failed) payload.lastFailedAt = FieldValue.serverTimestamp();
  if (input.retried) payload.lastRetriedAt = FieldValue.serverTimestamp();
  if (input.deadLetter) payload.lastDeadLetterAt = FieldValue.serverTimestamp();
  if (input.errorCode) payload.lastErrorCode = sanitizeMetricKey(input.errorCode);
  if (input.reasonCode) payload.lastReasonCode = sanitizeMetricKey(input.reasonCode);

  await metricRef.set(payload, { merge: true });
}

async function syncDeadLetterAlert(tenantId: string) {
  const aggregate = await adminDb
    .collection("jobs")
    .where("tenantId", "==", tenantId)
    .where("type", "==", JOB_TYPE)
    .where("status", "==", "dead_letter")
    .count()
    .get();
  const deadLetterCount = aggregate.data().count;

  if (deadLetterCount >= AI_QUEUE_DEAD_LETTER_ALERT_THRESHOLD) {
    await upsertAiOperationalAlert({
      tenantId,
      type: "dead_letter_threshold",
      scope: "queue",
      severity: "high",
      title: "Fila de IA com dead-letter acima do limiar",
      detail: `${deadLetterCount} job(s) de IA estao em dead-letter para este tenant.`,
      reasonCode: "dead_letter_threshold",
      source: "ai_queue_worker",
    });
    return;
  }

  await resolveAiOperationalAlert({
    tenantId,
    type: "dead_letter_threshold",
    scope: "queue",
  });
}

async function syncRecurringProviderAlerts(tenantId: string, errorCode: string) {
  const metrics = await readTodayAiQueueMetric(tenantId);
  const counters = toCounterMap(metrics?.errorCounters);

  if (
    errorCode === "auth_invalid" &&
    (counters.auth_invalid || 0) >= AI_QUEUE_RECURRING_AUTH_ALERT_THRESHOLD
  ) {
    await upsertAiOperationalAlert({
      tenantId,
      type: "recurring_auth_fail",
      scope: "provider_auth",
      severity: "high",
      title: "Falha recorrente de autenticacao no provider de IA",
      detail: `${counters.auth_invalid || 0} falha(s) de autenticacao registradas hoje para este tenant.`,
      errorCode,
      reasonCode: "auth_failed",
      source: "ai_queue_worker",
    });
  }

  if (
    errorCode === "quota_exceeded" &&
    (counters.quota_exceeded || 0) >= AI_QUEUE_RECURRING_QUOTA_ALERT_THRESHOLD
  ) {
    await upsertAiOperationalAlert({
      tenantId,
      type: "recurring_quota_fail",
      scope: "provider_quota",
      severity: "high",
      title: "Quota da IA esgotando ou bloqueada",
      detail: `${counters.quota_exceeded || 0} falha(s) de quota registradas hoje para este tenant.`,
      errorCode,
      reasonCode: "quota_exceeded",
      source: "ai_queue_worker",
    });
  }
}

function persistedMessageOrderMs(value: unknown) {
  const millis = typeof value === "number" ? value : value instanceof Date ? value.getTime() : value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function" ? value.toMillis() : typeof value === "string" ? Date.parse(value) : 0;
  return typeof millis === "number" && Number.isFinite(millis) && millis > 0 ? millis : 0;
}

export async function enqueueIncomingMessageJob(
  input: EnqueueIncomingMessageJobInput
): Promise<EnqueueIncomingMessageJobResult> {
  const observationIdentity = crmObservationIdentity(input);
  if (!observationIdentity) {
    throw new Error("Payload invalido para enfileirar job de IA.");
  }
  const { tenantId, chatId, messageId } = observationIdentity;

  const dedupeKey = input.dedupeKey?.trim() || `${tenantId}_${messageId}`;
  const jobId = getIncomingMessageJobId(dedupeKey);
  const maxAttempts = Math.min(10, Math.max(1, input.maxAttempts || DEFAULT_MAX_ATTEMPTS));
  const priority = Math.min(100, Math.max(0, input.priority || 50));
  const debounceMs = resolveConversationDebounceMs({
    source: input.source,
    overrideMs: input.debounceMs,
    configuredMs: process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS,
  });
  const queuedAt = Date.now();
  const adaptive = input.source === "webhook_whatsapp" && input.debounceMs === undefined &&
    process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS === undefined &&
    configuredServiceProfile({ tenantId, chatId }, process.env.CYPRIAN_SERVICE_PILOT);

  const jobRef = adminDb.collection("jobs").doc(jobId);
  const result = await adminDb.runTransaction(async (tx) => {
    const [snap, observation, turn] = await Promise.all([tx.get(jobRef), prepareConversationCommercialObservation(tx, { tenantId, chatId, messageId, source: "inbound_message" }), prepareConversationTurn(tx, tenantId, chatId, true)]);
    const latestId = turn.snapshot.data()?.latestMessageId;
    const validLatestId = typeof latestId === "string" && latestId.length > 0 && latestId.length <= 500 && !latestId.includes("/");
    const [incoming, latest] = await Promise.all([tx.get(adminDb.collection("messages").doc(messageId)),
      validLatestId ? tx.get(adminDb.collection("messages").doc(latestId)) : Promise.resolve(null)]);
    const belongs = (row: FirebaseFirestore.DocumentData | undefined) => row?.tenantId === tenantId && row?.chatId === chatId;
    // createdAt is the normalizer's effective ordering clock, including future
    // skew handling. The raw provider clock must not bypass that normalization.
    const row = incoming.data();
    const waitMs = adaptive && belongs(row) && row?.sender === "client" ? pilotSettleDelay({
      nowMs:queuedAt, savedAtMs:incoming.createTime?.toMillis(), debounceMs, type:row.type, text:row.text,
    }) : debounceMs;
    const settleAt = new Date(queuedAt + waitMs);
    const incomingAt = belongs(incoming.data()) ? persistedMessageOrderMs(incoming.data()?.createdAt) : 0;
    const latestAt = (belongs(latest?.data()) ? persistedMessageOrderMs(latest?.data()?.createdAt) : 0)
      || persistedMessageOrderMs(turn.snapshot.data()?.latestMessageCreatedAtMs);
    // Preserve legacy arrival behavior only when neither source has an ordering
    // clock; an unknown/older clock cannot replace an established newer one.
    const advancesTurn = incomingAt ? !latestAt || incomingAt >= latestAt : !latestAt;
    if (snap.exists && (snap.data()?.tenantId !== tenantId || snap.data()?.chatId !== chatId || snap.data()?.messageId !== messageId)) throw new Error("AI_QUEUE_JOB_IDENTITY_CONFLICT");
    if (turn.migrateLegacy) writeConversationTurn(tx, turn, {}, false);
    // Record every message atomically, before debounce/supersession or reply pause can skip it.
    if (observation.write) tx.set(observation.ref, observation.write, { merge: true });
    if (snap.exists) {
      const status = normalizeStatus((snap.data() as AiJobDoc).status);
      if (status !== "dead_letter") {
        return { created: false, status } as const;
      }
    }

    tx.set(
      jobRef,
      {
        type: JOB_TYPE,
        tenantId,
        chatId,
        messageId,
        dedupeKey,
        source: input.source || "webhook_whatsapp",
        status: "pending",
        attempts: 0,
        maxAttempts,
        priority,
        availableAt: settleAt,
        settleDelayMs: waitMs,
        lockedAt: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    if (advancesTurn) writeConversationTurn(tx, turn,
      {
        tenantId,
        chatId,
        latestMessageId: messageId,
        latestMessageCreatedAtMs: incomingAt || null,
        settleAt,
        updatedAt: FieldValue.serverTimestamp(),
      },
    );

    return { created: true, status: "pending" as JobStatus } as const;
  });

  await recordQueueMetrics({
    tenantId,
    enqueued: result.created ? 1 : 0,
    deduped: result.created ? 0 : 1,
  });

  return {
    jobId,
    created: result.created,
    status: result.status,
  };
}

async function listClaimableJobs(limit: number) {
  const rawLimit = Math.min(120, Math.max(limit * 4, 20));
  const snap = await (async () => {
    try {
      return await adminDb
        .collection("jobs")
        .where("type", "==", JOB_TYPE)
        .where("status", "in", ["pending", "retrying"])
        .orderBy("availableAt", "asc")
        .orderBy("priority", "asc")
        .limit(rawLimit)
        .get();
    } catch (error) {
      // This fallback keeps the worker available while an index is building, but
      // lacks database ordering. The declared composite index is required for
      // normal operation so pending jobs are not sampled arbitrarily.
      console.warn("Indice da fila de IA indisponivel; usando leitura de contingencia sem ordenacao:", error);
      return await adminDb
        .collection("jobs")
        .where("type", "==", JOB_TYPE)
        .where("status", "in", ["pending", "retrying"])
        .limit(rawLimit)
        .get();
    }
  })();

  const now = Date.now();

  return snap.docs
    .map((doc) => {
      const data = doc.data() as AiJobDoc;
      const status = normalizeStatus(data.status);
      const availableAt = toDate(data.availableAt)?.getTime() || 0;
      const attempts = typeof data.attempts === "number" ? data.attempts : 0;
      const priority = typeof data.priority === "number" ? data.priority : 50;
      const lockedAt = toDate(data.lockedAt)?.getTime() || 0;

      return {
        id: doc.id,
        status,
        availableAt,
        attempts,
        priority,
        lockedAt,
      };
    })
    .filter((job) => canClaimStatus(job.status))
    .filter((job) => job.availableAt <= now)
    .filter((job) => !job.lockedAt || now - job.lockedAt > LOCK_TTL_MS)
    .sort((a, b) => {
      if (a.availableAt !== b.availableAt) return a.availableAt - b.availableAt;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.attempts - b.attempts;
    })
    .slice(0, limit * 2);
}

async function claimJob(jobId: string): Promise<ClaimedJob | null> {
  const jobRef = adminDb.collection("jobs").doc(jobId);
  const claimToken = randomUUID();

  return adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(jobRef);
    if (!snap.exists) return null;

    const data = snap.data() as AiJobDoc;
    if (data.type !== JOB_TYPE) return null;
    const status = normalizeStatus(data.status);
    if (!canClaimStatus(status)) return null;

    const identity = crmObservationIdentity(data);
    const tenantId = identity?.tenantId || "";
    const chatId = identity?.chatId || "";
    const messageId = identity?.messageId || "";
    const maxAttempts = typeof data.maxAttempts === "number" ? data.maxAttempts : DEFAULT_MAX_ATTEMPTS;
    const attempts = (typeof data.attempts === "number" ? data.attempts : 0) + 1;

    if (!tenantId || !chatId || !messageId) {
      tx.set(
        jobRef,
        {
          status: "dead_letter",
          lockedAt: null,
          lastError: "Payload do job invalido.",
          lastErrorCode: "payload_invalid",
          lastReasonCode: "invalid_job_payload",
          updatedAt: FieldValue.serverTimestamp(),
          finishedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return null;
    }

    const now = Date.now();
    const availableAt = toDate(data.availableAt)?.getTime() || 0;
    const lockedAt = toDate(data.lockedAt)?.getTime() || 0;
    if (availableAt > now) return null;
    if (lockedAt && now - lockedAt <= LOCK_TTL_MS) return null;

    let preparedTurn: Awaited<ReturnType<typeof prepareConversationTurn>>;
    let chat: FirebaseFirestore.DocumentSnapshot;
    try {
      let state: FirebaseFirestore.DocumentSnapshot;
      [chat, state, preparedTurn] = await Promise.all([
        tx.get(adminDb.collection("chats").doc(chatId)),
        tx.get(adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, chatId))),
        prepareConversationTurn(tx, tenantId, chatId),
      ]);
      assertChatStateScope(state.data(), tenantId, chatId);
    } catch (error) {
      if (!(error instanceof ChatStateIdentityError) && !(error instanceof Error && ["AI_TURN_IDENTITY_CONFLICT", "AI_TURN_LEGACY_IDENTITY_CONFLICT"].includes(error.message))) throw error;
      tx.update(jobRef, { status: "reconciliation_required", lockedAt: null, lastErrorCode: "payload_invalid",
        lastReasonCode: error instanceof ChatStateIdentityError ? "chat_state_identity_conflict" : "coordination_identity_conflict",
        lastError: "Contexto da conversa precisa de revisao antes de retomar.", updatedAt: FieldValue.serverTimestamp() });
      return null;
    }
    const turn = (preparedTurn.snapshot.data() || {}) as AiConversationTurnDoc;
    const legacyTurn = preparedTurn.legacyOwned ? preparedTurn.legacy.data() : undefined;
    if (preparedTurn.migrateLegacy) writeConversationTurn(tx, preparedTurn, {}, false);
    const turnSettleAt = toDate(turn.settleAt)?.getTime() || 0;
    const turnLockedAt = toDate(turn.lockedAt)?.getTime() || 0;

    if (isSupersededConversationTurn({ jobMessageId: messageId, latestMessageId: turn.latestMessageId })) {
      tx.set(
        jobRef,
        {
          status: "done",
          decision: "skip",
          decisionReason: "superseded_by_newer_inbound",
          lastReasonCode: "superseded_by_newer_inbound",
          lockedAt: null,
          completedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return null;
    }

    if (turnSettleAt > now) {
      tx.set(jobRef, { status: "pending", availableAt: new Date(turnSettleAt), lockedAt: null }, { merge: true });
      return null;
    }

    if (turn.lockJobId && turn.lockJobId !== jobId && turnLockedAt && now - turnLockedAt <= LOCK_TTL_MS) {
      return null;
    }
    if (legacyTurn?.lockJobId && legacyTurn.lockJobId !== jobId && now - (toDate(legacyTurn.lockedAt)?.getTime() || 0) <= LOCK_TTL_MS) return null;

    if (!chat.exists || chat.data()?.tenantId !== tenantId || !chat.createTime) {
      tx.update(jobRef, { status: "reconciliation_required", lockedAt: null, lastReasonCode: "chat_state_context_changed", updatedAt: FieldValue.serverTimestamp() });
      return null;
    }

    tx.set(
      jobRef,
      {
        status: "processing",
        claimToken,
        claimGeneration: observationSnapshotVersion(snap.createTime),
        claimChatGeneration: chat.createTime,
        claimCommercialSelectionId: aiCommercialSelectionId(chat.data()),
        executionProtocolVersion: 1,
        executionPhase: "claimed",
        executionResult: FieldValue.delete(),
        attempts,
        lockedAt: new Date(),
        startedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    writeConversationTurn(tx, preparedTurn,
      {
        lockJobId: jobId,
        lockClaimToken: claimToken,
        lockedAt: new Date(),
        updatedAt: FieldValue.serverTimestamp(),
      },
    );

    return {
      id: jobId,
      tenantId,
      chatId,
      messageId,
      attempts,
      maxAttempts,
      originNotAfter: observationSnapshotVersion(snap.createTime),
      claimToken,
      chatGeneration: chat.createTime,
      commercialSelectionId: aiCommercialSelectionId(chat.data()),
      ...(data.preparedRelationshipResponse ? { hasPreparedRelationshipResponse: true } : {}),
    } satisfies ClaimedJob;
  });
}

async function commitJobFinalization(job: ClaimedJob, jobPatch: FirebaseFirestore.DocumentData, statePatch: FirebaseFirestore.DocumentData) {
  return adminDb.runTransaction(async tx => {
    const ref = adminDb.collection("jobs").doc(job.id), snapshot = await tx.get(ref), row = snapshot.data();
    if (!ownsClaim(snapshot, job)) return false;
    const recorded = recordedExecutionResult(row!, job);
    if (jobPatch.status === "done" && (!recorded || recorded.decision !== jobPatch.decision || recorded.reason !== jobPatch.decisionReason)) return false;
    if (jobPatch.status !== "done" && recorded) return false;
    let state: Awaited<ReturnType<typeof prepareChatStateWrite>>, prepared: Awaited<ReturnType<typeof prepareConversationTurn>>;
    try {
      [state, prepared] = await Promise.all([
        prepareChatStateWrite(tx, job.tenantId, job.chatId, { expectedChatGeneration: job.chatGeneration }),
        prepareConversationTurn(tx, job.tenantId, job.chatId),
      ]);
    } catch (error) {
      if (!(error instanceof ChatStateContextError || error instanceof ChatStateIdentityError) &&
          !(error instanceof Error && ["AI_TURN_IDENTITY_CONFLICT", "AI_TURN_LEGACY_IDENTITY_CONFLICT"].includes(error.message))) throw error;
      tx.update(ref, { status: "reconciliation_required", lockedAt: null, claimToken: FieldValue.delete(),
        lastReasonCode: "finalization_context_changed", updatedAt: FieldValue.serverTimestamp() });
      return false;
    }
    if (aiCommercialSelectionId(state.chat.data()) !== (job.commercialSelectionId ?? null)) {
      tx.update(ref, { status: "reconciliation_required", lockedAt: null, claimToken: FieldValue.delete(),
        lastReasonCode: "finalization_commercial_context_changed", updatedAt: FieldValue.serverTimestamp() });
      return false;
    }
    const turn = prepared.snapshot.data() as AiConversationTurnDoc | undefined;
    const ownsTurn = turn?.lockJobId === job.id && turn.lockClaimToken === job.claimToken;
    if (!ownsTurn) {
      if (recorded && jobPatch.status === "done") { tx.update(ref, { ...jobPatch, claimToken: FieldValue.delete() }); return true; }
      return false;
    }
    tx.update(ref, { ...jobPatch, claimToken: FieldValue.delete() });
    if (turn.latestMessageId === job.messageId) applyChatStateWrite(tx, state, statePatch);
    writeConversationTurn(tx, prepared, { lockJobId: FieldValue.delete(), lockClaimToken: FieldValue.delete(),
      lockedAt: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() },
      !prepared.legacy.exists || prepared.legacyOwned && prepared.legacy.data()?.lockJobId === job.id && prepared.legacy.data()?.lockClaimToken === job.claimToken);
    return true;
  });
}

async function recoverExpiredAiJob(jobId: string) {
  const outcome = await adminDb.runTransaction(async tx => {
    const ref = adminDb.collection("jobs").doc(jobId), snapshot = await tx.get(ref), row = snapshot.data();
    if (!snapshot.exists || row?.type !== JOB_TYPE || row.status !== "processing" ||
        (toDate(row.lockedAt)?.getTime() || 0) > Date.now() - LOCK_TTL_MS) return { kind: "unchanged" } as const;
    const identity = crmObservationIdentity(row);
    const modern = row.executionProtocolVersion === 1 && row.claimGeneration === observationSnapshotVersion(snapshot.createTime) &&
      typeof row.claimToken === "string" && /^[a-f0-9-]{36}$/.test(row.claimToken) && typeof row.claimChatGeneration?.isEqual === "function";
    const markReview = () => tx.update(ref, { status: "reconciliation_required", lockedAt: null, claimToken: FieldValue.delete(),
      lastReasonCode: "interrupted_execution_requires_reconciliation", updatedAt: FieldValue.serverTimestamp() });
    if (!identity) { markReview(); return { kind: "review" } as const; }
    let state: Awaited<ReturnType<typeof prepareChatStateWrite>>, turn: Awaited<ReturnType<typeof prepareConversationTurn>>;
    try {
      [state, turn] = await Promise.all([
        prepareChatStateWrite(tx, identity.tenantId, identity.chatId, modern ? { expectedChatGeneration: row.claimChatGeneration } : undefined),
        prepareConversationTurn(tx, identity.tenantId, identity.chatId),
      ]);
    } catch (error) {
      if (!(error instanceof ChatStateContextError || error instanceof ChatStateIdentityError) &&
          !(error instanceof Error && ["AI_TURN_IDENTITY_CONFLICT", "AI_TURN_LEGACY_IDENTITY_CONFLICT"].includes(error.message))) throw error;
      markReview(); return { kind: "review" } as const;
    }
    if (aiCommercialSelectionId(state.chat.data()) !== (row.claimCommercialSelectionId ?? null)) {
      markReview(); return { kind: "review" } as const;
    }
    const job: ClaimedJob = { id: jobId, ...identity, attempts: row.attempts, maxAttempts: row.maxAttempts || DEFAULT_MAX_ATTEMPTS,
      originNotAfter: observationSnapshotVersion(snapshot.createTime), claimToken: row.claimToken, chatGeneration: row.claimChatGeneration,
      commercialSelectionId: row.claimCommercialSelectionId ?? null };
    const result = modern ? recordedExecutionResult(row, job) : null;
    if (result) return { kind: "result", job, result } as const;
    const ownsTurn = modern && turn.snapshot.data()?.lockJobId === jobId && turn.snapshot.data()?.lockClaimToken === row.claimToken;
    if (modern && row.executionPhase === "claimed" && ownsTurn) {
      tx.update(ref, { status: "pending", availableAt: new Date(), lockedAt: null, claimToken: FieldValue.delete(),
        executionPhase: "admitted", recoveryReason: "interrupted_before_execution", recoveredAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    } else {
      markReview();
      if (turn.snapshot.data()?.latestMessageId === identity.messageId) applyChatStateWrite(tx, state, chatStateProcessingPatch({
        ...identity, jobId, jobStatus: "reconciliation_required", decisionReason: "interrupted_execution_requires_reconciliation",
        decisionReasonCode: "interrupted_execution_requires_reconciliation" }));
    }
    if (ownsTurn) writeConversationTurn(tx, turn, { lockJobId: FieldValue.delete(), lockClaimToken: FieldValue.delete(), lockedAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp() }, !turn.legacy.exists || turn.legacyOwned && turn.legacy.data()?.lockJobId === jobId && turn.legacy.data()?.lockClaimToken === row.claimToken);
    return { kind: modern && row.executionPhase === "claimed" && ownsTurn ? "requeued" : "review" } as const;
  });
  if (outcome.kind === "result") return await finalizeSuccessfulJob(outcome.job, outcome.result.decision, outcome.result.reason) ? "completed" : "unchanged";
  return outcome.kind;
}

async function recoverExpiredAiJobs(limit: number) {
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined, recovered = 0;
  do {
    let query = adminDb.collection("jobs").where("type", "==", JOB_TYPE).where("status", "==", "processing").orderBy("__name__").limit(100);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    for (const doc of page.docs) {
      if ((toDate(doc.data().lockedAt)?.getTime() || 0) > Date.now() - LOCK_TTL_MS) continue;
      if (await recoverExpiredAiJob(doc.id) !== "unchanged") recovered++;
      if (recovered >= limit) return;
    }
    if (page.size < 100) return;
    cursor = page.docs[page.docs.length - 1];
  } while (cursor);
}

async function queueTelemetry(effect: () => Promise<unknown>) {
  try { await effect(); } catch { console.error("Falha de observabilidade da fila de IA; resultado persistido preservado."); }
}

function computeRetryDelayMs(attempts: number) {
  const multiplier = Math.pow(2, Math.max(0, attempts - 1));
  return Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * multiplier);
}

async function finalizeSuccessfulJob(
  job: ClaimedJob,
  decision: "respond" | "ask_more" | "handoff" | "skip",
  reason: string
) {
  const reasonCode = normalizeReasonCode(reason, "decision_recorded");
  const committed = await commitJobFinalization(job,
      {
        status: "done",
        decision,
        decisionReason: reason,
        lastReasonCode: reasonCode,
        lastErrorCode: null,
        lockedAt: null,
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
    chatStateProcessingPatch({
      tenantId: job.tenantId,
      chatId: job.chatId,
      jobId: job.id,
      messageId: job.messageId,
      jobStatus: "done",
      decision,
      decisionReason: reason,
      decisionReasonCode: reasonCode,
      lastError: null,
      lastErrorCode: null,
    }),
  );
  if (committed) await queueTelemetry(() => recordQueueMetrics({ tenantId: job.tenantId, claimed: 1, processed: 1,
    decision, skipped: decision === "skip" ? 1 : 0, reasonCode }));
  return committed;
}

async function finalizeFailedJob(job: ClaimedJob, error: unknown) {
  const classification = classifyAiQueueError(error);
  const message = classification.message;

  const canRetry = job.attempts < job.maxAttempts && isRetryableQueueErrorCode(classification.errorCode);
  const retryDelayMs = computeRetryDelayMs(job.attempts);

  const committed = await commitJobFinalization(job,
      {
        status: canRetry ? "retrying" : "dead_letter",
        lockedAt: null,
        availableAt: canRetry ? new Date(Date.now() + retryDelayMs) : null,
        lastError: message,
        lastErrorCode: classification.errorCode,
        lastReasonCode: classification.reasonCode,
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
    chatStateProcessingPatch({
      tenantId: job.tenantId,
      chatId: job.chatId,
      jobId: job.id,
      messageId: job.messageId,
      jobStatus: canRetry ? "retrying" : "dead_letter",
      decisionReason: canRetry ? "job_retry_scheduled" : "job_failed_dead_letter",
      decisionReasonCode: classification.reasonCode,
      lastError: message,
      lastErrorCode: classification.errorCode,
    }),
  );
  if (committed) await queueTelemetry(async () => {
    await recordQueueMetrics({ tenantId: job.tenantId, claimed: 1, failed: 1, retried: canRetry ? 1 : 0,
      deadLetter: canRetry ? 0 : 1, reasonCode: classification.reasonCode, errorCode: classification.errorCode });
    await Promise.all([syncRecurringProviderAlerts(job.tenantId, classification.errorCode), syncDeadLetterAlert(job.tenantId)]);
  });

  return {
    canRetry: committed && canRetry,
    committed,
    classification,
  };
}

async function processOneClaimedJob(job: ClaimedJob) {
  const startedAt = Date.now();
  try {
    if (!await advanceExecution(job)) return { ok: false, retried: false, deadLetter: false, skipped: true };
    // CRM intelligence is independent from automatic replies. This preserves
    // commercial facts even when the tenant has the response agent paused.
    const { readPreparedRelationshipResponse } = await import("./relationship-plan");
    const preparedResponse = job.hasPreparedRelationshipResponse ? await withAiExecutionAuthority(job, () => readPreparedRelationshipResponse(job)) : null;
    const relationshipFence = preparedResponse?.fence || (job.commercialSelectionId ? await getRelationshipConversationFence({ tenantId: job.tenantId, chatId: job.chatId, messageId: job.messageId }) : null);
    const supportSourceChanged = !preparedResponse && relationshipFence && versionAfter(observationSnapshotVersion(relationshipFence.messageVersion), job.originNotAfter);
    const crmObservation = relationshipFence ? null : await enqueueConversationCommercialObservation({
      tenantId: job.tenantId,
      chatId: job.chatId,
      messageId: job.messageId,
      actorId: "crm_conversation_observer",
      actorName: "Inteligencia Comercial Altum",
      source: "inbound_message",
      originNotAfter: job.originNotAfter,
    });
    if (crmObservation && crmObservation.status !== "skipped") await processConversationCommercialObservationJobs({ jobId: crmObservation.jobId, limit: 1 }).catch((error) => {
      console.error("Falha ao processar observacao inbound para CRM:", error);
    });
    const result = supportSourceChanged || crmObservation?.status === "skipped" ? { decision: "skip" as const, reason: "source_changed_since_admission" } : await withAiExecutionAuthority(job, () => handleIncomingMessage({
      tenantId: job.tenantId,
      chatId: job.chatId,
      messageId: job.messageId,
      ...(relationshipFence ? { relationshipFence } : {}),
      ...(preparedResponse ? { preparedRelationshipResponseOnly: true } : {}),
    }));

    if (!await advanceExecution(job, result)) return { ok: false, retried: false, deadLetter: false, skipped: true };
    const committed = await finalizeSuccessfulJob(job, result.decision, result.reason);
    if (!committed) return { ok: false, retried: false, deadLetter: false, skipped: true };
    await queueTelemetry(() => updateAiWorkerHealth({
      status: "healthy",
      source: "process_one_claimed_job",
      durationMs: Date.now() - startedAt,
      claimed: 1,
      processed: 1,
      retried: 0,
      deadLetter: 0,
    }));

    return {
      ok: true,
      retried: false,
      deadLetter: false,
      skipped: result.decision === "skip",
    };
  } catch (error) {
    if (error instanceof AiExecutionAuthorityError || error instanceof HandlerContinuationReviewError || error instanceof AiOutboundContextChanged) {
      const reason = error instanceof HandlerContinuationReviewError ? "handler_continuation_review"
        : error instanceof AiOutboundContextChanged ? "outbound_context_changed" : "execution_authority_revoked";
      await commitJobFinalization(job, { status: "reconciliation_required", lockedAt: null,
        lastReasonCode: reason, updatedAt: FieldValue.serverTimestamp() },
        chatStateProcessingPatch({ ...job, jobId: job.id, jobStatus: "reconciliation_required", decisionReason: reason }));
      return { ok: false, retried: false, deadLetter: false, skipped: true };
    }
    const failed = await finalizeFailedJob(job, error);
    await queueTelemetry(() => updateAiWorkerHealth({
      status: failed.classification.errorCode === "auth_invalid" || failed.classification.errorCode === "quota_exceeded"
        ? "degraded"
        : "down",
      source: "process_one_claimed_job",
      durationMs: Date.now() - startedAt,
      claimed: 1,
      failed: 1,
      retried: failed.canRetry ? 1 : 0,
      deadLetter: failed.committed && !failed.canRetry ? 1 : 0,
      lastErrorCode: failed.classification.errorCode,
      lastErrorMessage: failed.classification.message,
    }));
    console.error("Erro ao processar job de IA:", {
      jobId: job.id,
      tenantId: job.tenantId,
      chatId: job.chatId,
      messageId: job.messageId,
      error,
    });

    return {
      ok: false,
      retried: failed.canRetry,
      deadLetter: failed.committed && !failed.canRetry,
      skipped: false,
    };
  }
}

export async function processAiJobNow(jobId: string) {
  return withoutAiExecutionAuthority(() => processAiJobNowInWorker(jobId));
}

async function processAiJobNowInWorker(jobId: string) {
  const normalizedJobId = String(jobId || "").trim();
  if (!normalizedJobId) return null;

  try {
    const existing = (await adminDb.collection("jobs").doc(normalizedJobId).get()).data();
    if (existing?.type === JOB_TYPE && ["done", "retrying", "dead_letter", "reconciliation_required"].includes(existing.status)) {
      try { await resumeConfirmedHandoffEffects({ tenantId: existing.tenantId, chatId: existing.chatId, messageId: existing.messageId }); }
      catch (error) { if (!(error instanceof HandlerContinuationReviewError)) throw error; }
    }
    if (existing?.type === JOB_TYPE && existing.status === "processing" &&
      (toDate(existing.lockedAt)?.getTime() || 0) <= Date.now() - LOCK_TTL_MS) {
      await recoverExpiredAiJob(normalizedJobId);
    }
    if (existing?.type === JOB_TYPE && existing.preparedRelationshipResponse?.planId) {
      const { recoverRelationshipResponsePlan } = await import("./relationship-plan");
      await recoverRelationshipResponsePlan(existing.preparedRelationshipResponse.planId);
    }
    const claimed = await claimJob(normalizedJobId);
    if (!claimed) return null;

    const result = await processOneClaimedJob(claimed);
    return {
      jobId: normalizedJobId,
      ...result,
    };
  } catch (error) {
    console.error("Erro ao processar job especifico de IA:", {
      jobId: normalizedJobId,
      error,
    });
    return null;
  }
}

export async function processAiJobAfterSettle(
  jobId: string,
  options?: { source?: string; debounceMs?: number; safetyMarginMs?: number }
) {
  const debounceMs = resolveConversationDebounceMs({
    source: options?.source,
    overrideMs: options?.debounceMs,
    configuredMs: process.env.ALTUM_AI_CONVERSATION_DEBOUNCE_MS,
  });
  const safetyMarginMs = Math.min(2_000, Math.max(100, options?.safetyMarginMs ?? 350));
  const normalizedJobId = jobId.trim();
  const scheduledJob = normalizedJobId
    ? await adminDb.collection("jobs").doc(normalizedJobId).get().catch(() => null)
    : null;
  const row = scheduledJob?.data();
  const availableAtMs = row?.type === JOB_TYPE && row.status === "pending" ? toDate(row.availableAt)?.getTime() ?? null : null;
  const waitMs = remainingConversationSettleMs({ debounceMs, safetyMarginMs, availableAtMs, nowMs: Date.now() });
  if (waitMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  }

  if (options?.source === "webhook_whatsapp" && normalizedJobId) {
    // Never launch a cross-tenant drain for a busy WhatsApp turn. Recheck
    // only the same still-pending job if another turn temporarily owns the
    // chat. The transactional claim remains the sole authority to execute.
    const start = Date.now();
    for (const pause of [0, 450, 1100, 2400, 4500, 7000]) {
      if (pause) await new Promise<void>(resolve => setTimeout(resolve, pause));
      const direct = await processAiJobNow(normalizedJobId);
      if (direct) {
        console.info("[whatsapp-inbound] settled", {
          durationMs: Date.now() - start, ok: direct.ok, skipped: direct.skipped, retried: direct.retried,
        });
        return direct;
      }
      const current = (await adminDb.collection("jobs").doc(normalizedJobId).get()).data();
      if (current?.type !== JOB_TYPE || current.status !== "pending") return null;
    }
    console.warn("[whatsapp-inbound] still pending after targeted retries");
    return null;
  }

  const direct = await processAiJobNow(jobId);
  if (direct) return direct;
  await kickAiQueueNow({ limit: 8, drain: true, maxBatches: 4, timeoutMs: 18_000 });
  return null;
}

export async function processAiQueue(options?: {
  limit?: number;
  drain?: boolean;
  maxBatches?: number;
}): Promise<ProcessAiQueueResult> {
  return withoutAiExecutionAuthority(() => processAiQueueInWorker(options));
}

async function processAiQueueInWorker(options?: { limit?: number; drain?: boolean; maxBatches?: number }): Promise<ProcessAiQueueResult> {
  const startedAt = Date.now();
  const requested = Math.min(100, Math.max(1, options?.limit || DEFAULT_BATCH_LIMIT));
  const drain = options?.drain === true;
  const maxBatches = Math.min(12, Math.max(1, options?.maxBatches || 4));

  const result: ProcessAiQueueResult = {
    requested,
    claimed: 0,
    processed: 0,
    retried: 0,
    deadLetter: 0,
    failed: 0,
    skipped: 0,
    batches: 0,
  };

  try {
    // Lazy loading avoids an initialization cycle with the original enqueue service.
    const { recoverInboundAdmissions } = await import("@/lib/server/messaging/inbound-admission");
    await recoverInboundAdmissions(requested);
    await recoverExpiredAiJobs(requested);
    // Terminal incoming roots do not appear in the claim queue. Their confirmed
    // handoff tails still have an observation-only, receipt-backed recovery path.
    await processPendingHandoffFinalizations({ limit: requested });
    const { recoverPendingRelationshipResponses } = await import("./relationship-plan");
    await recoverPendingRelationshipResponses({ limit: requested });
    for (let batch = 0; batch < maxBatches; batch += 1) {
      let claimedInBatch = 0;
      result.batches += 1;

      for (let i = 0; i < requested; i += 1) {
        const candidates = await listClaimableJobs(1);
        const candidate = candidates[0];
        if (!candidate) break;

        const claimed = await claimJob(candidate.id);
        if (!claimed) continue;

        claimedInBatch += 1;
        result.claimed += 1;

        const jobResult = await processOneClaimedJob(claimed);
        if (jobResult.ok) {
          result.processed += 1;
          if (jobResult.skipped) result.skipped += 1;
          continue;
        }

        result.failed += 1;
        if (jobResult.retried) result.retried += 1;
        if (jobResult.deadLetter) result.deadLetter += 1;
      }

      if (!drain || claimedInBatch === 0) break;
    }

    await updateAiWorkerHealth({
      status: result.failed > 0 || result.deadLetter > 0 ? "degraded" : "healthy",
      source: "process_ai_queue",
      durationMs: Date.now() - startedAt,
      claimed: result.claimed,
      processed: result.processed,
      failed: result.failed,
      retried: result.retried,
      deadLetter: result.deadLetter,
    });

    return result;
  } catch (error) {
    const classification = classifyAiQueueError(error);
    await updateAiWorkerHealth({
      status: "down",
      source: "process_ai_queue",
      durationMs: Date.now() - startedAt,
      claimed: result.claimed,
      processed: result.processed,
      failed: result.failed + 1,
      retried: result.retried,
      deadLetter: result.deadLetter,
      lastErrorCode: classification.errorCode,
      lastErrorMessage: classification.message,
    });
    throw error;
  }
}

export async function kickAiQueueNow(options?: KickAiQueueNowOptions) {
  const timeoutMs = Math.min(30_000, Math.max(2_000, options?.timeoutMs || 18_000));

  try {
    let timeoutId: NodeJS.Timeout | null = null;
    const timeoutPromise = new Promise<ProcessAiQueueResult>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error("Timeout ao tentar processar fila de IA inline."));
      }, timeoutMs);
    });

    const queuePromise = processAiQueue({
      limit: options?.limit,
      drain: options?.drain,
      maxBatches: options?.maxBatches,
    });

    const result = await Promise.race([queuePromise, timeoutPromise]);
    if (timeoutId) clearTimeout(timeoutId);
    return result;
  } catch (error) {
    console.error("Erro ao processar fila de IA inline:", error);
    return null;
  }
}

export function triggerAiQueueWorker(options?: { limit?: number; drain?: boolean }) {
  void processAiQueue(options).catch((error) => {
    console.error("Erro no worker assincrono local da fila de IA:", error);
  });

  // Tenta mais de uma vez porque alguns providers/webhooks ainda chegam com consistencia eventual
  // e uma segunda passada curta ajuda a capturar jobs que acabaram de ser gravados.
  for (const delayMs of [1500, 5000]) {
    setTimeout(() => {
      void processAiQueue(options).catch((error) => {
        console.error("Erro no retry local da fila de IA:", error);
      });
    }, delayMs);
  }

  const baseUrl =
    String(process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "").trim() ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
  const token =
    String(process.env.AI_JOBS_PROCESS_TOKEN || "").trim() ||
    String(process.env.CRON_SECRET || "").trim();

  if (!baseUrl || !token) return;

  const limit = Math.min(100, Math.max(1, options?.limit || DEFAULT_BATCH_LIMIT));
  const drain = options?.drain === true ? "&drain=1" : "";
  const url = `${baseUrl.replace(/\/$/, "")}/api/internal/jobs/ai/process?limit=${limit}${drain}`;

  void fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
  }).catch((error) => {
    console.error("Erro ao acionar endpoint interno da fila de IA:", error);
  });
}

export const AI_QUEUE_JOB_TYPE = JOB_TYPE;
