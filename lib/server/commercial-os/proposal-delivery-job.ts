import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { conversationMessageReference } from "@/lib/server/crm/observation-receipt-identity";
import { getCommercialAction, proposeCommercialAction } from "./action-store";
import { commercialOsOutboundJobCertificate } from "./activation-readiness";
import { getCommercialCaseContext } from "./case-context";
import { executeCommercialTextAction, projectAcceptedCommercialTextAction } from "./text-executor";
import { getActiveOperatingPlan } from "./operating-plan";
import { proposalDeliveryDigest, type ProposalDeliveryProof } from "./proposal-delivery-contract";

type DeliveryJobStatus = "pending" | "processing" | "retry" | "awaiting_approval" |
  "completed" | "projection_pending" | "needs_attention";

type ProposalDeliveryJob = {
  commercialProposalDeliveryJobSchema: 1; tenantId: string; proposalId: string;
  approvalId: string; jobId: string; caseId: string; taskId: string; chatId: string;
  leadId: string; reviewerId: string; offerId: string; offerSourceHash: string;
  proof: ProposalDeliveryProof; text: string; status: DeliveryJobStatus; attempts: number;
  planVersionId: string; planRevision: number; actionId?: string; leaseToken?: string;
  leaseUntilMs?: number; nextAttemptAtMs?: number;
  createdAt?: unknown;
};

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function actionId(job: ProposalDeliveryJob): string {
  return `proposal_delivery_${proposalDeliveryDigest(job.tenantId, job.proposalId, job.approvalId)}`;
}

async function claim(ref: FirebaseFirestore.DocumentReference, nowMs: number, db: Firestore) {
  const token = randomUUID();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref), job = snap.data() as ProposalDeliveryJob | undefined;
    if (!job || job.jobId !== ref.id || job.commercialProposalDeliveryJobSchema !== 1) {
      throw new Error("proposal_delivery_job_not_found");
    }
    const claimable = ["pending", "awaiting_approval"].includes(job.status) ||
      job.status === "retry" && Number(job.nextAttemptAtMs) <= nowMs ||
      job.status === "processing" && Number(job.leaseUntilMs) <= nowMs;
    if (!claimable) throw new Error("proposal_delivery_job_not_claimable");
    tx.update(ref, { status: "processing", leaseToken: token, leaseUntilMs: nowMs + 5 * 60_000,
      attempts: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    return { job, token, attempts: Number(job.attempts || 0) + 1 };
  });
}

async function finish(ref: FirebaseFirestore.DocumentReference, input: { token: string;
  status: Exclude<DeliveryJobStatus, "processing">; actionId?: string; result: string;
  nextAttemptAtMs?: number }, db: Firestore) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref), job = snap.data();
    if (!job || job.status !== "processing" || job.leaseToken !== input.token) {
      throw new Error("proposal_delivery_job_lease_lost");
    }
    tx.update(ref, { status: input.status, leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(),
      nextAttemptAtMs: input.nextAttemptAtMs ?? FieldValue.delete(), lastResult: input.result.slice(0, 160),
      ...(input.actionId ? { actionId: input.actionId } : {}),
      ...(input.status === "completed" ? { completedAt: FieldValue.serverTimestamp() } : {}),
      updatedAt: FieldValue.serverTimestamp() });
  });
}

export async function finalizeProposalDelivery(input: { tenantId: string; caseId: string;
  actionId: string }, db: Firestore = adminDb) {
  const action = await getCommercialAction(input, db), proof = action?.proposalDeliveryProof;
  if (!action || !proof || !["accepted", "delivered"].includes(action.status)) {
    throw new Error("proposal_delivery_action_not_accepted");
  }
  const proposalRef = db.collection("orcamentos").doc(proof.proposalId);
  const jobRef = db.collection("commercial_os_proposal_delivery_jobs_v1").doc(proof.jobId);
  const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(input.tenantId, input.caseId));
  const negotiationRef = proof.revision ? db.collection("commercial_os_proposal_negotiation_reviews_v1")
    .doc(proof.revision.negotiationReviewId) : null;
  const baseProposalRef = proof.revision ? db.collection("orcamentos").doc(proof.revision.baseProposalId) : null;
  const messageId = proposalDeliveryDigest(input.tenantId, input.caseId, input.actionId, "outbound");
  const messageRef = db.collection("messages").doc(messageId);
  return db.runTransaction(async (tx) => {
    const [proposalSnap, jobSnap, messageSnap, caseSnap, negotiationSnap, baseProposalSnap] = await Promise.all([
      tx.get(proposalRef), tx.get(jobRef), tx.get(messageRef), tx.get(caseRef),
      negotiationRef ? tx.get(negotiationRef) : Promise.resolve(null),
      baseProposalRef ? tx.get(baseProposalRef) : Promise.resolve(null),
    ]);
    const proposal = proposalSnap.data(), job = jobSnap.data(), message = messageSnap.data();
    const caseData = caseSnap.data();
    const negotiation = negotiationSnap?.data(), baseProposal = baseProposalSnap?.data();
    const delivery = proposal?.commercialDelivery;
    const reference = conversationMessageReference(messageId, messageSnap.createTime);
    const previouslyCompleted = job?.status === "completed" &&
      job.tenantId === input.tenantId && job.caseId === input.caseId && job.actionId === input.actionId &&
      job.proposalId === proof.proposalId && job.approvalId === proof.approvalId &&
      proposal?.tenantId === input.tenantId && delivery?.messageId === messageId &&
      delivery?.actionId === input.actionId && delivery?.contentHash === proof.contentHash;
    if (previouslyCompleted) {
      return { status: (delivery.state === "delivered" ? "delivered" : "sent") as "sent" | "delivered",
        proposalId: proof.proposalId, messageId };
    }
    if (proposal?.tenantId !== input.tenantId || proposal.commercialCaseId !== input.caseId ||
        delivery?.approvalId !== proof.approvalId || delivery?.jobId !== proof.jobId ||
        delivery?.contentHash !== proof.contentHash || job?.tenantId !== input.tenantId ||
        job.caseId !== input.caseId || job.proposalId !== proof.proposalId ||
        job.approvalId !== proof.approvalId || !reference || message?.tenantId !== input.tenantId ||
        message.chatId !== job.chatId || message.commercialActionId !== input.actionId ||
        message.status !== "sent" || caseData?.tenantId !== input.tenantId ||
        caseData.caseId !== input.caseId || proof.revision &&
        (negotiation?.tenantId !== input.tenantId || negotiation.status !== "draft_created" ||
          negotiation.draftProposalId !== proof.proposalId ||
          negotiation.proposalId !== proof.revision.baseProposalId ||
          negotiation.responseId !== proof.revision.responseId ||
          baseProposal?.tenantId !== input.tenantId || baseProposal.status !== "Enviado" ||
          baseProposal.commercialDelivery?.contentHash !== negotiation.proposalContentHash)) {
      throw new Error("proposal_delivery_projection_not_confirmed");
    }
    const now = FieldValue.serverTimestamp(), state = action.status === "delivered" ? "delivered" : "sent";
    tx.update(proposalRef, { status: "Enviado", "commercialDelivery.state": state,
      "commercialDelivery.actionId": input.actionId,
      "commercialDelivery.messageId": messageId,
      "commercialDelivery.messageGeneration": reference.generation,
      "commercialDelivery.providerReference": action.providerReference,
      "commercialDelivery.sentAt": now, updatedAt: now });
    tx.update(caseRef, { activeProposal: { schema: 1, proposalId: proof.proposalId,
      approvalId: proof.approvalId, actionId: input.actionId, messageId, contentHash: proof.contentHash,
      reviewerId: proof.approvedBy, state, activatedAt: now }, updatedAt: now });
    if (proof.revision && negotiationRef && baseProposalRef) {
      tx.update(negotiationRef, { status: "counterproposal_sent", deliveryProposalId: proof.proposalId,
        deliveryActionId: input.actionId, deliveredAt: now, updatedAt: now });
      tx.update(baseProposalRef, { "commercialNegotiation.status": "counterproposal_sent",
        "commercialNegotiation.supersededByProposalId": proof.proposalId,
        "commercialNegotiation.deliveryActionId": input.actionId, updatedAt: now });
    }
    if (job.status !== "completed") tx.update(jobRef, { status: "completed", actionId: input.actionId,
      lastResult: state, completedAt: now, updatedAt: now,
      leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete() });
    return { status: state as "sent" | "delivered", proposalId: proof.proposalId, messageId };
  });
}

function failure(error: unknown): { code: string; retryable: boolean } {
  const value = error as { message?: unknown; code?: unknown; name?: unknown } | null;
  const message = typeof value?.message === "string" ? value.message : "";
  const retryable = [4, 8, 10, 13, 14].includes(Number(value?.code)) ||
    ["AbortError", "TimeoutError"].includes(String(value?.name || "")) || message === "fetch failed";
  return { code: /^[a-z][a-z0-9_]{2,120}$/.test(message) ? message : "proposal_delivery_error",
    retryable };
}

export async function runProposalDeliveryJob(input: { jobId: string; nowMs?: number },
  dependencies: { db?: Firestore; execute?: typeof executeCommercialTextAction } = {}) {
  const db = dependencies.db ?? adminDb, jobId = id(input.jobId, "job_id"), nowMs = input.nowMs ?? Date.now();
  const ref = db.collection("commercial_os_proposal_delivery_jobs_v1").doc(jobId);
  const initial = (await ref.get()).data() as ProposalDeliveryJob | undefined;
  if (initial?.status === "completed") return { status: "completed" as const, actionId: initial.actionId };
  if (initial?.status === "projection_pending") return { status: "projection_pending" as const,
    actionId: initial.actionId };
  const claimed = await claim(ref, nowMs, db), job = claimed.job;
  try {
    const target = { tenantId: job.tenantId, caseId: job.caseId, actionId: actionId(job) };
    const existing = await getCommercialAction(target, db);
    if (existing && ["accepted", "delivered"].includes(existing.status)) {
      await projectAcceptedCommercialTextAction(target);
      const finalized = await finalizeProposalDelivery(target, db);
      return { status: "completed" as const, actionId: target.actionId, finalized };
    }
    const expectedActivationCertificateId = await commercialOsOutboundJobCertificate(job.tenantId, job.createdAt, db);
    const [context, activePlan, chat] = await Promise.all([
      getCommercialCaseContext({ tenantId: job.tenantId, caseId: job.caseId }, db),
      getActiveOperatingPlan({ tenantId: job.tenantId }, db), db.collection("chats").doc(job.chatId).get(),
    ]);
    if (!context.active || context.owner?.kind !== "human" || context.owner.id !== job.reviewerId) {
      throw new Error("proposal_delivery_owner_changed");
    }
    if (!activePlan || activePlan.plan.versionId !== job.planVersionId ||
        activePlan.revision !== job.planRevision) throw new Error("stale_operating_plan");
    const role = [...activePlan.plan.roles].filter((item) => item.assignees.some((assignee) =>
      assignee.kind === "human" && assignee.id === job.reviewerId) && item.actions.send_text !== "deny")
      .sort((left, right) => (left.actions.send_text === "execute" ? 0 : 1) -
        (right.actions.send_text === "execute" ? 0 : 1) || left.roleId.localeCompare(right.roleId))[0];
    if (!role) throw new Error("proposal_delivery_sender_not_authorized");
    const chatData = chat.data(), targetId = String(chatData?.contactPhone || "").replace(/\D/g, "");
    if (chatData?.tenantId !== job.tenantId || chat.id !== job.chatId || !targetId) {
      throw new Error("proposal_delivery_chat_changed");
    }
    const deliveryActionId = target.actionId;
    const proposed = await proposeCommercialAction({ tenantId: job.tenantId, caseId: job.caseId,
      actionId: deliveryActionId, expectedVersion: context.version, kind: "send_text", targetId,
      expectedActivationCertificateId,
      text: job.text, requestedBy: { kind: "human", id: job.reviewerId }, roleId: role.roleId,
      proposalDeliveryProof: job.proof }, db);
    if (proposed.action.authority === "propose" && proposed.action.approvalStatus !== "approved") {
      await finish(ref, { token: claimed.token, status: "awaiting_approval", actionId: deliveryActionId,
        result: "awaiting_action_approval" }, db);
      return { status: "awaiting_approval" as const, actionId: deliveryActionId };
    }
    if (["accepted", "delivered"].includes(proposed.action.status)) {
      const finalized = await finalizeProposalDelivery({ tenantId: job.tenantId, caseId: job.caseId,
        actionId: deliveryActionId }, db);
      return { status: "completed" as const, actionId: deliveryActionId, finalized };
    }
    if (proposed.action.status !== "proposed") throw new Error(`proposal_delivery_action_${proposed.action.status}`);
    const sent = await (dependencies.execute ?? executeCommercialTextAction)(target);
    if (sent.status === "accepted") {
      const finalized = await finalizeProposalDelivery({ tenantId: job.tenantId, caseId: job.caseId,
        actionId: deliveryActionId }, db);
      return { status: "completed" as const, actionId: deliveryActionId, finalized };
    }
    const status = sent.status === "projection_pending" ? "projection_pending" : "needs_attention";
    await finish(ref, { token: claimed.token, status, actionId: deliveryActionId, result: sent.status }, db);
    return { status, actionId: deliveryActionId, sendStatus: sent.status };
  } catch (error) {
    const problem = failure(error), retry = problem.retryable && claimed.attempts < 4;
    await finish(ref, { token: claimed.token, status: retry ? "retry" : "needs_attention",
      result: problem.code, ...(retry ? { nextAttemptAtMs: Date.now() + Math.min(120_000,
        15_000 * 2 ** (claimed.attempts - 1)) } : {}) }, db);
    return { status: retry ? "retry" as const : "needs_attention" as const, errorCode: problem.code };
  }
}

export async function runProposalDeliveryPass(input: { limit?: number; nowMs?: number } = {},
  dependencies: { db?: Firestore; runItem?: typeof runProposalDeliveryJob } = {}) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") {
    return { status: "disabled" as const, attempted: 0, results: [] };
  }
  const db = dependencies.db ?? adminDb, limit = input.limit ?? 5, nowMs = input.nowMs ?? Date.now();
  const collection = db.collection("commercial_os_proposal_delivery_jobs_v1");
  const [ready, expired] = await Promise.all([
    collection.where("status", "in", ["pending", "retry", "awaiting_approval"]).limit(limit).get(),
    collection.where("status", "==", "processing").where("leaseUntilMs", "<=", nowMs).limit(limit).get(),
  ]);
  const rows = [...expired.docs, ...ready.docs]
    .filter((row, index, all) => all.findIndex((item) => item.id === row.id) === index)
    .filter((row) => row.data().status !== "retry" || Number(row.data().nextAttemptAtMs) <= nowMs)
    .slice(0, limit), results = [];
  for (const row of rows) results.push({ jobId: row.id,
    result: await (dependencies.runItem ?? runProposalDeliveryJob)({ jobId: row.id, nowMs }) });
  return { status: "processed" as const, attempted: rows.length, results };
}
