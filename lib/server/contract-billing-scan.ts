import "server-only";
import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";

const cursorRef = adminDb.collection("internal_job_locks").doc("contract_billing_scan_cursor");
const LEASE_MS = 6 * 60_000;
const PASS_MS = 4 * 60_000;

export type ContractBillingScan = {
  afterId: string;
  canContinue: () => Promise<boolean>;
  complete: (lastId: string | null) => Promise<void>;
};

function afterId(value: unknown) {
  return typeof value === "string" && value.length <= 1_500 && !value.includes("/") ? value : "";
}

/** Serializes global cursor ownership even for forced/manual job invocations.
 * Preview reads never acquire a lease or consume the production scan position.
 * Advancing only after the pass returns keeps interrupted batches retryable. */
export async function withContractBillingScan<T>(
  dryRun: boolean,
  run: (scan: ContractBillingScan) => Promise<T>,
): Promise<T | null> {
  const runId = randomUUID(), started = Date.now();
  let selectedAfterId = "";
  if (dryRun) selectedAfterId = afterId((await cursorRef.get()).get("lastContractId"));
  else {
    const acquired = await adminDb.runTransaction(async tx => {
      const snapshot = await tx.get(cursorRef);
      if (snapshot.get("runId") && Number(snapshot.get("expiresAtMs")) > Date.now()) return false;
      selectedAfterId = afterId(snapshot.get("lastContractId"));
      tx.set(cursorRef, { runId, expiresAtMs: Date.now() + LEASE_MS, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return true;
    });
    if (!acquired) return null;
  }
  const writeOwned = (patch: Record<string, unknown>) => adminDb.runTransaction(async tx => {
    const snapshot = await tx.get(cursorRef);
    if (snapshot.get("runId") !== runId || Number(snapshot.get("expiresAtMs")) <= Date.now()) {
      throw new Error("BILLING_SCAN_LEASE_LOST");
    }
    tx.update(cursorRef, { ...patch, updatedAt: FieldValue.serverTimestamp() });
  });
  try {
    return await run({
      afterId: selectedAfterId,
      canContinue: async () => {
        if (Date.now() - started >= PASS_MS) return false;
        if (!dryRun) await writeOwned({ expiresAtMs: Date.now() + LEASE_MS });
        return true;
      },
      complete: async lastId => {
        if (!dryRun) await writeOwned({ lastContractId: lastId, lastCompletedAt: FieldValue.serverTimestamp() });
      },
    });
  } finally {
    if (!dryRun) await adminDb.runTransaction(async tx => {
      const snapshot = await tx.get(cursorRef);
      // A slow former owner cannot release a replacement worker's lease.
      if (snapshot.get("runId") === runId) tx.update(cursorRef, { runId: FieldValue.delete(), expiresAtMs: 0 });
    });
  }
}
