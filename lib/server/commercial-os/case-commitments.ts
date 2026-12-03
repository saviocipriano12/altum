import { createHash } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { CaseOwner } from "./case-store";

export type CommitmentStatus = "open" | "reported_done" | "fulfilled" | "canceled" | "escalated";
export type CaseCommitment = {
  commercialCommitmentSchema: 1;
  tenantId: string;
  caseId: string;
  commitmentId: string;
  title: string;
  dueAtMs: number;
  createdBy: CaseOwner;
  assignedTo: CaseOwner;
  promiseSourceId: string;
  status: CommitmentStatus;
  caseVersion: number;
  createdAt: unknown;
  updatedAt: unknown;
};

function id(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 240 || normalized.includes("/")) throw new Error(`invalid_${field}`);
  return normalized;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function sameOwner(left: CaseOwner | null, right: CaseOwner): boolean {
  return left?.kind === right.kind && left.id === right.id;
}

function refs(db: Firestore, tenantId: string, caseId: string, commitmentId: string) {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(tenantId, caseId));
  return { caseRef, commitmentRef: caseRef.collection("commitments").doc(digest(commitmentId)) };
}

export async function createCaseCommitment(input: {
  tenantId: string; caseId: string; commitmentId: string; title: string; dueAtMs: number;
  createdBy: CaseOwner; assignedTo: CaseOwner; promiseSourceId: string; expectedCaseVersion: number;
}, db: Firestore = adminDb): Promise<{ status: "created" | "duplicate"; commitment: CaseCommitment }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const commitmentId = id(input.commitmentId, "commitment_id"), promiseSourceId = id(input.promiseSourceId, "promise_source_id");
  const title = input.title.trim();
  if (!title || title.length > 300) throw new Error("invalid_commitment_title");
  if (!Number.isSafeInteger(input.dueAtMs) || input.dueAtMs < 1) throw new Error("invalid_due_at");
  if (!Number.isSafeInteger(input.expectedCaseVersion) || input.expectedCaseVersion < 1) throw new Error("invalid_expected_version");
  const createdBy = { kind: input.createdBy.kind, id: id(input.createdBy.id, "creator_id") };
  const assignedTo = { kind: input.assignedTo.kind, id: id(input.assignedTo.id, "assignee_id") };
  if (!["human", "agent"].includes(createdBy.kind) || !["human", "agent"].includes(assignedTo.kind)) throw new Error("invalid_commitment_owner");
  const { caseRef, commitmentRef } = refs(db, tenantId, caseId, commitmentId);
  const sourceRef = caseRef.collection("events").doc(digest(promiseSourceId));
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, sourceSnapshot, commitmentSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(sourceRef), tx.get(commitmentRef),
    ]);
    const currentCase = caseSnapshot.data(), source = sourceSnapshot.data();
    if (!currentCase || currentCase.tenantId !== tenantId || currentCase.caseId !== caseId) throw new Error("case_not_found");
    if (commitmentSnapshot.exists) {
      const previous = commitmentSnapshot.data() as CaseCommitment;
      if (previous.tenantId !== tenantId || previous.caseId !== caseId || previous.commitmentId !== commitmentId ||
          previous.title !== title || previous.dueAtMs !== input.dueAtMs || previous.promiseSourceId !== promiseSourceId ||
          !sameOwner(previous.createdBy, createdBy) || !sameOwner(previous.assignedTo, assignedTo)) throw new Error("commitment_id_conflict");
      return { status: "duplicate" as const, commitment: previous };
    }
    if (currentCase.version !== input.expectedCaseVersion) throw new Error("stale_case_version");
    if (currentCase.routeActive === false) throw new Error("inactive_case");
    if (!sameOwner(currentCase.owner, createdBy)) throw new Error("not_case_owner");
    if (!source || source.tenantId !== tenantId || source.caseId !== caseId || source.sourceId !== promiseSourceId ||
        !["human_message", "assistant_message"].includes(source.kind)) throw new Error("invalid_promise_evidence");
    const now = FieldValue.serverTimestamp();
    const commitment: CaseCommitment = { commercialCommitmentSchema: 1, tenantId, caseId, commitmentId,
      title, dueAtMs: input.dueAtMs,
      createdBy, assignedTo, promiseSourceId, status: "open", caseVersion: currentCase.version + 1,
      createdAt: now, updatedAt: now };
    tx.update(caseRef, { version: commitment.caseVersion, updatedAt: now });
    tx.create(commitmentRef, commitment);
    return { status: "created" as const, commitment };
  });
}

const transitions: Record<CommitmentStatus, CommitmentStatus[]> = {
  open: ["reported_done", "fulfilled", "canceled", "escalated"],
  reported_done: ["fulfilled", "canceled", "escalated"],
  escalated: ["reported_done", "fulfilled", "canceled"],
  fulfilled: [], canceled: [],
};

export async function transitionCaseCommitment(input: {
  tenantId: string; caseId: string; commitmentId: string; transitionId: string;
  to: Exclude<CommitmentStatus, "open">; expectedCaseVersion: number;
  evidence: { kind: "message"; sourceId: string } | { kind: "delivered_action"; actionId: string; receiptId: string };
}, db: Firestore = adminDb): Promise<{ status: "changed" | "duplicate"; commitmentStatus: CommitmentStatus }> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const commitmentId = id(input.commitmentId, "commitment_id"), transitionId = id(input.transitionId, "transition_id");
  if (!["reported_done", "fulfilled", "canceled", "escalated"].includes(input.to)) throw new Error("invalid_commitment_transition");
  if (!Number.isSafeInteger(input.expectedCaseVersion) || input.expectedCaseVersion < 1) throw new Error("invalid_expected_version");
  const evidence = input.evidence.kind === "message"
    ? { kind: "message" as const, sourceId: id(input.evidence.sourceId, "evidence_source_id") }
    : { kind: "delivered_action" as const, actionId: id(input.evidence.actionId, "action_id"), receiptId: id(input.evidence.receiptId, "receipt_id") };
  if (input.to === "fulfilled" ? evidence.kind !== "delivered_action" : evidence.kind !== "message") throw new Error("invalid_commitment_completion_evidence");
  const { caseRef, commitmentRef } = refs(db, tenantId, caseId, commitmentId);
  const transitionRef = commitmentRef.collection("transitions").doc(digest(transitionId));
  const evidenceRef = evidence.kind === "message" ? caseRef.collection("events").doc(digest(evidence.sourceId))
    : caseRef.collection("actions").doc(digest(evidence.actionId)).collection("receipts").doc(digest(evidence.receiptId));
  const actionRef = evidence.kind === "delivered_action" ? caseRef.collection("actions").doc(digest(evidence.actionId)) : null;
  return db.runTransaction(async (tx) => {
    const [caseSnapshot, commitmentSnapshot, transitionSnapshot, evidenceSnapshot, actionSnapshot] = await Promise.all([
      tx.get(caseRef), tx.get(commitmentRef), tx.get(transitionRef), tx.get(evidenceRef),
      actionRef ? tx.get(actionRef) : Promise.resolve(null),
    ]);
    const currentCase = caseSnapshot.data(), commitment = commitmentSnapshot.data() as CaseCommitment | undefined;
    if (!currentCase || currentCase.tenantId !== tenantId || currentCase.caseId !== caseId) throw new Error("case_not_found");
    if (!commitment || commitment.tenantId !== tenantId || commitment.caseId !== caseId || commitment.commitmentId !== commitmentId) throw new Error("commitment_not_found");
    if (transitionSnapshot.exists) {
      const previous = transitionSnapshot.data();
      if (previous?.tenantId !== tenantId || previous?.caseId !== caseId || previous?.commitmentId !== commitmentId ||
          previous?.transitionId !== transitionId || previous?.to !== input.to || JSON.stringify(previous?.evidence) !== JSON.stringify(evidence)) {
        throw new Error("commitment_transition_conflict");
      }
      return { status: "duplicate" as const, commitmentStatus: commitment.status };
    }
    if (currentCase.version !== input.expectedCaseVersion) throw new Error("stale_case_version");
    if (!transitions[commitment.status]?.includes(input.to)) throw new Error("invalid_commitment_transition");
    const proof = evidenceSnapshot.data();
    if (!proof || proof.tenantId !== tenantId || proof.caseId !== caseId) throw new Error("invalid_commitment_evidence");
    if (evidence.kind === "message" && (proof.sourceId !== evidence.sourceId ||
        (input.to === "reported_done" && proof.kind !== "human_message") ||
        (input.to !== "reported_done" && !["human_message", "customer_message"].includes(proof.kind)))) throw new Error("invalid_commitment_evidence");
    if (evidence.kind === "delivered_action" && (proof.actionId !== evidence.actionId || proof.receiptId !== evidence.receiptId ||
        proof.status !== "delivered" || actionSnapshot?.data()?.commitmentId !== commitmentId ||
        actionSnapshot?.data()?.status !== "delivered" || actionSnapshot?.data()?.tenantId !== tenantId ||
        actionSnapshot?.data()?.caseId !== caseId)) throw new Error("invalid_commitment_evidence");
    const now = FieldValue.serverTimestamp(), caseVersion = currentCase.version + 1;
    tx.update(caseRef, { version: caseVersion, updatedAt: now });
    tx.update(commitmentRef, { status: input.to, caseVersion, updatedAt: now, lastTransitionId: transitionId });
    tx.create(transitionRef, { tenantId, caseId, commitmentId, transitionId, from: commitment.status, to: input.to,
      evidence, caseVersion, createdAt: now });
    return { status: "changed" as const, commitmentStatus: input.to };
  });
}

export async function getCaseCommitments(input: { tenantId: string; caseId: string }, db: Firestore = adminDb,
  tx?: Transaction): Promise<CaseCommitment[]> {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const { caseRef } = refs(db, tenantId, caseId, "unused");
  const query = caseRef.collection("commitments").limit(101);
  const snapshot = tx ? await tx.get(query) : await query.get();
  if (snapshot.size > 100) throw new Error("case_commitment_limit_exceeded");
  return snapshot.docs.map((row) => {
    const item = row.data();
    if (item.tenantId !== tenantId || item.caseId !== caseId) throw new Error("commitment_scope_conflict");
    return item as CaseCommitment;
  });
}
