import { FieldValue, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { proposalDeliveryDigest, proposalValidityState } from "./proposal-delivery-contract";
import { readCurrentHandoffSources } from "./handoff-evidence";
import { proposalNegotiationReviewId } from "./proposal-negotiation-review";
import { proposalQuestionAnswerPayloadHash, proposalQuestionReviewId, renderProposalQuestionAnswer,
  validateProposalQuestionTopics,
  type ProposalQuestionAnswerProof } from "./proposal-question-contract";
import { validateProposalResponseClassification,
  type ProposalResponseClassification } from "./proposal-response-specialist";

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function revision(snapshot: DocumentSnapshot): string {
  if (!snapshot.updateTime) throw new Error("proposal_response_missing_revision");
  return `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
}

/** Human review only confirms the interpretation. Proposal/finance outcomes remain separate acts. */
export async function reviewProposalResponse(input: { tenantId: string; responseId: string;
  reviewId: string; expectedRevision: string; reviewerId: string; reviewerName: string;
  classification: ProposalResponseClassification; reason: string }, db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), responseId = id(input.responseId, "response_id");
  const reviewId = id(input.reviewId, "review_id"), reviewerId = id(input.reviewerId, "reviewer_id");
  const reviewerName = input.reviewerName.trim().slice(0, 180) || reviewerId;
  const reason = input.reason.trim().slice(0, 500);
  const classification = validateProposalResponseClassification({ classification: input.classification });
  if (!/^\d+:\d+$/.test(input.expectedRevision)) throw new Error("invalid_proposal_response_revision");
  if (reason.length < 3) throw new Error("proposal_response_review_reason_required");
  const responseRef = db.collection("commercial_os_proposal_responses_v1").doc(responseId);
  const outcomeReviewId = `proposal_outcome_${proposalDeliveryDigest(tenantId, responseId)}`;
  const outcomeRef = db.collection("commercial_os_proposal_outcome_reviews_v1").doc(outcomeReviewId);
  const negotiationReviewId = proposalNegotiationReviewId({ tenantId, responseId });
  const negotiationRef = db.collection("commercial_os_proposal_negotiation_reviews_v1")
    .doc(negotiationReviewId);
  const questionReviewId = proposalQuestionReviewId({ tenantId, responseId });
  const questionRef = db.collection("commercial_os_proposal_question_reviews_v1").doc(questionReviewId);
  return db.runTransaction(async (tx) => {
    const [responseSnap, outcomeSnap, negotiationSnap, questionSnap] = await Promise.all([
      tx.get(responseRef), tx.get(outcomeRef), tx.get(negotiationRef), tx.get(questionRef),
    ]);
    const response = responseSnap.data();
    if (!response || response.tenantId !== tenantId || response.responseId !== responseId) {
      throw new Error("proposal_response_not_found");
    }
    if (response.status === "reviewed") {
      const previous = response.humanReview;
      if (previous?.reviewId === reviewId && previous.reviewerId === reviewerId &&
          previous.classification === classification && previous.reason === reason) {
        return { status: "duplicate" as const, responseId, classification };
      }
      throw new Error("proposal_response_already_reviewed");
    }
    if (!["needs_review", "needs_attention"].includes(String(response.status))) {
      throw new Error("proposal_response_not_reviewable");
    }
    if (revision(responseSnap) !== input.expectedRevision) throw new Error("stale_proposal_response_review");
    const caseId = id(response.caseId, "case_id"), proposalId = id(response.proposalId, "proposal_id");
    const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId));
    const proposalRef = db.collection("orcamentos").doc(proposalId);
    const [caseSnap, proposalSnap] = await Promise.all([tx.get(caseRef), tx.get(proposalRef)]);
    const caseData = caseSnap.data(), proposal = proposalSnap.data();
    if (caseData?.tenantId !== tenantId || caseData.caseId !== caseId || caseData.routeActive === false ||
        caseData.activeProposal?.proposalId !== proposalId ||
        caseData.activeProposal?.responseId !== responseId ||
        proposal?.tenantId !== tenantId || proposal.commercialCaseId !== caseId ||
        proposal.commercialDelivery?.customerResponse?.responseId !== responseId ||
        proposal.commercialDelivery?.customerResponse?.customerSourceId !== response.customerSourceId) {
      throw new Error("stale_proposal_response_source");
    }
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: reviewerId,
      capability: "respond_inbox", module: "inbox" });
    const assignedReviewer = response.assignedTo?.kind === "human" && response.assignedTo.id === reviewerId;
    if (!assignedReviewer && !hasTeamWideCommercialAccess(membership)) {
      throw new Error("proposal_response_reviewer_not_assigned");
    }
    const chatId = id(caseData.primaryChatId, "chat_id");
    const sourceId = id(response.customerSourceId, "customer_source_id");
    if (response.chatId !== chatId || !Number.isSafeInteger(caseData.version)) throw new Error("stale_proposal_response_source");
    const sources = await readCurrentHandoffSources(tx, db, caseRef, { tenantId, caseId, chatId,
      caseVersion: caseData.version }, [sourceId]);
    const source = sources.get(sourceId);
    if (source?.kind !== "customer_message" || source.referenceId !== response.customerMessageId ||
        source.text?.slice(0, 6000) !== response.customerMessage) throw new Error("stale_proposal_response_source");
    const newer = await tx.get(caseRef.collection("events").where("version", ">", source.version).limit(40));
    if (newer.size === 40 || newer.docs.some(doc => doc.get("kind") === "customer_message")) {
      throw new Error("stale_proposal_response_source");
    }
    const leadId = typeof proposal.leadId === "string" ? proposal.leadId : "";
    const leadRef = leadId ? db.collection("leads").doc(id(leadId, "lead_id")) : null;
    const lead = leadRef ? await tx.get(leadRef) : null;
    if (lead && lead.data()?.tenantId !== tenantId) throw new Error("proposal_response_lead_scope_conflict");
    if (outcomeSnap.exists || negotiationSnap.exists || questionSnap.exists) {
      throw new Error("proposal_response_work_conflict");
    }
    const questionDate = classification === "question" && typeof proposal.validade === "string"
      ? proposal.validade.trim().slice(0, 10) || null : null;
    const settings = questionDate ? await tx.get(db.collection("tenant_settings").doc(tenantId)) : null;
    const questionValidity = proposalValidityState(questionDate, settings?.get("timezone"), Date.now());
    const now = FieldValue.serverTimestamp(), humanReview = { schema: 1, reviewId, reviewerId,
      reviewerName, classification, reason, reviewedAt: now,
      commercialOutcomeNotApplied: true, proposalStatusAtReview: String(proposal.status || "") };
    tx.update(responseRef, { status: "reviewed", humanReview, updatedAt: now });
    tx.update(proposalRef, { "commercialDelivery.customerResponse.humanReview": humanReview,
      updatedAt: now });
    if (["accept", "decline"].includes(classification)) {
      tx.create(outcomeRef, { commercialProposalOutcomeReviewSchema: 1, tenantId, caseId,
        responseId, proposalId, outcomeReviewId, outcome: classification === "accept" ? "accepted" : "declined",
        customerSourceId: response.customerSourceId, responseReviewId: reviewId,
        responseClassification: classification, proposalRevision: Number(proposal.revision || 0),
        proposalStatus: String(proposal.status || ""), assignedTo: response.assignedTo || null,
        status: "pending", createdAt: now, updatedAt: now });
    }
    if (classification === "negotiate") {
      const content = { title: String(proposal.titulo || "").trim().slice(0, 180),
        summary: String(proposal.resumo || "").trim().slice(0, 4000),
        totalValue: Number(proposal.valorTotal),
        validUntil: typeof proposal.validade === "string" && proposal.validade.trim()
          ? proposal.validade.trim().slice(0, 10) : null };
      if (!content.title || !content.summary || !Number.isFinite(content.totalValue) ||
          content.totalValue < 0 || proposal.commercialDelivery?.contentHash !==
            proposalDeliveryDigest(content.title, content.summary, content.totalValue, content.validUntil)) {
        throw new Error("proposal_negotiation_source_invalid");
      }
      tx.create(negotiationRef, { commercialProposalNegotiationReviewSchema: 1, tenantId, caseId,
        responseId, proposalId, negotiationReviewId, responseReviewId: reviewId,
        customerSourceId: response.customerSourceId, customerMessage: response.customerMessage,
        proposalRevision: Number(proposal.revision || 0),
        proposalContentHash: proposal.commercialDelivery.contentHash, content,
        assignedTo: response.assignedTo || null, status: "pending", createdAt: now, updatedAt: now });
    }
    if (classification === "question") {
      const topics = validateProposalQuestionTopics(response.questionTopics ?? ["other"]);
      const supportedTopics = topics.filter((topic: unknown) =>
        ["scope", "value", "validity", "next_steps"].includes(String(topic))) as
        ProposalQuestionAnswerProof["topics"];
      const validityOnly = topics.length === 1 && topics[0] === "validity";
      const requiresHumanAnswer = topics.includes("other") || supportedTopics.length === 0 ||
        questionValidity === "unknown" || questionValidity === "expired" && !validityOnly;
      const content = { title: String(proposal.titulo || "").trim().slice(0, 180),
        summary: String(proposal.resumo || "").trim().slice(0, 4000),
        totalValue: Number(proposal.valorTotal),
        validUntil: typeof proposal.validade === "string" && proposal.validade.trim()
          ? proposal.validade.trim().slice(0, 10) : null };
      const proof: ProposalQuestionAnswerProof = { source: "commercial_os_proposal_answer",
        answerReviewId: questionReviewId, responseId, proposalId,
        approvalId: id(response.approvalId, "approval_id"),
        proposalMessageId: id(response.proposalMessageId, "proposal_message_id"),
        customerMessageId: id(response.customerMessageId, "customer_message_id"),
        customerSourceId: id(response.customerSourceId, "customer_source_id"),
        proposalContentHash: id(response.proposalContentHash, "proposal_content_hash"),
        approvedBy: reviewerId, topics: supportedTopics, content,
        ...(questionValidity === "expired" && validityOnly ? { validityExpired: true } : {}) };
      const sourceMatches = proposalDeliveryDigest(content.title, content.summary, content.totalValue,
        content.validUntil) === proof.proposalContentHash;
      const draft = !requiresHumanAnswer && sourceMatches ? renderProposalQuestionAnswer(proof) : null;
      const answerText = draft && draft.length <= 4096 ? draft : null;
      tx.create(questionRef, { commercialProposalQuestionReviewSchema: 1, tenantId, caseId,
        answerReviewId: questionReviewId, responseId, proposalId, responseReviewId: reviewId,
        assignedTo: response.assignedTo || null, customerMessage: response.customerMessage,
        topics, supportedTopics, proof, answerText,
        answerHash: answerText ? proposalQuestionAnswerPayloadHash(answerText, proof) : null,
        status: answerText ? "pending" : "needs_human_answer",
        createdAt: now, updatedAt: now });
    }
    if (leadRef) {
      tx.create(leadRef.collection("events").doc(reviewId), { tenantId,
        type: "proposal_response_reviewed", title: "Resposta à proposta revisada",
        detail: reason, responseId, proposalId, classification, commercialOutcomeNotApplied: true,
        actorId: reviewerId, actorName: reviewerName, createdAt: now });
    }
    return { status: "reviewed" as const, responseId, classification,
      outcomeReviewId: ["accept", "decline"].includes(classification) ? outcomeReviewId : null,
      negotiationReviewId: classification === "negotiate" ? negotiationReviewId : null,
      questionReviewId: classification === "question" ? questionReviewId : null,
      proposalStatus: String(proposal.status || "") };
  });
}
