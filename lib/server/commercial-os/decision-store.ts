import { createHash } from "node:crypto";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseOwner } from "./case-store";
import type { ValidatedCommercialDecision } from "./decision-contract";
import { operatingPlanRefs } from "./operating-plan";
import { commercialWorkflowPatch } from "./case-workflow";

export type StoredCommercialDecision = {
  tenantId: string; caseId: string; decisionId: string; sourceId: string; roleId: string;
  owner: CaseOwner; caseVersion: number; planVersionId: string; planRevision: number;
  decision: ValidatedCommercialDecision; model: string; status: "selected" | "applied" | "stale";
  resultId?: string; createdAt: unknown; updatedAt: unknown;
};

function id(value: string, field: string): string {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function commercialDecisionRef(input: { tenantId: string; caseId: string; sourceId: string }, db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const sourceId = id(input.sourceId, "source_id");
  return db.collection("commercial_cases_v1").doc(digest(tenantId, caseId)).collection("decisions").doc(digest(sourceId));
}

export async function getCommercialDecision(input: { tenantId: string; caseId: string; sourceId: string },
  db: Firestore = adminDb): Promise<StoredCommercialDecision | null> {
  const data = (await commercialDecisionRef(input, db).get()).data();
  if (!data) return null;
  if (data.tenantId !== input.tenantId || data.caseId !== input.caseId || data.sourceId !== input.sourceId) {
    throw new Error("decision_scope_conflict");
  }
  return data as StoredCommercialDecision;
}

export async function saveCommercialDecision(input: {
  tenantId: string; caseId: string; roleId: string; owner: CaseOwner;
  decision: ValidatedCommercialDecision; planVersionId: string; planRevision: number; model: string;
}, db: Firestore = adminDb): Promise<{ status: "selected" | "duplicate"; record: StoredCommercialDecision }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const sourceId = id(input.decision.sourceId, "source_id"), roleId = id(input.roleId, "role_id");
  const model = id(input.model, "decision_model"), planVersionId = id(input.planVersionId, "plan_version_id");
  const { headRef } = operatingPlanRefs(db, tenantId);
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  const eventRef = caseRef.collection("events").doc(digest(sourceId));
  const decisionRef = commercialDecisionRef({ tenantId, caseId, sourceId }, db);
  return db.runTransaction(async (tx) => {
    const [current, event, existing, head] = await Promise.all([
      tx.get(caseRef), tx.get(eventRef), tx.get(decisionRef), tx.get(headRef),
    ]);
    if (existing.exists) {
      const record = existing.data() as StoredCommercialDecision;
      if (record.tenantId !== tenantId || record.caseId !== caseId || record.sourceId !== sourceId) {
        throw new Error("decision_scope_conflict");
      }
      return { status: "duplicate" as const, record };
    }
    const state = current.data();
    if (!state || state.tenantId !== tenantId || state.caseId !== caseId || state.routeActive === false ||
        state.version !== input.decision.caseVersion || state.owner?.kind !== input.owner.kind ||
        state.owner?.id !== input.owner.id) throw new Error("stale_case_decision");
    if (event.data()?.tenantId !== tenantId || event.data()?.caseId !== caseId ||
        event.data()?.sourceId !== sourceId ||
        !["customer_message", "specialist_result"].includes(event.data()?.kind)) {
      throw new Error("decision_source_not_actionable");
    }
    if (head.data()?.tenantId !== tenantId || head.data()?.activeVersionId !== planVersionId ||
        head.data()?.revision !== input.planRevision) throw new Error("stale_decision_plan");
    const now = FieldValue.serverTimestamp();
    const record: StoredCommercialDecision = { tenantId, caseId, decisionId: digest(sourceId), sourceId,
      roleId, owner: input.owner, caseVersion: input.decision.caseVersion, planVersionId,
      planRevision: input.planRevision, decision: input.decision, model, status: "selected",
      createdAt: now, updatedAt: now };
    tx.create(decisionRef, record);
    return { status: "selected" as const, record };
  });
}

export async function markCommercialDecision(input: {
  tenantId: string; caseId: string; sourceId: string; status: "applied" | "stale"; resultId?: string;
  markBlocked?: boolean;
}, db: Firestore = adminDb) {
  const ref = commercialDecisionRef(input, db);
  if (input.markBlocked && input.status !== "applied") throw new Error("invalid_decision_workflow");
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  await db.runTransaction(async (tx) => {
    const [current, caseSnapshot] = await Promise.all([tx.get(ref), input.markBlocked
      ? tx.get(caseRef) : Promise.resolve(null)]);
    const data = current.data();
    if (!data || data.tenantId !== input.tenantId || data.caseId !== input.caseId ||
        data.sourceId !== input.sourceId) throw new Error("decision_scope_conflict");
    if (data.status === input.status && data.resultId === input.resultId) return;
    if (data.status !== "selected") throw new Error("decision_already_finalized");
    if (input.markBlocked) {
      const state = caseSnapshot?.data();
      if (state?.tenantId !== input.tenantId || state.caseId !== input.caseId ||
          state.version !== data.caseVersion || state.owner?.kind !== data.owner?.kind ||
          state.owner?.id !== data.owner?.id) throw new Error("stale_case_decision");
      tx.update(caseRef, commercialWorkflowPatch({ state: "blocked", caseVersion: data.caseVersion,
        sourceKind: "decision", sourceId: data.decisionId }));
    }
    tx.update(ref, { status: input.status, ...(input.resultId ? { resultId: id(input.resultId, "result_id") } : {}),
      updatedAt: FieldValue.serverTimestamp() });
  });
}
