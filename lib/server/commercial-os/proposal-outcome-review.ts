import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { RouteAuthError } from "@/app/lib/server/route-auth";
import { assertAssignedCommercialRecordAccess, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { commitProposalMutation, processProposalMutation } from "@/lib/server/crm/proposal-mutation";
import { assertTenantAccess, assertTenantCapability, type TenantMembership } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { proposalDeliveryDigest } from "./proposal-delivery-contract";
import { isHandoffId, readHandoffChatAuthority } from "./handoff-evidence";
import { readProposalOutcomeEvidence } from "./proposal-outcome-evidence";

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function snapshotRevision(snapshot: FirebaseFirestore.DocumentSnapshot): string {
  if (!snapshot.updateTime) throw new Error("proposal_outcome_missing_revision");
  return `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
}

async function currentMembership(tenantId: string, actorId: string): Promise<TenantMembership> {
  const membership = await assertTenantAccess(actorId, tenantId);
  assertTenantCapability(membership, "manage_commercial");
  await assertTenantModule(tenantId, "crm");
  return membership;
}

export async function getProposalAcceptanceReceipt(input: { tenantId: string; outcomeReviewId: string;
  decisionId: string; actorId: string }, db: Firestore = adminDb) {
  const { tenantId, outcomeReviewId, decisionId, actorId } = input;
  if (!isHandoffId(outcomeReviewId) || !isHandoffId(decisionId)) throw new Error("invalid_proposal_outcome_review");
  return db.runTransaction(async tx => {
    const outcome = (await tx.get(db.collection("commercial_os_proposal_outcome_reviews_v1").doc(outcomeReviewId))).data();
    if (outcome?.tenantId !== tenantId || outcome.outcomeReviewId !== outcomeReviewId || outcome.outcome !== "accepted") return null;
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: actorId,
      capability: "manage_commercial", module: "crm" });
    if (outcome.status === "pending") {
      const assigned = outcome.assignedTo?.kind === "human" && outcome.assignedTo.id === actorId;
      return assigned || hasTeamWideCommercialAccess(membership) ? { status: "waiting" as const } : null;
    }
    if (outcome.actorId !== actorId || outcome.decisionId !== decisionId || outcome.decision !== "confirm" ||
        !isHandoffId(outcome.proposalId) || !isHandoffId(outcome.caseId)) return null;
    const proposal = (await tx.get(db.collection("orcamentos").doc(outcome.proposalId))).data();
    if (proposal?.tenantId !== tenantId || proposal.commercialCaseId !== outcome.caseId || !isHandoffId(proposal.leadId)) return null;
    const lead = (await tx.get(db.collection("leads").doc(proposal.leadId))).data();
    if (lead?.tenantId !== tenantId || lead.deletedAt || lead.archivedAt) return null;
    assertAssignedCommercialRecordAccess(membership, actorId, lead);
    if (!["approved_for_apply", "applied"].includes(outcome.status)) return { status: "needs_review" as const };
    if (proposal.commercialOutcomeReviewId === outcomeReviewId && proposal.status === "Aprovado") {
      return { status: "registered" as const, proposalId: outcome.proposalId, leadId: proposal.leadId };
    }
    return { status: outcome.status === "approved_for_apply" ? "processing" as const : "needs_review" as const };
  }, { readOnly: true });
}

export async function getProposalOutcomeContext(input: { tenantId: string; outcomeReviewId: string;
  expectedRevision: string; actorId: string }, db: Firestore = adminDb) {
  const { tenantId, outcomeReviewId, expectedRevision, actorId } = input;
  if (!isHandoffId(outcomeReviewId) || !/^\d+:\d+$/.test(expectedRevision)) throw new Error("invalid_proposal_outcome_review");
  return db.runTransaction(async tx => {
    const outcomeSnap = await tx.get(db.collection("commercial_os_proposal_outcome_reviews_v1").doc(outcomeReviewId));
    const outcome = outcomeSnap.data();
    if (!outcome || outcome.tenantId !== tenantId || outcome.outcomeReviewId !== outcomeReviewId) throw new Error("proposal_outcome_not_found");
    if (outcome.status !== "pending" || snapshotRevision(outcomeSnap) !== expectedRevision) throw new Error("stale_proposal_outcome_review");
    const { caseId, proposalId, responseId } = outcome;
    if (!isHandoffId(caseId) || !isHandoffId(proposalId) || !isHandoffId(responseId)) throw new Error("stale_proposal_outcome_source");
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: actorId,
      capability: "manage_commercial", module: "crm" });
    const assigned = outcome.assignedTo?.kind === "human" && outcome.assignedTo.id === actorId;
    if (!assigned && !hasTeamWideCommercialAccess(membership)) throw new Error("proposal_outcome_reviewer_not_assigned");
    const caseRef = db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId));
    const [caseSnap, budgetSnap, responseSnap] = await tx.getAll(caseRef, db.collection("orcamentos").doc(proposalId),
      db.collection("commercial_os_proposal_responses_v1").doc(responseId));
    const state = caseSnap.data(), budget = budgetSnap.data(), response = responseSnap.data();
    const classification = outcome.outcome === "accepted" ? "accept" : outcome.outcome === "declined" ? "decline" : null;
    if (!classification || state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        !isHandoffId(state.primaryChatId) || state.activeProposal?.proposalId !== proposalId || state.activeProposal?.responseId !== responseId ||
        budget?.tenantId !== tenantId || budget.commercialCaseId !== caseId || !isHandoffId(budget.leadId) || budget.status !== "Enviado" ||
        budget.commercialNegotiation?.status === "counterproposal_sent" || Number(budget.revision || 0) !== outcome.proposalRevision ||
        budget.commercialDelivery?.customerResponse?.responseId !== responseId || response?.tenantId !== tenantId || response.chatId !== state.primaryChatId ||
        response.caseId !== caseId || response.proposalId !== proposalId || response.status !== "reviewed" ||
        response.humanReview?.reviewId !== outcome.responseReviewId || response.humanReview?.classification !== classification ||
        response.customerSourceId !== outcome.customerSourceId) throw new Error("stale_proposal_outcome_source");
    const [chatSnap, leadSnap] = await tx.getAll(db.collection("chats").doc(state.primaryChatId), db.collection("leads").doc(budget.leadId));
    const chat = chatSnap.data(), lead = leadSnap.data();
    if (chat?.tenantId !== tenantId || lead?.tenantId !== tenantId || lead.deletedAt || lead.archivedAt) throw new Error("stale_proposal_outcome_source");
    const authority = await readHandoffChatAuthority(tx, db, tenantId, chat);
    if (!authority) throw new Error("stale_proposal_outcome_source");
    assertAssignedCommercialRecordAccess(membership, actorId, authority);
    assertAssignedCommercialRecordAccess(membership, actorId, lead);
    const evidence = await readProposalOutcomeEvidence(tx, db, caseRef, { tenantId, caseId,
      accepted: classification === "accept", state, budget, response });
    return { ...evidence, leadId: budget.leadId };
  }, { readOnly: true });
}

/** Applies only a previously frozen human decision through the canonical CRM mutation path. */
export async function applyProposalOutcomeReview(input: { tenantId: string; outcomeReviewId: string },
  db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), outcomeReviewId = id(input.outcomeReviewId, "outcome_review_id");
  const ref = db.collection("commercial_os_proposal_outcome_reviews_v1").doc(outcomeReviewId);
  const initial = (await ref.get()).data();
  if (!initial || initial.tenantId !== tenantId || initial.outcomeReviewId !== outcomeReviewId) {
    throw new Error("proposal_outcome_not_found");
  }
  if (initial.status === "applied") return { status: "applied" as const,
    outcomeReviewId, proposalId: initial.proposalId, duplicate: true };
  if (initial.status === "dismissed") return { status: "dismissed" as const, outcomeReviewId, duplicate: true };
  if (initial.status !== "approved_for_apply") throw new Error("proposal_outcome_not_approved");
  const actorId = id(initial.actorId, "actor_id"), proposalId = id(initial.proposalId, "proposal_id");
  const membership = await currentMembership(tenantId, actorId);
  const targetStatus = initial.outcome === "accepted" ? "Aprovado" : initial.outcome === "declined" ? "Perdido" : "";
  if (!targetStatus) throw new Error("proposal_outcome_invalid");
  const mutation = await commitProposalMutation({ tenantId, budgetId: proposalId,
    body: { status: targetStatus, expectedRevision: Number(initial.proposalRevision) }, membership,
    actorId, actorName: String(initial.actorName || actorId), commercialOutcomeReviewId: outcomeReviewId })
    .catch(async (error: unknown) => {
      if (error instanceof RouteAuthError && error.code === "PROPOSAL_MUTATION_CONFLICT") {
        await db.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data();
          if (current?.tenantId === tenantId && current.status === "approved_for_apply" &&
              current.decisionId === initial.decisionId) {
            tx.update(ref, { status: "needs_attention", updatedAt: FieldValue.serverTimestamp() });
          }
        });
      }
      throw error;
    });
  const hookResult = mutation.mutationId
    ? await processProposalMutation(mutation.mutationId, tenantId).catch(() => ({ processed: false, completed: false }))
    : { processed: false, completed: false };
  return db.runTransaction(async (tx) => {
    const [reviewSnap, proposalSnap, responseSnap] = await Promise.all([
      tx.get(ref), tx.get(db.collection("orcamentos").doc(proposalId)),
      tx.get(db.collection("commercial_os_proposal_responses_v1").doc(id(initial.responseId, "response_id"))),
    ]);
    const review = reviewSnap.data(), proposal = proposalSnap.data(), response = responseSnap.data();
    if (review?.tenantId !== tenantId || review.outcomeReviewId !== outcomeReviewId ||
        !["approved_for_apply", "applied"].includes(String(review.status)) ||
        review.decisionId !== initial.decisionId || proposal?.tenantId !== tenantId ||
        proposal.status !== targetStatus || proposal.commercialOutcomeReviewId !== outcomeReviewId ||
        response?.tenantId !== tenantId || response.status !== "reviewed" ||
        response.humanReview?.reviewId !== initial.responseReviewId) {
      throw new Error("proposal_outcome_apply_not_confirmed");
    }
    if (review.status !== "applied") tx.update(ref, { status: "applied", targetStatus,
      mutationId: mutation.mutationId || null, mutationRevision: mutation.revision,
      hookResult, appliedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return { status: "applied" as const, outcomeReviewId, proposalId, targetStatus,
      mutationId: mutation.mutationId || null, hookResult };
  });
}

/** Freezes a second, explicit business-outcome decision. Interpretation alone can never call this path. */
export async function decideProposalOutcome(input: { tenantId: string; outcomeReviewId: string;
  expectedRevision: string; decisionId: string; decision: "confirm" | "dismiss";
  reason: string; actorId: string; actorName: string; membership: TenantMembership },
  db: Firestore = adminDb, dependencies: { apply?: typeof applyProposalOutcomeReview } = {}) {
  const tenantId = id(input.tenantId, "tenant_id"), outcomeReviewId = id(input.outcomeReviewId, "outcome_review_id");
  const decisionId = id(input.decisionId, "decision_id"), actorId = id(input.actorId, "actor_id");
  const actorName = input.actorName.trim().slice(0, 180) || actorId, reason = input.reason.trim().slice(0, 500);
  if (!/^\d+:\d+$/.test(input.expectedRevision)) throw new Error("invalid_proposal_outcome_revision");
  if (reason.length < 3) throw new Error("proposal_outcome_reason_required");
  if (input.membership.tenantId !== tenantId || input.membership.userId !== actorId) {
    throw new Error("proposal_outcome_actor_mismatch");
  }
  assertTenantCapability(input.membership, "manage_commercial");
  const ref = db.collection("commercial_os_proposal_outcome_reviews_v1").doc(outcomeReviewId);
  const decision = await db.runTransaction(async (tx) => {
    const outcomeSnap = await tx.get(ref), outcome = outcomeSnap.data();
    if (!outcome || outcome.tenantId !== tenantId || outcome.outcomeReviewId !== outcomeReviewId) {
      throw new Error("proposal_outcome_not_found");
    }
    if (["approved_for_apply", "applied", "dismissed"].includes(String(outcome.status))) {
      if (outcome.decisionId === decisionId && outcome.actorId === actorId &&
          outcome.decision === input.decision && outcome.reason === reason) {
        return { status: outcome.status as "approved_for_apply" | "applied" | "dismissed" };
      }
      throw new Error("proposal_outcome_already_decided");
    }
    if (outcome.status !== "pending") throw new Error("proposal_outcome_not_reviewable");
    if (snapshotRevision(outcomeSnap) !== input.expectedRevision) throw new Error("stale_proposal_outcome_review");
    const proposalId = id(outcome.proposalId, "proposal_id"), responseId = id(outcome.responseId, "response_id");
    const caseId = id(outcome.caseId, "case_id");
    const [proposalSnap, responseSnap, caseSnap] = await Promise.all([
      tx.get(db.collection("orcamentos").doc(proposalId)),
      tx.get(db.collection("commercial_os_proposal_responses_v1").doc(responseId)),
      tx.get(db.collection("commercial_cases_v1").doc(proposalDeliveryDigest(tenantId, caseId))),
    ]);
    const proposal = proposalSnap.data(), response = responseSnap.data(), caseData = caseSnap.data();
    if (proposal?.tenantId !== tenantId || proposal.commercialCaseId !== caseId || proposal.status !== "Enviado" ||
        Number(proposal.revision || 0) !== Number(outcome.proposalRevision) ||
        proposal.commercialDelivery?.customerResponse?.responseId !== responseId ||
        response?.tenantId !== tenantId || response.status !== "reviewed" ||
        response.humanReview?.reviewId !== outcome.responseReviewId ||
        (outcome.outcome === "accepted" ? response.humanReview.classification !== "accept"
          : response.humanReview.classification !== "decline") ||
        caseData?.tenantId !== tenantId || caseData.caseId !== caseId ||
        caseData.activeProposal?.responseId !== responseId) {
      throw new Error("stale_proposal_outcome_source");
    }
    const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: actorId,
      capability: "manage_commercial", module: "crm" });
    const assigned = outcome.assignedTo?.kind === "human" && outcome.assignedTo.id === actorId;
    if (!assigned && !hasTeamWideCommercialAccess(membership)) throw new Error("proposal_outcome_reviewer_not_assigned");
    const status = input.decision === "confirm" ? "approved_for_apply" : "dismissed";
    tx.update(ref, { status, decisionId, decision: input.decision, reason, actorId, actorName,
      decidedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return { status };
  });
  if (decision.status === "dismissed") return { status: "dismissed" as const, outcomeReviewId };
  return (dependencies.apply ?? applyProposalOutcomeReview)({ tenantId, outcomeReviewId }, db);
}

export async function runProposalOutcomePass(input: { tenantId?: string; limit?: number } = {},
  dependencies: { db?: Firestore; apply?: typeof applyProposalOutcomeReview } = {}) {
  const db = dependencies.db ?? adminDb, limit = Math.max(1, Math.min(10, input.limit ?? 5));
  let query = db.collection("commercial_os_proposal_outcome_reviews_v1")
    .where("status", "==", "approved_for_apply");
  if (input.tenantId) query = query.where("tenantId", "==", id(input.tenantId, "tenant_id"));
  const rows = await query.limit(limit).get(), results = [];
  for (const row of rows.docs) {
    const data = row.data();
    try { results.push({ outcomeReviewId: row.id,
      result: await (dependencies.apply ?? applyProposalOutcomeReview)({ tenantId: data.tenantId,
        outcomeReviewId: row.id }, db) }); }
    catch (error) { results.push({ outcomeReviewId: row.id,
      error: error instanceof Error ? error.message : "proposal_outcome_apply_failed" }); }
  }
  return { attempted: rows.size, results };
}
