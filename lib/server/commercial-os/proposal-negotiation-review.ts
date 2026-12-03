import { FieldValue, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertAssignedCommercialRecordAccess, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { proposalDeliveryContentHash, proposalDeliveryDigest } from "./proposal-delivery-contract";

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function revision(snapshot: DocumentSnapshot): string {
  if (!snapshot.updateTime) throw new Error("proposal_negotiation_missing_revision");
  return `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
}

function amount(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000_000) {
    throw new Error("proposal_negotiation_value_invalid");
  }
  return Number(parsed.toFixed(2));
}

export function proposalNegotiationReviewId(input: { tenantId: string; responseId: string }): string {
  return `proposal_negotiation_${proposalDeliveryDigest(input.tenantId, input.responseId)}`;
}

/** Creates a new immutable proposal lineage from explicit human terms; it never rewrites the sent proposal. */
export async function decideProposalNegotiation(input: { tenantId: string; negotiationReviewId: string;
  expectedRevision: string; decisionId: string; decision: "create_draft" | "dismiss"; reason: string;
  totalValue?: unknown; validUntil?: unknown; summary?: unknown; actorId: string; actorName: string },
  db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id");
  const negotiationReviewId = id(input.negotiationReviewId, "negotiation_review_id");
  const decisionId = id(input.decisionId, "decision_id"), actorId = id(input.actorId, "actor_id");
  const actorName = text(input.actorName, 180) || actorId, reason = text(input.reason, 500);
  if (!/^\d+:\d+$/.test(input.expectedRevision)) throw new Error("invalid_proposal_negotiation_revision");
  if (reason.length < 3) throw new Error("proposal_negotiation_reason_required");
  const ref = db.collection("commercial_os_proposal_negotiation_reviews_v1").doc(negotiationReviewId);
  const initial = await ref.get(), initialData = initial.data();
  if (!initialData || initialData.tenantId !== tenantId || initialData.negotiationReviewId !== negotiationReviewId) {
    throw new Error("proposal_negotiation_not_found");
  }
  const draftProposalId = `commercial_os_counter_${proposalDeliveryDigest(tenantId, negotiationReviewId)}`;
  const draftRef = db.collection("orcamentos").doc(draftProposalId);
  return db.runTransaction(async (tx) => {
    const [reviewSnap, draftSnap] = await Promise.all([tx.get(ref), tx.get(draftRef)]);
    const review = reviewSnap.data();
    if (!review || review.tenantId !== tenantId || review.negotiationReviewId !== negotiationReviewId) {
      throw new Error("proposal_negotiation_not_found");
    }
    if (["draft_created", "dismissed"].includes(String(review.status))) {
      if (review.decisionId === decisionId && review.actorId === actorId &&
          review.decision === input.decision && review.reason === reason) {
        return { status: review.status as "draft_created" | "dismissed", negotiationReviewId,
          proposalId: review.draftProposalId || null, duplicate: true };
      }
      throw new Error("proposal_negotiation_already_decided");
    }
    if (review.status !== "pending") throw new Error("proposal_negotiation_not_reviewable");
    if (revision(reviewSnap) !== input.expectedRevision) throw new Error("stale_proposal_negotiation_review");
    const caseId = id(review.caseId, "case_id"), proposalId = id(review.proposalId, "proposal_id");
    const responseId = id(review.responseId, "response_id");
    const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId));
    const proposalRef = db.collection("orcamentos").doc(proposalId);
    const responseRef = db.collection("commercial_os_proposal_responses_v1").doc(responseId);
    const [caseSnap, proposalSnap, responseSnap] = await Promise.all([
      tx.get(caseRef), tx.get(proposalRef), tx.get(responseRef),
    ]);
    const caseData = caseSnap.data(), proposal = proposalSnap.data(), response = responseSnap.data();
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: actorId,
      capability: "manage_commercial", module: "crm" });
    const leadRef = db.collection("leads").doc(id(proposal?.leadId, "lead_id"));
    const leadSnap = await tx.get(leadRef), lead = leadSnap.data();
    const assigned = review.assignedTo?.kind === "human" && review.assignedTo.id === actorId;
    if (!assigned && !hasTeamWideCommercialAccess(membership)) {
      throw new Error("proposal_negotiation_reviewer_not_assigned");
    }
    if (caseData?.tenantId !== tenantId || caseData.caseId !== caseId ||
        caseData.activeProposal?.proposalId !== proposalId || caseData.activeProposal?.responseId !== responseId ||
        proposal?.tenantId !== tenantId || proposal.commercialCaseId !== caseId || proposal.status !== "Enviado" ||
        Number(proposal.revision || 0) !== Number(review.proposalRevision) ||
        proposal.commercialDelivery?.contentHash !== review.proposalContentHash ||
        proposal.commercialDelivery?.customerResponse?.responseId !== responseId ||
        response?.tenantId !== tenantId || response.status !== "reviewed" ||
        response.humanReview?.reviewId !== review.responseReviewId ||
        response.humanReview?.classification !== "negotiate" ||
        !lead || lead.tenantId !== tenantId) {
      throw new Error("stale_proposal_negotiation_source");
    }
    assertAssignedCommercialRecordAccess(membership, actorId, lead);
    const now = FieldValue.serverTimestamp();
    if (input.decision === "dismiss") {
      tx.update(ref, { status: "dismissed", decisionId, decision: input.decision, reason,
        actorId, actorName, decidedAt: now, updatedAt: now });
      tx.create(leadRef.collection("events").doc(decisionId), { tenantId,
        type: "proposal_negotiation_dismissed", title: "Negociação mantida sem contraproposta",
        detail: reason, proposalId, responseId, actorId, actorName, createdAt: now });
      return { status: "dismissed" as const, negotiationReviewId, proposalId: null };
    }
    const totalValue = amount(input.totalValue), validUntil = text(input.validUntil, 10) || null;
    const summary = text(input.summary, 4000);
    if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
      throw new Error("proposal_negotiation_validity_invalid");
    }
    if (!summary) throw new Error("proposal_negotiation_summary_required");
    const original = { totalValue: Number(proposal.valorTotal), validUntil: text(proposal.validade, 10) || null,
      summary: text(proposal.resumo, 4000) };
    if (totalValue === original.totalValue && validUntil === original.validUntil && summary === original.summary) {
      throw new Error("proposal_negotiation_terms_unchanged");
    }
    if (draftSnap.exists) throw new Error("proposal_negotiation_target_conflict");
    const content = { title: text(proposal.titulo, 180), summary, totalValue, validUntil };
    const draftContentHash = proposalDeliveryContentHash(content);
    const commercialRevision = { schema: 1, kind: "counterproposal", baseProposalId: proposalId,
      negotiationReviewId, responseId, responseReviewId: review.responseReviewId,
      baseContentHash: review.proposalContentHash, draftContentHash, createdBy: actorId, createdAt: now };
    tx.create(draftRef, { tenantId, clientId: proposal.clientId || tenantId, leadId: proposal.leadId,
      leadName: proposal.leadName || text(lead.nome, 180) || "Cliente",
      leadCompany: proposal.leadCompany || text(lead.empresa, 180) || null,
      titulo: content.title, tipo: proposal.tipo || "Proposta comercial", status: "Rascunho",
      valorTotal: totalValue, validade: validUntil, resumo: summary,
      ownerId: proposal.ownerId || actorId, owner: proposal.owner || actorName,
      createdBy: actorId, createdByName: actorName, source: "commercial_os", revision: 0,
      commercialOsReviewId: proposal.commercialOsReviewId, commercialCaseId: caseId,
      commercialTaskId: proposal.commercialTaskId, commercialOfferId: proposal.commercialOfferId,
      commercialOfferSourceHash: proposal.commercialOfferSourceHash, commercialRevision,
      createdAt: now, updatedAt: now });
    tx.update(proposalRef, { commercialNegotiation: { schema: 1, negotiationReviewId,
      responseId, draftProposalId, status: "draft_created", updatedAt: now }, updatedAt: now });
    tx.update(ref, { status: "draft_created", decisionId, decision: input.decision, reason,
      actorId, actorName, draftProposalId, draftContentHash, terms: { totalValue, validUntil, summary },
      decidedAt: now, updatedAt: now });
    tx.create(leadRef.collection("events").doc(decisionId), { tenantId,
      type: "counterproposal_draft_created", title: "Contraproposta preparada",
      detail: reason, proposalId: draftProposalId, baseProposalId: proposalId,
      responseId, totalValue, validUntil, actorId, actorName, createdAt: now });
    tx.create(db.collection("audit_logs").doc(`commercial_os_negotiation_${proposalDeliveryDigest(tenantId, decisionId)}`), {
      tenantId, type: "commercial_os_counterproposal_created", caseId, negotiationReviewId,
      responseId, proposalId: draftProposalId, baseProposalId: proposalId,
      before: original, after: { totalValue, validUntil, summary }, actorId, actorName, createdAt: now });
    return { status: "draft_created" as const, negotiationReviewId, proposalId: draftProposalId };
  });
}
