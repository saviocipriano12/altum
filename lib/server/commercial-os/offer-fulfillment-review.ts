import { createHash } from "node:crypto";
import { FieldValue, type DocumentSnapshot, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { assertAssignedCommercialRecordAccess, hasTeamWideCommercialAccess } from "@/lib/server/commercial-access";
import { appointmentDateIso, AppointmentChangeError, createCommercialAppointmentInTransaction,
  prepareAppointmentReservation, runAppointmentTransaction } from "@/lib/server/crm/appointment-mutation";
import { appointmentTimeZone, appointmentWallTimeToIso } from "./appointment-wall-time";
import { assertTransactionalTenantAuthority } from "@/lib/server/tenant-operation-authority";
import { commercialWorkflowPatch } from "./case-workflow";
import { fulfillmentNoticeJobId, offerFulfillmentConfirmationDigest, renderOfferFulfillmentConfirmation,
  type OfferFulfillmentConfirmationProof } from "./offer-fulfillment-confirmation";
import type { OfferFulfillmentEvidence } from "./offer-fulfillment-specialist";
import { verifiedOfferDocument } from "./offer-specialist";
import { operatingPlanRefs } from "./operating-plan";

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export type OfferFulfillmentReview = {
  commercialFulfillmentReviewSchema: 1;
  tenantId: string;
  caseId: string;
  taskId: string;
  reviewId: string;
  chatId: string;
  leadId: string | null;
  fulfillmentKind: "appointment" | "proposal";
  offerId: string;
  offerName: string;
  sourceHash: string;
  checkedAt: string;
  evidence: OfferFulfillmentEvidence;
  status: "pending" | "applied" | "rejected";
  planVersionId: string;
  planRevision: number;
  caseVersion: number;
  application?: Record<string, unknown>;
  reviewedBy?: string;
  reviewReason?: string;
  createdAt: unknown;
  updatedAt: unknown;
};

export function offerFulfillmentReviewId(input: { tenantId: string; caseId: string; taskId: string }): string {
  return `fulfillment_${digest(input.tenantId, input.caseId, input.taskId)}`;
}

export function offerFulfillmentReviewRef(db: Firestore, input: {
  tenantId: string; caseId: string; taskId: string;
}) {
  return db.collection("commercial_os_fulfillment_reviews_v1").doc(offerFulfillmentReviewId(input));
}

export function offerFulfillmentReviewRevision(snapshot: DocumentSnapshot): string {
  if (!snapshot.updateTime) throw new Error("fulfillment_review_missing_revision");
  return `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
}

export function offerFulfillmentNoticeJobId(input: { tenantId: string; caseId: string; taskId: string }): string {
  return fulfillmentNoticeJobId(input.tenantId, input.caseId, input.taskId);
}

export function createOfferFulfillmentReviewInTransaction(tx: Transaction, input: {
  db: Firestore; tenantId: string; caseId: string; taskId: string; chatId: string;
  leadId: string | null; evidence: OfferFulfillmentEvidence; planVersionId: string;
  planRevision: number; caseVersion: number;
}) {
  const reviewId = offerFulfillmentReviewId(input);
  const ref = input.db.collection("commercial_os_fulfillment_reviews_v1").doc(reviewId);
  const now = FieldValue.serverTimestamp();
  const review: OfferFulfillmentReview = {
    commercialFulfillmentReviewSchema: 1, tenantId: input.tenantId, caseId: input.caseId,
    taskId: input.taskId, reviewId, chatId: input.chatId, leadId: input.leadId,
    fulfillmentKind: input.evidence.fulfillmentKind, offerId: input.evidence.offerId,
    offerName: input.evidence.offerName, sourceHash: input.evidence.sourceHash,
    checkedAt: input.evidence.checkedAt, evidence: input.evidence, status: "pending",
    planVersionId: input.planVersionId, planRevision: input.planRevision,
    caseVersion: input.caseVersion, createdAt: now, updatedAt: now,
  };
  tx.create(ref, review);
  return { ref, review };
}

type AppointmentConfirmation = { kind: "appointment"; startAt: string; endAt: string; timeZone?: string;
  location?: string | null; meetingUrl?: string | null; notes?: string | null };
type ProposalConfirmation = { kind: "proposal"; totalValue?: number | null;
  validUntil?: string | null; summary?: string | null };

function appointmentRange(confirmation: AppointmentConfirmation, configured: unknown) {
  const timeZone = appointmentTimeZone(configured);
  if (!timeZone) throw new Error("invalid_appointment_time_zone");
  if (confirmation.timeZone !== undefined && confirmation.timeZone !== timeZone) throw new Error("appointment_time_zone_changed");
  const parse = (value: unknown) => confirmation.timeZone === undefined ? appointmentDateIso(value)
    : appointmentWallTimeToIso(value, timeZone);
  const startAt = parse(confirmation.startAt), endAt = parse(confirmation.endAt);
  if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) throw new Error("invalid_appointment_range");
  return { timeZone, startAt, endAt };
}

function proposalValue(evidence: OfferFulfillmentEvidence, value: number | null | undefined): number {
  const from = evidence.draft.priceFrom, to = evidence.draft.priceTo;
  const exact = from !== null && to !== null && from === to ? from : null;
  const selected = value === undefined || value === null ? exact : value;
  if (selected === null || !Number.isFinite(selected) || selected < 0 || selected > 1_000_000_000) {
    throw new Error("fulfillment_proposal_value_required");
  }
  if (from !== null && selected < from || to !== null && selected > to) {
    throw new Error("fulfillment_proposal_value_out_of_source_range");
  }
  return Number(selected.toFixed(2));
}

function proposalSummary(evidence: OfferFulfillmentEvidence, supplied: unknown): string {
  const human = text(supplied, 4000);
  if (human) return human;
  const sourced = [evidence.draft.serviceScope, evidence.draft.deliverables]
    .map((value) => text(value, 1800)).filter(Boolean).join("\n\n");
  if (!sourced) throw new Error("fulfillment_proposal_summary_required");
  return sourced;
}

type FulfillmentTarget = { tenantId: string; caseId: string; taskId: string };

async function readFulfillmentReview(tx: Transaction, db: Firestore, { tenantId, caseId, taskId }: FulfillmentTarget) {
  const reviewRef = offerFulfillmentReviewRef(db, { tenantId, caseId, taskId });
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const taskRef = caseRef.collection("tasks").doc(digest(taskId));
  const { headRef } = operatingPlanRefs(db, tenantId);
  const [reviewSnap, caseSnap, taskSnap, headSnap, settingsSnap] = await Promise.all([
    tx.get(reviewRef), tx.get(caseRef), tx.get(taskRef), tx.get(headRef),
    tx.get(db.collection("tenant_settings").doc(tenantId)),
  ]);
  const review = reviewSnap.data() as OfferFulfillmentReview | undefined;
  if (!review || review.tenantId !== tenantId || review.caseId !== caseId || review.taskId !== taskId ||
      review.reviewId !== reviewRef.id) throw new Error("fulfillment_review_not_found");
  return { reviewRef, caseRef, taskRef, reviewSnap, caseSnap, taskSnap, headSnap, settingsSnap, review };
}

async function validatePendingFulfillmentReview(tx: Transaction, db: Firestore, records: Awaited<ReturnType<typeof readFulfillmentReview>>,
  input: { expectedRevision: string }, reviewerId: string, decision: "confirm" | "reject") {
  const { review, reviewSnap, caseSnap, taskSnap, headSnap } = records;
  const { tenantId, caseId, taskId } = review;
  if (review.status !== "pending") throw new Error("stale_fulfillment_review");
  if (offerFulfillmentReviewRevision(reviewSnap) !== input.expectedRevision) {
    throw new Error("stale_fulfillment_review");
  }
  const state = caseSnap.data(), task = taskSnap.data(), head = headSnap.data();
  const evidence = review.evidence;
  if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
      state.primaryChatId !== review.chatId ||
      task?.tenantId !== tenantId || task.caseId !== caseId || task.taskId !== taskId ||
      task.status !== "completed" || task.result?.source !== "offer_fulfillment_draft" ||
      task.result.sourceHash !== review.sourceHash || task.result.offerId !== review.offerId ||
      head?.tenantId !== tenantId || head.activeVersionId !== review.planVersionId ||
      head.revision !== review.planRevision) throw new Error("stale_fulfillment_review");
  const capability = decision === "reject" ? "respond_inbox"
    : review.fulfillmentKind === "appointment" ? "edit_leads" : "manage_commercial";
  const membership = await assertTransactionalTenantAuthority(tx, { tenantId, userId: reviewerId,
    capability, module: "crm" });
  if (state.owner?.kind !== "human" || state.owner.id !== reviewerId) {
    if (!hasTeamWideCommercialAccess(membership)) throw new Error("fulfillment_review_reviewer_not_owner");
  }
  const chat = (await tx.get(db.collection("chats").doc(id(review.chatId, "chat_id")))).data();
  if (chat?.tenantId !== tenantId || chat.leadId !== review.leadId || !review.leadId) {
    throw new Error("fulfillment_review_lead_not_linked");
  }
  const leadRef = db.collection("leads").doc(id(review.leadId, "lead_id"));
  const leadSnap = await tx.get(leadRef), lead = leadSnap.data();
  if (!lead || lead.tenantId !== tenantId) throw new Error("fulfillment_review_lead_changed");
  assertAssignedCommercialRecordAccess(membership, reviewerId, lead);
  const offer = (await tx.get(db.collection("kb_docs").doc(id(review.offerId, "offer_id"))));
  const currentOffer = offer.exists && verifiedOfferDocument(offer.id, offer.data()!, tenantId);
  if (!currentOffer || currentOffer.sourceHash !== review.sourceHash ||
      evidence.sourceHash !== review.sourceHash || evidence.offerId !== review.offerId) {
    throw new Error("fulfillment_review_offer_changed");
  }
  return { leadRef, leadSnap, lead, state, evidence };
}

export async function checkOfferFulfillmentAppointment(input: FulfillmentTarget & { expectedRevision: string;
  reviewerId: string; confirmation: AppointmentConfirmation }, db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const taskId = id(input.taskId, "task_id"), reviewerId = id(input.reviewerId, "reviewer_id");
  return db.runTransaction(async (tx) => {
    const records = await readFulfillmentReview(tx, db, { tenantId, caseId, taskId });
    if (records.review.fulfillmentKind !== "appointment" || input.confirmation.kind !== "appointment") {
      throw new Error("fulfillment_confirmation_kind_mismatch");
    }
    const { leadRef } = await validatePendingFulfillmentReview(tx, db, records, input, reviewerId, "confirm");
    const { startAt, endAt } = appointmentRange(input.confirmation, records.settingsSnap.get("timezone"));
    try {
      await prepareAppointmentReservation(tx, { tenantId, appointmentId: "", status: "scheduled",
        startAt, endAt, leadId: leadRef.id, ownerUserId: reviewerId }, db);
      return { available: true };
    } catch (error) {
      if (error instanceof AppointmentChangeError && error.code === "appointment_conflict") return { available: false };
      throw error;
    }
  }, { readOnly: true });
}

/** Commits a human-confirmed fulfillment into the existing CRM domain.
 * It never sends a customer message and never accepts stale offer evidence. */
export async function reviewOfferFulfillment(input: {
  tenantId: string; caseId: string; taskId: string; expectedRevision: string;
  reviewerId: string; reviewerName: string; decision: "confirm" | "reject";
  reason: string; confirmation?: AppointmentConfirmation | ProposalConfirmation;
}, db: Firestore = adminDb): Promise<{ status: "applied" | "rejected" | "duplicate";
  application?: Record<string, unknown> }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const taskId = id(input.taskId, "task_id"), reviewerId = id(input.reviewerId, "reviewer_id");
  const reason = text(input.reason, 500), reviewerName = text(input.reviewerName, 180) || reviewerId;
  if (!reason || !/^\d+:\d+$/.test(input.expectedRevision) ||
      !["confirm", "reject"].includes(input.decision)) throw new Error("invalid_fulfillment_review");
  const applyReview = async (tx: Transaction) => {
    const records = await readFulfillmentReview(tx, db, { tenantId, caseId, taskId });
    const { reviewRef, caseRef, taskRef, reviewSnap, settingsSnap, review } = records;
    if (review.status === "applied" || review.status === "rejected") {
      return { status: "duplicate" as const, ...(review.application ? { application: review.application } : {}) };
    }
    const { leadRef, leadSnap, lead, state, evidence } = await validatePendingFulfillmentReview(tx, db, records, input, reviewerId, input.decision);
    const now = FieldValue.serverTimestamp();
    if (input.decision === "reject") {
      tx.update(reviewRef, { status: "rejected", reviewedBy: reviewerId, reviewerName,
        reviewReason: reason, reviewedAt: now, updatedAt: now });
      tx.update(taskRef, { fulfillmentReviewStatus: "rejected", updatedAt: now });
      return { status: "rejected" as const };
    }
    if (!input.confirmation || input.confirmation.kind !== review.fulfillmentKind) {
      throw new Error("fulfillment_confirmation_kind_mismatch");
    }
    const key = digest(tenantId, caseId, taskId, reviewRef.id);
    let application: Record<string, unknown>;
    let confirmationProof: OfferFulfillmentConfirmationProof;
    if (input.confirmation.kind === "appointment") {
      const { startAt, endAt, timeZone } = appointmentRange(input.confirmation, settingsSnap.get("timezone"));
      const appointmentRef = db.collection("appointments").doc(`commercial_os_${key}`);
      const created = await createCommercialAppointmentInTransaction(tx, { tenantId, userId: reviewerId,
        userName: reviewerName, leadId: leadRef.id, expectedLead: leadSnap, ownerUserId: reviewerId,
        data: { title: `Atendimento - ${review.offerName}`, type: "reuniao", status: "scheduled",
          startAt, endAt,
          location: text(input.confirmation.location, 240) || null,
          meetingUrl: text(input.confirmation.meetingUrl, 1200) || null,
          notes: text(input.confirmation.notes, 4000) || null } }, appointmentRef,
      { source: "commercial_os", reviewId: reviewRef.id, reviewGeneration: reviewSnap.createTime!,
        caseId, taskId, offerId: review.offerId, sourceHash: review.sourceHash });
      const applicationHash = offerFulfillmentConfirmationDigest("appointment", tenantId, appointmentRef.id,
        startAt, endAt, "scheduled", `Atendimento - ${review.offerName}`, "commercial_os", reviewRef.id,
        caseId, taskId, review.offerId, review.sourceHash);
      application = { appointmentId: created.appointmentId, startAt, endAt,
        completionMeaning: "appointment_committed_customer_notice_pending" };
      confirmationProof = { source: "offer_fulfillment_application", fulfillmentKind: "appointment",
        taskId, reviewId: reviewRef.id, offerId: review.offerId, offerName: review.offerName,
        sourceHash: review.sourceHash, applicationRecordId: appointmentRef.id, applicationHash,
        application: { kind: "appointment", startAt, endAt, timeZone } };
    } else {
      const total = proposalValue(evidence, input.confirmation.totalValue);
      const summary = proposalSummary(evidence, input.confirmation.summary);
      const validUntil = text(input.confirmation.validUntil, 10) || null;
      if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) {
        throw new Error("fulfillment_proposal_validity_invalid");
      }
      const proposalRef = db.collection("orcamentos").doc(`commercial_os_${key}`);
      const existing = await tx.get(proposalRef);
      if (existing.exists) throw new Error("fulfillment_proposal_target_conflict");
      tx.create(proposalRef, { tenantId, clientId: tenantId, leadId: review.leadId,
        leadName: text(lead.nome, 180) || "Cliente", leadCompany: text(lead.empresa, 180) || null,
        titulo: `Proposta - ${review.offerName}`, tipo: "Proposta comercial", status: "Rascunho",
        valorTotal: total, validade: validUntil, resumo: summary,
        ownerId: text(lead.ownerId || lead.assignedTo, 180) || reviewerId,
        owner: text(lead.owner || lead.ownerName, 180) || reviewerName,
        createdBy: reviewerId, createdByName: reviewerName, source: "commercial_os",
        commercialOsReviewId: reviewRef.id, commercialCaseId: caseId, commercialTaskId: taskId,
        commercialOfferId: review.offerId, commercialOfferSourceHash: review.sourceHash,
        createdAt: now, updatedAt: now });
      tx.create(leadRef.collection("events").doc(`commercial_os_proposal_${key}`), { tenantId,
        type: "budget_created", title: "Proposta criada", detail: `Rascunho de ${review.offerName} confirmado pela equipe.`,
        budgetId: proposalRef.id, actorId: reviewerId, actorName: reviewerName,
        source: "commercial_os", commercialOsReviewId: reviewRef.id, createdAt: now });
      const summaryHash = offerFulfillmentConfirmationDigest(summary);
      const applicationHash = offerFulfillmentConfirmationDigest("proposal", tenantId, proposalRef.id,
        "Rascunho", total, validUntil, summaryHash, "commercial_os", reviewRef.id,
        caseId, taskId, review.offerId, review.sourceHash);
      application = { proposalId: proposalRef.id, proposalStatus: "Rascunho", totalValue: total,
        validUntil, completionMeaning: "proposal_draft_committed_customer_notice_pending" };
      confirmationProof = { source: "offer_fulfillment_application", fulfillmentKind: "proposal",
        taskId, reviewId: reviewRef.id, offerId: review.offerId, offerName: review.offerName,
        sourceHash: review.sourceHash, applicationRecordId: proposalRef.id, applicationHash,
        application: { kind: "proposal", status: "Rascunho", totalValue: total,
          validUntil, summaryHash } };
    }
    const noticeJobId = offerFulfillmentNoticeJobId({ tenantId, caseId, taskId });
    const noticeText = renderOfferFulfillmentConfirmation(confirmationProof);
    tx.create(db.collection("commercial_os_fulfillment_notice_jobs_v1").doc(noticeJobId), {
      commercialFulfillmentNoticeJobSchema: 1, tenantId, caseId, taskId,
      reviewId: reviewRef.id, jobId: noticeJobId, chatId: review.chatId, leadId: review.leadId,
      reviewerId, fulfillmentKind: review.fulfillmentKind, offerId: review.offerId,
      sourceHash: review.sourceHash, proof: confirmationProof, text: noticeText,
      status: "pending", attempts: 0, planVersionId: review.planVersionId,
      planRevision: review.planRevision, createdAt: now, updatedAt: now,
    });
    const nextVersion = Number(state.version) + 1;
    const eventSourceId = `fulfillment-review:${reviewRef.id}`;
    tx.create(caseRef.collection("events").doc(digest(eventSourceId)), { tenantId, caseId,
      sourceId: eventSourceId, kind: "system_event", referenceId: reviewRef.id,
      version: nextVersion, createdAt: now });
    tx.update(caseRef, { version: nextVersion, updatedAt: now,
      ...commercialWorkflowPatch({ state: "executing", caseVersion: nextVersion,
        sourceKind: "event", sourceId: noticeJobId }) });
    tx.update(taskRef, { fulfillmentReviewStatus: "applied", fulfillmentApplication: application,
      fulfillmentNoticeJobId: noticeJobId, updatedAt: now });
    tx.update(reviewRef, { status: "applied", application, reviewedBy: reviewerId, reviewerName,
      reviewReason: reason, reviewedAt: now, appliedAt: now, updatedAt: now });
    tx.create(db.collection("audit_logs").doc(`commercial_os_fulfillment_${key}`), { tenantId,
      type: "commercial_os_fulfillment_applied", caseId, taskId, reviewId: reviewRef.id,
      offerId: review.offerId, sourceHash: review.sourceHash, fulfillmentKind: review.fulfillmentKind,
      actorId: reviewerId, actorName: reviewerName, application,
      noticeJobId, completionMeaning: "internal_records_committed_customer_notice_pending", createdAt: now });
    return { status: "applied" as const, application };
  };
  return input.decision === "confirm" && input.confirmation?.kind === "appointment"
    ? runAppointmentTransaction(applyReview, db)
    : db.runTransaction(applyReview);
}
