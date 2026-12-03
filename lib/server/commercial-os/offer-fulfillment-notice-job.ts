import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getCommercialAction, proposeCommercialAction } from "./action-store";
import { commercialOsOutboundJobCertificate } from "./activation-readiness";
import { getCommercialCaseContext } from "./case-context";
import { executeCommercialTextAction, projectAcceptedCommercialTextAction } from "./text-executor";
import { getActiveOperatingPlan } from "./operating-plan";
import { offerFulfillmentConfirmationDigest,
  type OfferFulfillmentConfirmationProof } from "./offer-fulfillment-confirmation";

type NoticeJobStatus = "pending" | "processing" | "retry" | "awaiting_approval" |
  "completed" | "projection_pending" | "needs_attention" | "superseded";

export type OfferFulfillmentNoticeJob = {
  commercialFulfillmentNoticeJobSchema: 1;
  tenantId: string;
  caseId: string;
  taskId: string;
  reviewId: string;
  jobId: string;
  chatId: string;
  leadId: string;
  reviewerId: string;
  fulfillmentKind: "appointment" | "proposal";
  offerId: string;
  sourceHash: string;
  proof: OfferFulfillmentConfirmationProof;
  text: string;
  status: NoticeJobStatus;
  attempts: number;
  planVersionId: string;
  planRevision: number;
  actionId?: string;
  leaseToken?: string;
  leaseUntilMs?: number;
  nextAttemptAtMs?: number;
  createdAt: unknown;
  updatedAt: unknown;
};

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function noticeActionId(job: OfferFulfillmentNoticeJob): string {
  const change = job.proof?.appointmentChange;
  return `fulfillment_confirmation_${offerFulfillmentConfirmationDigest(job.tenantId, job.caseId, job.taskId,
    ...(change ? [change.version] : []))}`;
}

async function appointmentNoticeWasSuperseded(job: OfferFulfillmentNoticeJob, db: Firestore) {
  if (job.fulfillmentKind !== "appointment") return false;
  const appointment = (await db.collection("appointments").doc(id(job.proof.applicationRecordId, "appointment_id")).get()).data();
  return appointment?.tenantId === job.tenantId && appointment.commercialOsReviewId === job.reviewId &&
    appointment.commercialCaseId === job.caseId && appointment.commercialTaskId === job.taskId &&
    appointment.commercialAppointmentScheduleVersion !== job.proof.appointmentChange?.version;
}

function errorCode(error: unknown): { code: string; retryable: boolean } {
  const value = error as { message?: unknown; code?: unknown; name?: unknown } | null;
  const message = typeof value?.message === "string" ? value.message : "";
  if (message === "conversation_dispatch_in_progress") return { code: message, retryable: true };
  if ([4, 8, 10, 13, 14].includes(Number(value?.code)) ||
      typeof value?.code === "string" &&
        ["DEADLINE_EXCEEDED", "RESOURCE_EXHAUSTED", "ABORTED", "INTERNAL", "UNAVAILABLE"].includes(value.code) ||
      ["AbortError", "TimeoutError"].includes(String(value?.name || "")) || message === "fetch failed") {
    return { code: "fulfillment_notice_transient_error", retryable: true };
  }
  return { code: /^[a-z][a-z0-9_]{2,120}$/.test(message) ? message : "fulfillment_notice_error",
    retryable: false };
}

async function claimJob(ref: FirebaseFirestore.DocumentReference, nowMs: number, db: Firestore) {
  const token = randomUUID();
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref), job = snapshot.data() as OfferFulfillmentNoticeJob | undefined;
    if (!job || job.jobId !== ref.id || job.commercialFulfillmentNoticeJobSchema !== 1) {
      throw new Error("fulfillment_notice_job_not_found");
    }
    const claimable = ["pending", "awaiting_approval"].includes(job.status) ||
      job.status === "retry" && Number(job.nextAttemptAtMs) <= nowMs ||
      job.status === "processing" && Number(job.leaseUntilMs) <= nowMs;
    if (!claimable) throw new Error("fulfillment_notice_job_not_claimable");
    tx.update(ref, { status: "processing", leaseToken: token, leaseUntilMs: nowMs + 5 * 60_000,
      attempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    return { job, token, attempts: Number(job.attempts || 0) + 1 };
  });
}

async function finishJob(ref: FirebaseFirestore.DocumentReference, input: { token: string;
  status: Exclude<NoticeJobStatus, "processing">; actionId?: string; result?: string;
  nextAttemptAtMs?: number }, db: Firestore) {
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref), job = snapshot.data();
    if (!job || job.status !== "processing" || job.leaseToken !== input.token) {
      throw new Error("fulfillment_notice_job_lease_lost");
    }
    tx.update(ref, { status: input.status, leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(),
      nextAttemptAtMs: input.nextAttemptAtMs ?? FieldValue.delete(),
      ...(input.actionId ? { actionId: input.actionId } : {}),
      ...(input.result ? { lastResult: input.result.slice(0, 160) } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      ...(input.status === "completed" ? { completedAt: FieldValue.serverTimestamp() } : {}) });
  });
}

/** Turns one human-confirmed CRM application into one causally bound WhatsApp action. */
export async function runOfferFulfillmentNoticeJob(input: { jobId: string; nowMs?: number },
  dependencies: { db?: Firestore; execute?: typeof executeCommercialTextAction } = {}) {
  const db = dependencies.db ?? adminDb, jobId = id(input.jobId, "job_id"), nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(nowMs)) throw new Error("invalid_fulfillment_notice_time");
  const ref = db.collection("commercial_os_fulfillment_notice_jobs_v1").doc(jobId);
  const initial = (await ref.get()).data() as OfferFulfillmentNoticeJob | undefined;
  if (initial?.status === "superseded") return { status: "superseded" as const };
  if (initial?.status === "completed") {
    return { status: "completed" as const, actionId: initial.actionId || noticeActionId(initial) };
  }
  if (initial?.status === "projection_pending") {
    return { status: "projection_pending" as const, actionId: initial.actionId || noticeActionId(initial) };
  }
  const claim = await claimJob(ref, nowMs, db);
  const { job } = claim;
  try {
    const actionId = noticeActionId(job);
    const target = { tenantId: job.tenantId, caseId: job.caseId, actionId };
    const existing = await getCommercialAction(target, db);
    if (existing && ["accepted", "delivered"].includes(existing.status)) {
      await projectAcceptedCommercialTextAction(target);
      await finishJob(ref, { token: claim.token, status: "completed", actionId,
        result: `action_${existing.status}` }, db);
      return { status: "completed" as const, actionId };
    }
    if (existing?.status !== "uncertain" && existing?.status !== "dispatching" &&
        await appointmentNoticeWasSuperseded(job, db)) {
      await finishJob(ref, { token: claim.token, status: "superseded", result: "appointment_notice_superseded" }, db);
      return { status: "superseded" as const };
    }
    const expectedActivationCertificateId = await commercialOsOutboundJobCertificate(job.tenantId, job.createdAt, db);
    const [context, activePlan, chat] = await Promise.all([
      getCommercialCaseContext({ tenantId: job.tenantId, caseId: job.caseId }, db),
      getActiveOperatingPlan({ tenantId: job.tenantId }, db),
      db.collection("chats").doc(job.chatId).get(),
    ]);
    if (!context.active || context.owner?.kind !== "human" || context.owner.id !== job.reviewerId) {
      throw new Error("fulfillment_notice_owner_changed");
    }
    if (!activePlan || activePlan.plan.versionId !== job.planVersionId ||
        activePlan.revision !== job.planRevision) throw new Error("stale_operating_plan");
    const role = [...activePlan.plan.roles]
      .filter((item) => item.assignees.some((assignee) =>
        assignee.kind === "human" && assignee.id === job.reviewerId) && item.actions.send_text !== "deny")
      .sort((left, right) => (left.actions.send_text === "execute" ? 0 : 1) -
        (right.actions.send_text === "execute" ? 0 : 1) || left.roleId.localeCompare(right.roleId))[0];
    if (!role) throw new Error("fulfillment_notice_sender_not_authorized");
    const chatData = chat.data(), targetId = String(chatData?.contactPhone || "").replace(/\D/g, "");
    if (chatData?.tenantId !== job.tenantId || chatData.leadId !== job.leadId || chat.id !== job.chatId || !targetId) {
      throw new Error("fulfillment_notice_chat_changed");
    }
    const proposal = await proposeCommercialAction({ tenantId: job.tenantId, caseId: job.caseId,
      actionId, expectedVersion: context.version, kind: "send_text", targetId, text: job.text,
      expectedActivationCertificateId,
      requestedBy: { kind: "human", id: job.reviewerId }, roleId: role.roleId,
      offerFulfillmentConfirmationProof: job.proof }, db);
    const action = proposal.action;
    if (action.authority === "propose" && action.approvalStatus !== "approved") {
      await finishJob(ref, { token: claim.token, status: "awaiting_approval", actionId,
        result: "awaiting_action_approval" }, db);
      return { status: "awaiting_approval" as const, actionId };
    }
    if (action.status !== "proposed") {
      if (["accepted", "delivered"].includes(action.status)) {
        await finishJob(ref, { token: claim.token, status: "completed", actionId,
          result: `action_${action.status}` }, db);
        return { status: "completed" as const, actionId };
      }
      throw new Error(`fulfillment_notice_action_${action.status}`);
    }
    const sent = await (dependencies.execute ?? executeCommercialTextAction)(target);
    if (sent.status === "failed_preflight" && await appointmentNoticeWasSuperseded(job, db)) {
      await finishJob(ref, { token: claim.token, status: "superseded", actionId, result: "appointment_notice_superseded" }, db);
      return { status: "superseded" as const, actionId };
    }
    const status = sent.status === "accepted" ? "completed" : sent.status === "projection_pending"
      ? "projection_pending" : "needs_attention";
    await finishJob(ref, { token: claim.token, status, actionId, result: sent.status }, db);
    return { status, actionId, sendStatus: sent.status };
  } catch (error) {
    const failure = errorCode(error), retry = failure.retryable && claim.attempts < 4;
    if (failure.code === "appointment_notice_superseded") {
      await finishJob(ref, { token: claim.token, status: "superseded", result: failure.code }, db);
      return { status: "superseded" as const };
    }
    await finishJob(ref, { token: claim.token, status: retry ? "retry" : "needs_attention",
      result: failure.code, ...(retry ? { nextAttemptAtMs: Date.now() + Math.min(120_000,
        15_000 * 2 ** (claim.attempts - 1)) } : {}) }, db);
    return { status: retry ? "retry" as const : "needs_attention" as const,
      errorCode: failure.code };
  }
}

/** Bounded global sweep; action claim still revalidates tenant, plan, case, record and destination. */
export async function runOfferFulfillmentNoticePass(input: { limit?: number; nowMs?: number } = {},
  dependencies: { db?: Firestore; runItem?: typeof runOfferFulfillmentNoticeJob } = {}) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") {
    return { status: "disabled" as const, attempted: 0, results: [] };
  }
  const db = dependencies.db ?? adminDb, limit = input.limit ?? 5, nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20 || !Number.isSafeInteger(nowMs)) {
    throw new Error("invalid_fulfillment_notice_pass");
  }
  const collection = db.collection("commercial_os_fulfillment_notice_jobs_v1");
  const [ready, expired] = await Promise.all([
    collection.where("status", "in", ["pending", "retry", "awaiting_approval"]).limit(limit).get(),
    collection.where("status", "==", "processing").where("leaseUntilMs", "<=", nowMs).limit(limit).get(),
  ]);
  const rows = [...expired.docs, ...ready.docs]
    .filter((row, index, all) => all.findIndex((item) => item.id === row.id) === index)
    .filter((row) => row.data().status !== "retry" || Number(row.data().nextAttemptAtMs) <= nowMs)
    .slice(0, limit);
  const results = [];
  for (const row of rows) {
    results.push({ jobId: row.id,
      result: await (dependencies.runItem ?? runOfferFulfillmentNoticeJob)({ jobId: row.id, nowMs }) });
  }
  return { status: "processed" as const, attempted: rows.length, results };
}
