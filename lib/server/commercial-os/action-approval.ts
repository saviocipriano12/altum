import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getTenantCapabilities, type TenantMembership } from "@/lib/server/tenant";
import { actionMatchesCommercialOsActivation, commercialOsActivationRefs,
  isCertifiedCommercialOsExecution } from "./activation-readiness";
import type { CommercialAction } from "./action-store";
import { commercialWorkflowPatch } from "./case-workflow";
import { operatingPlanRefs } from "./operating-plan";

export type CommercialActionApproval = {
  tenantId: string;
  caseId: string;
  actionId: string;
  decisionId: string;
  decision: "approved" | "rejected";
  reviewerId: string;
  reviewerName?: string;
  reason: string;
  payloadHash: string;
  planVersionId: string;
  planRevision: number;
  activationCertificateId?: string;
  createdAt: unknown;
};

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function id(value: unknown, field: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function membershipAllowsReview(data: FirebaseFirestore.DocumentData | undefined, tenantId: string,
  reviewerId: string): boolean {
  if (data?.tenantId !== tenantId || data.userId !== reviewerId || data.status !== "active") return false;
  const membership = { role: data.role, status: data.status,
    capabilities: Array.isArray(data.capabilities) ? data.capabilities : [],
    capabilitiesConfigured: Object.prototype.hasOwnProperty.call(data, "capabilities"),
  } as Pick<TenantMembership, "role" | "status" | "capabilities" | "capabilitiesConfigured">;
  return getTenantCapabilities(membership).includes("respond_inbox");
}

/** Human supervision is immutable evidence attached to the exact action payload and plan revision. */
export async function reviewCommercialAction(input: {
  tenantId: string; caseId: string; actionId: string; decisionId: string;
  reviewerId: string; decision: "approved" | "rejected"; reason: string;
  reviewerName?: string; expectedRevision?: string;
}, db: Firestore = adminDb): Promise<{ status: "recorded" | "duplicate" | "already_reviewed";
  decision: "approved" | "rejected"; reviewerName?: string }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const actionId = id(input.actionId, "action_id"), decisionId = id(input.decisionId, "decision_id");
  const reviewerId = id(input.reviewerId, "reviewer_id"), reason = input.reason.trim();
  const reviewerName = input.reviewerName?.trim().slice(0, 180);
  if (!reason || reason.length > 500 || !["approved", "rejected"].includes(input.decision)) {
    throw new Error("invalid_action_review");
  }
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const actionRef = caseRef.collection("actions").doc(digest(actionId));
  const decisionRef = actionRef.collection("approvals").doc(digest(decisionId));
  const memberRef = db.collection("tenant_users").doc(`${tenantId}_${reviewerId}`);
  const settingsRef = db.collection("tenant_settings").doc(tenantId);
  const workRef = db.collection("commercial_os_case_work_v1").doc(digest(tenantId, caseId));
  const { headRef: planHeadRef } = operatingPlanRefs(db, tenantId);
  const { headRef: activationHeadRef } = commercialOsActivationRefs(db, tenantId);
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, actionSnapshot, decisionSnapshot, memberSnapshot, settingsSnapshot,
      planHeadSnapshot, activationSnapshot, workSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(actionRef), tx.get(decisionRef), tx.get(memberRef), tx.get(settingsRef),
      tx.get(planHeadRef), tx.get(activationHeadRef), tx.get(workRef),
    ]);
    const action = actionSnapshot.data() as CommercialAction | undefined;
    if (!action || action.tenantId !== tenantId || action.caseId !== caseId || action.actionId !== actionId) {
      throw new Error("action_not_found");
    }
    if (decisionSnapshot.exists) {
      const previous = decisionSnapshot.data() as CommercialActionApproval;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId || previous.actionId !== actionId ||
          previous.decisionId !== decisionId || previous.reviewerId !== reviewerId ||
          previous.decision !== input.decision || previous.reason !== reason ||
          previous.payloadHash !== action.payloadHash) throw new Error("approval_decision_conflict");
      return { status: "duplicate" as const, decision: previous.decision };
    }
    const canReview = membershipAllowsReview(memberSnapshot.data(), tenantId, reviewerId);
    if (input.expectedRevision && (action.approvalStatus === "approved" || action.approvalStatus === "rejected")) {
      if (!canReview) throw new Error("action_reviewer_unavailable");
      return { status: "already_reviewed" as const, decision: action.approvalStatus, reviewerName: action.reviewedByName };
    }
    if (!isCertifiedCommercialOsExecution({ settings: settingsSnapshot.data(),
      planHead: planHeadSnapshot.data(), activation: activationSnapshot.data() })) {
      throw new Error("commercial_os_not_exclusive_executor");
    }
    if (!canReview) throw new Error("action_reviewer_unavailable");
    if (input.expectedRevision && input.expectedRevision !== `${actionSnapshot.updateTime?.seconds}:${actionSnapshot.updateTime?.nanoseconds}`) {
      throw new Error("stale_action_review");
    }
    const state = caseSnapshot.data();
    if (state?.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        state.version !== action.caseVersion || action.status !== "proposed") throw new Error("stale_action_review");
    if (action.authority !== "propose" || action.approvalStatus) throw new Error("action_review_not_required");
    if (planHeadSnapshot.data()?.activeVersionId !== action.planVersionId ||
        planHeadSnapshot.data()?.revision !== action.planRevision) throw new Error("stale_operating_plan");
    if (!actionMatchesCommercialOsActivation(action, activationSnapshot.data())) {
      throw new Error("stale_action_activation");
    }
    const now = FieldValue.serverTimestamp();
    const approval: CommercialActionApproval = { tenantId, caseId, actionId, decisionId,
      decision: input.decision, reviewerId, ...(reviewerName ? { reviewerName } : {}), reason, payloadHash: action.payloadHash,
      planVersionId: action.planVersionId, planRevision: action.planRevision,
      ...(action.activationCertificateId ? { activationCertificateId: action.activationCertificateId } : {}),
      createdAt: now };
    tx.create(decisionRef, approval);
    tx.update(actionRef, { approvalStatus: input.decision, approvalDecisionId: decisionId,
      reviewedBy: reviewerId, ...(reviewerName ? { reviewedByName: reviewerName } : {}), reviewedAt: now, updatedAt: now,
      ...(input.decision === "rejected" ? { status: "rejected" } : {}) });
    if (input.decision === "rejected") {
      tx.update(caseRef, commercialWorkflowPatch({ state: "blocked", caseVersion: state.version,
        sourceKind: "action", sourceId: actionId }));
    } else {
      const work = workSnapshot.data();
      if (work && (work.tenantId !== tenantId || work.caseId !== caseId ||
          !Number.isSafeInteger(work.revision) || work.revision < 1)) throw new Error("invalid_case_work_scope");
      const leaseActive = work?.status === "processing" && Number(work.leaseUntilMs) > Date.now();
      tx.set(workRef, { tenantId, caseId, latestSourceId: `approval:${decisionId}`,
        latestEventVersion: state.version, revision: Number(work?.revision || 0) + 1,
        status: leaseActive ? "processing" : "pending", attempts: 0,
        activationCertificateId: activationSnapshot.data()?.certificateId ?? FieldValue.delete(),
        nextAttemptAtMs: FieldValue.delete(), updatedAt: now,
        ...(work ? {} : { createdAt: now }) }, { merge: true });
    }
    return { status: "recorded" as const, decision: input.decision };
  });
}
