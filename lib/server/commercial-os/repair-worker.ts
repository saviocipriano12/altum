import { randomUUID } from "node:crypto";
import { FieldValue, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { repairCommercialTextProjection } from "./text-executor";
import { repairCommercialMediaProjection } from "./media-executor";
import { reconcileCommercialWhatsAppReceipt } from "./whatsapp-receipt-reconciliation";
import { repairCommercialDeferredHandoff } from "./action-store";

function tenantId(value: string): string {
  const clean = value.trim();
  if (!clean || clean.length > 240 || clean.includes("/")) throw new Error("invalid_tenant_id");
  return clean;
}

const repairKinds = ["text_projection", "media_projection", "whatsapp_receipt", "deferred_handoff"] as const;
const repairLeaseMs = 60_000;
const receiptWaitMs = 15 * 60_000;
const maxRepairFailures = 4;

async function claimRepair(row: QueryDocumentSnapshot) {
  return adminDb.runTransaction(async (tx) => {
    const nowMs = Date.now();
    const snapshot = await tx.get(row.ref), task = snapshot.data();
    if (task?.status !== "pending" || Number(task.leaseUntilMs) > nowMs) return null;
    const tenant = row.ref.parent.parent?.id;
    if (!tenant || task.tenantId !== tenant || typeof task.caseId !== "string" || !task.caseId ||
        typeof task.actionId !== "string" || !task.actionId || !repairKinds.includes(task.kind)) {
      tx.update(row.ref, { status: "needs_attention", lastErrorCode: "invalid_repair_task", updatedAt: FieldValue.serverTimestamp() });
      return "invalid" as const;
    }
    const token = randomUUID();
    tx.update(row.ref, { leaseToken: token, leaseUntilMs: nowMs + repairLeaseMs, updatedAt: FieldValue.serverTimestamp() });
    return { token, target: { tenantId: tenant, caseId: task.caseId, actionId: task.actionId },
      kind: task.kind as (typeof repairKinds)[number], evidenceKey: task.receiptEvidenceKey };
  });
}

async function finishRepair(row: QueryDocumentSnapshot, token: string, evidenceKey: unknown,
  result: "resolved" | "waiting" | "failed", nowMs: number, errorCode?: string) {
  await adminDb.runTransaction(async (tx) => {
    const task = (await tx.get(row.ref)).data();
    if (task?.status !== "pending" || task.leaseToken !== token) return;
    const release = { leaseToken: FieldValue.delete(), leaseUntilMs: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() };
    if (task.receiptEvidenceKey !== evidenceKey) {
      tx.update(row.ref, release);
      return;
    }
    const attempts = (Number.isSafeInteger(task.attempts) ? task.attempts : 0) + (result === "failed" ? 1 : 0);
    const since = task.pendingSince?.toMillis?.() ?? task.createdAt?.toMillis?.() ?? nowMs;
    const expired = task.kind === "whatsapp_receipt" && result === "waiting" && nowMs - since >= receiptWaitMs;
    const status = result === "resolved" ? "resolved" : expired || attempts >= maxRepairFailures ? "needs_attention" : "pending";
    tx.update(row.ref, { ...release, status, attempts,
      ...(status === "resolved" ? { resolvedAt: FieldValue.serverTimestamp() } : {}),
      lastErrorCode: expired ? "whatsapp_final_receipt_overdue" : errorCode || FieldValue.delete() });
  });
}

async function processRepairRows(rows: QueryDocumentSnapshot[], limit: number, nowMs: number) {
  let repaired = 0, waiting = 0, failed = 0;
  let processed = 0;
  for (const row of rows) {
    if (processed >= limit) break;
    const claim = await claimRepair(row);
    if (!claim) continue;
    processed++;
    if (claim === "invalid") { failed++; continue; }
    let result: "resolved" | "waiting" | "failed" = "resolved";
    let errorCode: string | undefined;
    try {
      if (claim.kind === "text_projection") {
        await repairCommercialTextProjection(claim.target);
      } else if (claim.kind === "media_projection") {
        await repairCommercialMediaProjection(claim.target);
      } else if (claim.kind === "deferred_handoff") {
        const handoff = await repairCommercialDeferredHandoff(claim.target);
        if (handoff === "pending") result = "waiting";
      } else {
        const receipt = await reconcileCommercialWhatsAppReceipt(claim.target, { checkEvolution: true });
        if (receipt === "pending") result = "waiting";
      }
    } catch (error) {
      result = "failed";
      errorCode = String(error instanceof Error ? error.message : "unknown_repair_error").slice(0, 160);
    }
    await finishRepair(row, claim.token, claim.evidenceKey, result, nowMs, errorCode);
    if (result === "resolved") repaired++;
    else if (result === "waiting") waiting++;
    else failed++;
  }
  return { scanned: rows.length, repaired, waiting, failed };
}

/** Bounded, tenant-scoped recovery pass. Provider lookups are read-only. */
export async function runCommercialRepairPass(input: { tenantId: string; limit?: number; nowMs?: number }) {
  const tenant = tenantId(input.tenantId);
  const limit = input.limit ?? 20;
  const nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(nowMs)) throw new Error("invalid_repair_limit");
  const pending = await adminDb.collection("commercial_os_repairs_v1").doc(tenant).collection("items")
    .where("status", "==", "pending").orderBy("updatedAt").limit(limit * 2).get();
  return processRepairRows(pending.docs, limit, nowMs);
}

/** Global cron sweep; every row still carries and validates its tenant scope. */
export async function runGlobalCommercialRepairPass(input: { limit?: number } = {}) {
  const limit = input.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("invalid_repair_limit");
  const nowMs = Date.now();
  const pending = await adminDb.collectionGroup("items").where("status", "==", "pending")
    .orderBy("updatedAt").limit(limit * 2).get();
  const rows = pending.docs.filter((row) => row.ref.parent.parent?.parent.id === "commercial_os_repairs_v1");
  return processRepairRows(rows, limit, nowMs);
}
