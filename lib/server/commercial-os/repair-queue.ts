import { createHash } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

export type CommercialRepairKind = "text_projection" | "media_projection" | "whatsapp_receipt" | "deferred_handoff";

function id(value: string, field: string): string {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error(`invalid_${field}`);
  return clean;
}

function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function commercialRepairRef(input: { tenantId: string; caseId: string; actionId: string; kind: CommercialRepairKind },
  db: Firestore = adminDb) {
  const tenantId = id(input.tenantId, "tenant_id"), caseId = id(input.caseId, "case_id");
  const actionId = id(input.actionId, "action_id");
  if (!["text_projection", "media_projection", "whatsapp_receipt", "deferred_handoff"].includes(input.kind)) {
    throw new Error("invalid_repair_kind");
  }
  return db.collection("commercial_os_repairs_v1").doc(tenantId).collection("items")
    .doc(digest(caseId, actionId, input.kind));
}

type RepairInput = {
  tenantId: string; caseId: string; actionId: string; kind: CommercialRepairKind; reason: string;
  receiptEvidenceKey?: string;
};

/** Reads before the caller's writes so a receipt and its recovery task can commit together. */
export async function prepareCommercialRepair(input: RepairInput, tx: Transaction, db: Firestore = adminDb) {
  const ref = commercialRepairRef(input, db);
  const current = await tx.get(ref);
  const previous = current.data();
  if (previous && (previous.tenantId !== input.tenantId || previous.caseId !== input.caseId ||
      previous.actionId !== input.actionId || previous.kind !== input.kind)) throw new Error("repair_scope_conflict");
  const evidenceKey = input.receiptEvidenceKey ? id(input.receiptEvidenceKey, "receipt_evidence_key") : null;
  const newEvidence = evidenceKey !== null && evidenceKey !== previous?.receiptEvidenceKey;
  if (previous && !newEvidence && (previous.status === "pending" || previous.status === "needs_attention" ||
      input.kind === "whatsapp_receipt" && previous.status === "resolved")) return;
  const now = FieldValue.serverTimestamp();
  return () => tx.set(ref, { tenantId: input.tenantId, caseId: input.caseId, actionId: input.actionId, kind: input.kind,
    status: "pending", reason: id(input.reason, "repair_reason"),
    createdAt: previous?.createdAt || now, updatedAt: now, pendingSince: now,
    ...(evidenceKey ? { receiptEvidenceKey: evidenceKey } : {}),
    attempts: 0, lastErrorCode: FieldValue.delete(), resolvedAt: FieldValue.delete() }, { merge: true });
}

/** Durable, tenant-scoped reminder; it never authorizes a second provider attempt. */
export async function enqueueCommercialRepair(input: RepairInput) {
  await adminDb.runTransaction(async (tx) => { (await prepareCommercialRepair(input, tx))?.(); });
}

export async function resolveCommercialRepair(input: {
  tenantId: string; caseId: string; actionId: string; kind: CommercialRepairKind;
  receiptEvidenceKey?: string;
}) {
  const ref = commercialRepairRef(input);
  await adminDb.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (!current.exists) return;
    if (current.data()?.tenantId !== input.tenantId || current.data()?.caseId !== input.caseId ||
        current.data()?.actionId !== input.actionId || current.data()?.kind !== input.kind) throw new Error("repair_scope_conflict");
    if (current.get("status") === "resolved" || input.receiptEvidenceKey && current.get("receiptEvidenceKey") &&
        current.get("receiptEvidenceKey") !== input.receiptEvidenceKey) return;
    tx.update(ref, { status: "resolved", updatedAt: FieldValue.serverTimestamp(), resolvedAt: FieldValue.serverTimestamp(),
      lastErrorCode: FieldValue.delete(), leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete() });
  });
}
