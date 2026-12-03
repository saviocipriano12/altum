import { FieldValue, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertAssignedCommercialRecordAccess, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { proposalDeliveryContentHash, proposalDeliveryDigest, proposalValidityState, renderProposalDelivery,
  type ProposalDeliveryProof } from "./proposal-delivery-contract";

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function proposalDeliveryRevision(snapshot: DocumentSnapshot): string {
  if (!snapshot.updateTime) throw new Error("proposal_delivery_missing_revision");
  return `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
}

export function proposalDeliveryApprovalId(input: { tenantId: string; proposalId: string }): string {
  return `proposal_delivery_approval_${proposalDeliveryDigest(input.tenantId, input.proposalId)}`;
}

export function proposalDeliveryJobId(input: { tenantId: string; proposalId: string }): string {
  return `proposal_delivery_${proposalDeliveryDigest(input.tenantId, input.proposalId)}`;
}

/** Freezes the exact proposal a human saw and creates one durable delivery job atomically. */
export async function approveProposalDelivery(input: { tenantId: string; proposalId: string;
  expectedRevision: string; reviewerId: string; reviewerName: string }, db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), proposalId = id(input.proposalId, "proposal_id");
  const reviewerId = id(input.reviewerId, "reviewer_id");
  if (!/^\d+:\d+$/.test(input.expectedRevision)) throw new Error("invalid_proposal_delivery_revision");
  const reviewerName = text(input.reviewerName, 180) || reviewerId;
  const proposalRef = db.collection("orcamentos").doc(proposalId);
  const approvalId = proposalDeliveryApprovalId({ tenantId, proposalId });
  const jobId = proposalDeliveryJobId({ tenantId, proposalId });
  const approvalRef = db.collection("commercial_os_proposal_delivery_approvals_v1").doc(approvalId);
  const jobRef = db.collection("commercial_os_proposal_delivery_jobs_v1").doc(jobId);
  return db.runTransaction(async (tx) => {
    const proposalSnap = await tx.get(proposalRef), proposal = proposalSnap.data();
    if (!proposal || proposal.tenantId !== tenantId) throw new Error("proposal_delivery_not_found");
    const existing = proposal.commercialDelivery;
    if (existing?.approvalId === approvalId && existing?.jobId === jobId &&
        ["approved_for_delivery", "sending", "sent", "delivered"].includes(existing.state)) {
      return { status: "duplicate" as const, approvalId, jobId, state: existing.state };
    }
    if (proposalDeliveryRevision(proposalSnap) !== input.expectedRevision) {
      throw new Error("stale_proposal_delivery_review");
    }
    if (proposal.source !== "commercial_os" || proposal.status !== "Rascunho" ||
        !proposal.commercialCaseId || !proposal.commercialTaskId || !proposal.commercialOsReviewId ||
        !proposal.commercialOfferId || !proposal.commercialOfferSourceHash) {
      throw new Error("proposal_delivery_source_not_supported");
    }
    const caseId = id(proposal.commercialCaseId, "case_id");
    const taskId = id(proposal.commercialTaskId, "task_id");
    const reviewId = id(proposal.commercialOsReviewId, "fulfillment_review_id");
    const offerId = id(proposal.commercialOfferId, "offer_id");
    const offerSourceHash = text(proposal.commercialOfferSourceHash, 64);
    if (!/^[a-f0-9]{64}$/.test(offerSourceHash)) throw new Error("proposal_delivery_source_not_supported");
    const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId));
    const taskRef = caseRef.collection("tasks").doc(proposalDeliveryDigest(taskId));
    const reviewRef = db.collection("commercial_os_fulfillment_reviews_v1").doc(reviewId);
    const noticeRef = db.collection("commercial_os_fulfillment_notice_jobs_v1")
      .doc(`fulfillment_notice_${proposalDeliveryDigest(tenantId, caseId, taskId)}`);
    const commercialRevision = proposal.commercialRevision;
    const counterproposal = commercialRevision?.schema === 1 && commercialRevision.kind === "counterproposal"
      ? { kind: "counterproposal" as const,
        negotiationReviewId: id(commercialRevision.negotiationReviewId, "negotiation_review_id"),
        baseProposalId: id(commercialRevision.baseProposalId, "base_proposal_id"),
        responseId: id(commercialRevision.responseId, "response_id") } : null;
    const negotiationRef = counterproposal ? db.collection("commercial_os_proposal_negotiation_reviews_v1")
      .doc(counterproposal.negotiationReviewId) : null;
    const [caseSnap, taskSnap, reviewSnap, noticeSnap, leadSnap, negotiationSnap, baseProposalSnap,
      responseSnap] = await Promise.all([
      tx.get(caseRef), tx.get(taskRef), tx.get(reviewRef), tx.get(noticeRef),
      tx.get(db.collection("leads").doc(id(proposal.leadId, "lead_id"))),
      negotiationRef ? tx.get(negotiationRef) : Promise.resolve(null),
      counterproposal ? tx.get(db.collection("orcamentos").doc(counterproposal.baseProposalId)) : Promise.resolve(null),
      counterproposal ? tx.get(db.collection("commercial_os_proposal_responses_v1")
        .doc(counterproposal.responseId)) : Promise.resolve(null),
    ]);
    const caseData = caseSnap.data(), task = taskSnap.data(), review = reviewSnap.data();
    const notice = noticeSnap.data(), lead = leadSnap.data();
    const negotiation = negotiationSnap?.data(), baseProposal = baseProposalSnap?.data();
    const negotiationResponse = responseSnap?.data();
    const chatSnap = await tx.get(db.collection("chats").doc(id(review?.chatId, "chat_id")));
    const chat = chatSnap.data();
    const reviewProposalId = review?.application?.proposalId;
    const revisionValid = !counterproposal ? reviewProposalId === proposalId :
      (reviewProposalId === counterproposal.baseProposalId ||
        baseProposal?.commercialRevision?.kind === "counterproposal") &&
      commercialRevision.responseReviewId === negotiation?.responseReviewId &&
      commercialRevision.baseContentHash === negotiation?.proposalContentHash &&
      commercialRevision.draftContentHash === negotiation?.draftContentHash &&
      negotiation?.commercialProposalNegotiationReviewSchema === 1 && negotiation.tenantId === tenantId &&
      negotiation.caseId === caseId && negotiation.proposalId === counterproposal.baseProposalId &&
      negotiation.responseId === counterproposal.responseId && negotiation.draftProposalId === proposalId &&
      negotiation.status === "draft_created" && baseProposal?.tenantId === tenantId &&
      baseProposal.commercialCaseId === caseId && baseProposal.commercialOsReviewId === reviewId &&
      baseProposal.commercialTaskId === taskId &&
      baseProposal.status === "Enviado" && baseProposal.commercialDelivery?.contentHash ===
        negotiation.proposalContentHash && negotiationResponse?.tenantId === tenantId &&
      negotiationResponse.status === "reviewed" &&
      negotiationResponse.humanReview?.classification === "negotiate" &&
      caseData?.activeProposal?.proposalId === counterproposal.baseProposalId &&
      caseData?.activeProposal?.responseId === counterproposal.responseId;
    if (caseData?.tenantId !== tenantId || caseData.caseId !== caseId || caseData.routeActive === false ||
        task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== taskId ||
        task.fulfillmentReviewStatus !== "applied" || review?.tenantId !== tenantId ||
        review.caseId !== caseId || review.taskId !== taskId || review.reviewId !== reviewId ||
        review.status !== "applied" || !revisionValid ||
        review.offerId !== offerId || review.sourceHash !== offerSourceHash ||
        notice?.tenantId !== tenantId || notice.caseId !== caseId || notice.taskId !== taskId ||
        notice.status !== "completed" || chat?.tenantId !== tenantId || chat.leadId !== proposal.leadId ||
        caseData.primaryChatId !== chatSnap.id || lead?.tenantId !== tenantId) {
      throw new Error("stale_proposal_delivery_source");
    }
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: reviewerId,
      capability: "manage_commercial", module: "crm" });
    if (caseData.owner?.kind !== "human" || caseData.owner.id !== reviewerId) {
      if (!hasTeamWideCommercialAccess(membership)) throw new Error("proposal_delivery_reviewer_not_owner");
    }
    assertAssignedCommercialRecordAccess(membership, reviewerId, lead);
    const content = { title: text(proposal.titulo, 180), summary: text(proposal.resumo, 4000),
      totalValue: Number(proposal.valorTotal), validUntil: text(proposal.validade, 10) || null };
    if (!content.title || !content.summary || !Number.isFinite(content.totalValue) || content.totalValue < 0 ||
        content.totalValue > 1_000_000_000 || content.validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(content.validUntil)) {
      throw new Error("proposal_delivery_content_invalid");
    }
    if (content.validUntil) {
      const settings = await tx.get(db.collection("tenant_settings").doc(tenantId));
      const validity = proposalValidityState(content.validUntil, settings.get("timezone"), Date.now());
      if (validity === "expired") throw new Error("proposal_validity_expired");
      if (validity === "unknown") throw new Error("proposal_delivery_content_invalid");
    }
    content.totalValue = Number(content.totalValue.toFixed(2));
    const contentHash = proposalDeliveryContentHash(content);
    if (counterproposal && contentHash !== commercialRevision.draftContentHash) {
      throw new Error("stale_proposal_delivery_source");
    }
    const proof: ProposalDeliveryProof = { source: "commercial_os_proposal_delivery", proposalId,
      approvalId, jobId, taskId, fulfillmentReviewId: reviewId, offerId, offerSourceHash,
      approvedBy: reviewerId, ...(counterproposal ? { revision: counterproposal } : {}),
      content, contentHash };
    const deliveryText = renderProposalDelivery(proof), now = FieldValue.serverTimestamp();
    tx.create(approvalRef, { commercialProposalDeliveryApprovalSchema: 1, tenantId, proposalId,
      approvalId, jobId, caseId, taskId, chatId: chatSnap.id, leadId: proposal.leadId,
      reviewerId, reviewerName, proof, deliveryText, contentHash, status: "approved",
      createdAt: now, updatedAt: now });
    tx.create(jobRef, { commercialProposalDeliveryJobSchema: 1, tenantId, proposalId, approvalId,
      jobId, caseId, taskId, chatId: chatSnap.id, leadId: proposal.leadId, reviewerId,
      offerId, offerSourceHash, proof, text: deliveryText, status: "pending", attempts: 0,
      planVersionId: review.planVersionId, planRevision: review.planRevision,
      createdAt: now, updatedAt: now });
    tx.update(proposalRef, { commercialDelivery: { schema: 1, state: "approved_for_delivery",
      approvalId, jobId, caseId, chatId: chatSnap.id, contentHash, approvedBy: reviewerId,
      approvedByName: reviewerName, approvedAt: now }, updatedAt: now });
    tx.create(leadSnap.ref.collection("events").doc(`proposal_delivery_approved_${proposalId}`), {
      tenantId, type: "proposal_delivery_approved", title: "Proposta aprovada para envio",
      detail: "O conteúdo exato foi conferido por uma pessoa e aguarda o recibo do canal.",
      proposalId, approvalId, actorId: reviewerId, actorName: reviewerName, createdAt: now });
    return { status: "approved" as const, approvalId, jobId, state: "approved_for_delivery" as const };
  });
}
