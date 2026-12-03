import { randomUUID } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { getCommercialAction, proposeCommercialAction } from "./action-store";
import { commercialOsOutboundJobCertificate } from "./activation-readiness";
import { getActiveOperatingPlan, operatingPlanRefs } from "./operating-plan";
import { proposalDeliveryDigest } from "./proposal-delivery-contract";
import { matchesProposalQuestionValidity, proposalQuestionAnswerPayloadHash, renderProposalQuestionAnswer,
  type ProposalQuestionAnswerProof } from "./proposal-question-contract";
import { executeCommercialTextAction, projectAcceptedCommercialTextAction } from "./text-executor";

const reviews = "commercial_os_proposal_question_reviews_v1";
const jobs = "commercial_os_proposal_question_jobs_v1";

function documentId(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || value.includes("/")) {
    throw new Error("invalid_proposal_question_review");
  }
  return value;
}

export async function decideProposalQuestion(input: { tenantId: string; answerReviewId: string;
  actorId: string; decisionId: string; expectedRevision: string; decision: "send" | "resolve" },
  db: Firestore = adminDb) {
  const { tenantId, actorId, decision } = input;
  const answerReviewId = documentId(input.answerReviewId), decisionId = documentId(input.decisionId);
  if (!["send", "resolve"].includes(decision)) throw new Error("invalid_proposal_question_review");
  const reviewRef = db.collection(reviews).doc(answerReviewId);
  const jobRef = db.collection(jobs).doc(answerReviewId);
  return db.runTransaction(async (tx) => {
    const row = await tx.get(reviewRef), review = row.data();
    if (review?.tenantId !== tenantId || review.answerReviewId !== answerReviewId) {
      throw new Error("proposal_question_not_found");
    }
    const caseId = documentId(review.caseId);
    const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId));
    const { headRef } = operatingPlanRefs(db, tenantId);
    const [caseSnap, planSnap] = await Promise.all([tx.get(caseRef), tx.get(headRef)]);
    const state = caseSnap.data(), plan = planSnap.data();
    await assertTransactionalTenantAuthority(tx, { tenantId, userId: actorId,
      capability: "respond_inbox", module: "inbox" });
    if (state?.tenantId !== tenantId || state.caseId !== caseId ||
        state.owner?.kind !== "human" || state.owner.id !== actorId) {
      throw new Error("proposal_question_reviewer_not_owner");
    }
    if (review.decisionId === decisionId && review.actorId === actorId && review.decision === decision) {
      return { status: String(review.status), answerReviewId };
    }
    if (!row.updateTime || input.expectedRevision !==
        `${row.updateTime.seconds}:${row.updateTime.nanoseconds}` ||
        !["pending", "needs_human_answer", "needs_attention"].includes(review.status)) {
      throw new Error("stale_proposal_question_review");
    }
    const now = FieldValue.serverTimestamp();
    if (decision === "resolve") {
      tx.update(reviewRef, { status: "resolved", actorId, decisionId, decision, updatedAt: now });
      return { status: "resolved", answerReviewId };
    }
    const source = review.proof as ProposalQuestionAnswerProof;
    if (review.status !== "pending" || typeof review.answerText !== "string" ||
        state.routeActive === false || state.activeProposal?.proposalId !== review.proposalId ||
        state.activeProposal?.responseId !== review.responseId || plan?.tenantId !== tenantId ||
        review.answerHash !== proposalQuestionAnswerPayloadHash(review.answerText, source) ||
        renderProposalQuestionAnswer(source) !== review.answerText) {
      throw new Error("stale_proposal_question_review");
    }
    const event = (await tx.get(caseRef.collection("events")
      .doc(proposalDeliveryDigest(documentId(source.customerSourceId))))).data();
    if (event?.tenantId !== tenantId || event.caseId !== caseId ||
        event.kind !== "customer_message" || event.referenceId !== source.customerMessageId ||
        !Number.isSafeInteger(event.version)) throw new Error("stale_proposal_question_review");
    const newer = await tx.get(caseRef.collection("events").where("version", ">", event.version).limit(40));
    if (newer.size === 40 || newer.docs.some((doc) =>
      ["customer_message", "human_message", "assistant_message"].includes(doc.data().kind))) {
      throw new Error("stale_proposal_question_review");
    }
    if (source.content.validUntil) {
      const settings = await tx.get(db.collection("tenant_settings").doc(tenantId));
      if (!matchesProposalQuestionValidity(source, settings.get("timezone"), Date.now())) {
        tx.update(reviewRef, { status: "needs_human_answer", answerText: null, answerHash: null, updatedAt: now });
        return { status: "needs_human_answer", answerReviewId };
      }
    }
    const proof = { ...source, approvedBy: actorId };
    const actionId = `proposal_answer_${proposalDeliveryDigest(tenantId, answerReviewId)}`;
    tx.create(jobRef, { tenantId, answerReviewId, caseId, chatId: documentId(state.primaryChatId),
      caseVersion: state.version, planVersionId: documentId(plan.activeVersionId),
      planRevision: plan.revision, actionId, proof, text: review.answerText, status: "pending",
      createdAt: now, updatedAt: now });
    tx.update(reviewRef, { status: "approved_for_send", approvedBy: actorId, actorId, decisionId,
      decision, proof, answerHash: proposalQuestionAnswerPayloadHash(review.answerText, proof), updatedAt: now });
    return { status: "approved_for_send", answerReviewId };
  });
}

export async function finalizeProposalQuestion(input: { tenantId: string; caseId: string; actionId: string },
  db: Firestore = adminDb) {
  const action = await getCommercialAction(input, db), proof = action?.proposalQuestionAnswerProof;
  if (!action || !proof || !["accepted", "delivered"].includes(action.status)) {
    throw new Error("proposal_question_send_not_accepted");
  }
  const jobRef = db.collection(jobs).doc(proof.answerReviewId);
  const reviewRef = db.collection(reviews).doc(proof.answerReviewId);
  const messageId = proposalDeliveryDigest(input.tenantId, input.caseId, input.actionId, "outbound");
  return db.runTransaction(async (tx) => {
    const [jobSnap, reviewSnap, messageSnap] = await Promise.all([
      tx.get(jobRef), tx.get(reviewRef), tx.get(db.collection("messages").doc(messageId)),
    ]);
    const job = jobSnap.data(), review = reviewSnap.data(), message = messageSnap.data();
    if (job?.tenantId !== input.tenantId || job.caseId !== input.caseId || job.actionId !== action.actionId ||
        review?.tenantId !== input.tenantId || review.caseId !== input.caseId ||
        message?.tenantId !== input.tenantId || message.chatId !== job.chatId ||
        message.commercialActionId !== action.actionId || message.text !== action.text) {
      throw new Error("proposal_question_projection_not_confirmed");
    }
    if (job.status === "completed") return;
    const now = FieldValue.serverTimestamp();
    tx.update(jobRef, { status: "completed", leaseToken: FieldValue.delete(),
      leaseUntilMs: FieldValue.delete(), updatedAt: now });
    tx.update(reviewRef, { status: "answered", messageId, updatedAt: now });
  });
}

export async function runProposalQuestionJob(answerReviewId: string,
  dependencies: { db?: Firestore; execute?: typeof executeCommercialTextAction } = {}) {
  const db = dependencies.db ?? adminDb, ref = db.collection(jobs).doc(documentId(answerReviewId));
  const token = randomUUID();
  const job = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!data || data.answerReviewId !== ref.id) return null;
    if (!["pending", "awaiting_approval"].includes(data.status) &&
        !(data.status === "processing" && Number(data.leaseUntilMs) <= Date.now())) return null;
    tx.update(ref, { status: "processing", leaseToken: token, leaseUntilMs: Date.now() + 300_000,
      updatedAt: FieldValue.serverTimestamp() });
    return data;
  });
  if (!job) return;
  const proof = job.proof as ProposalQuestionAnswerProof;
  const target = { tenantId: String(job.tenantId), caseId: String(job.caseId), actionId: String(job.actionId) };
  let status = "needs_attention";
  try {
    const existing = await getCommercialAction(target, db);
    if (existing && ["accepted", "delivered"].includes(existing.status)) {
      await projectAcceptedCommercialTextAction(target);
      await finalizeProposalQuestion(target, db);
      return;
    }
    const expectedActivationCertificateId = await commercialOsOutboundJobCertificate(target.tenantId, job.createdAt, db);
    const [plan, chatSnap] = await Promise.all([
      getActiveOperatingPlan({ tenantId: target.tenantId }, db),
      db.collection("chats").doc(documentId(job.chatId)).get(),
    ]);
    const role = plan?.plan.roles.find((entry) => entry.actions.send_text !== "deny" &&
      entry.assignees.some((assignee) => assignee.kind === "human" && assignee.id === proof.approvedBy));
    const chat = chatSnap.data();
    if (!plan || !role || plan.plan.versionId !== job.planVersionId || plan.revision !== job.planRevision ||
        chat?.tenantId !== target.tenantId) throw new Error("stale_proposal_question_authority");
    const text = String(job.text);
    const { action } = await proposeCommercialAction({ ...target, kind: "send_text",
      expectedActivationCertificateId,
      expectedVersion: Number(job.caseVersion), targetId: String(chat.contactPhone || "").replace(/\D/g, ""),
      text, payloadHash: proposalQuestionAnswerPayloadHash(text, proof),
      requestedBy: { kind: "human", id: proof.approvedBy }, roleId: role.roleId,
      proposalQuestionAnswerProof: proof }, db);
    if (action.status === "proposed" && action.authority === "propose" && action.approvalStatus !== "approved") {
      status = "awaiting_approval";
    } else if (action.status === "proposed") {
      const sent = await (dependencies.execute ?? executeCommercialTextAction)(target);
      if (sent.status === "accepted") {
        await finalizeProposalQuestion(target, db);
        return;
      }
      if (sent.status === "projection_pending") status = "projection_pending";
    }
  } catch (error) {
    const action = await getCommercialAction(target, db);
    // A failure after provider acceptance is recovered by rechecking the projection on the next pass.
    if (action && ["accepted", "delivered"].includes(action.status)) throw error;
  }
  await db.runTransaction(async (tx) => {
    const reviewRef = db.collection(reviews).doc(answerReviewId);
    const [jobSnap, reviewSnap] = await Promise.all([tx.get(ref), tx.get(reviewRef)]);
    const state = jobSnap.data(), review = reviewSnap.data();
    if (state?.leaseToken !== token) return;
    const now = FieldValue.serverTimestamp();
    tx.update(ref, { status, leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(),
      updatedAt: now });
    if (status === "needs_attention" && review?.tenantId === target.tenantId &&
        review.caseId === target.caseId && review.status === "approved_for_send") {
      tx.update(reviewRef, { status: "needs_attention", updatedAt: now });
    }
  });
}

export async function runProposalQuestionPass(limit: number, db: Firestore = adminDb) {
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") return { attempted: 0, deferred: 0 };
  const ready = db.collection(jobs);
  const [expired, pending, awaiting] = await Promise.all([
    ready.where("status", "==", "processing").where("leaseUntilMs", "<=", Date.now()).limit(limit).get(),
    ready.where("status", "==", "pending").limit(limit).get(),
    ready.where("status", "==", "awaiting_approval").limit(limit).get(),
  ]);
  const batch = [...expired.docs, ...pending.docs, ...awaiting.docs].slice(0, limit);
  let deferred = 0;
  for (const row of batch) {
    try { await runProposalQuestionJob(row.id, { db }); }
    catch { deferred++; }
  }
  return { attempted: batch.length, deferred };
}
