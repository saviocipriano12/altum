import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach } from "node:test";
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { runContractBillingCycle } = await import("../lib/server/contract-billing.ts");
const { withContractBillingScan } = await import("../lib/server/contract-billing-scan.ts");
const originalFetch = globalThis.fetch, paths = new Set<string>();
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.hostname, "127.0.0.1", "Selection QA must never contact a provider or send reminders");
  return originalFetch(input, init);
};
async function set(collection: string, id: string, data: FirebaseFirestore.DocumentData) {
  const ref = adminDb.collection(collection).doc(id); paths.add(ref.path); await ref.set(data); return ref;
}
async function fixture(style: "canonical" | "missingClientId" | "customId" = "canonical") {
  const suffix = randomUUID(), tenantId = "zz_qa_billing_selection_" + suffix, clientId = "zz_qa_billing_client_" + suffix;
  await set("tenants", tenantId, { legacyClientId: clientId, status: "active", billingStatus: "active" });
  for (let i = 0; i < 3; i++) await set("client_contracts", "aa_qa_unrelated_" + suffix + i, { status: "ativo", clientId: "unrelated_" + suffix + i, autoBillingEnabled: false });
  const contractId = style === "customId" ? "zz_qa_custom_contract_" + suffix : clientId;
  await set("client_contracts", contractId, { tenantId, status: "ativo", ...(style === "missingClientId" ? {} : { clientId }), autoBillingEnabled: false });
  return { tenantId, clientId, contractId };
}
afterEach(async () => {
  const selected = [...paths];
  for (let i = 0; i < selected.length; i += 400) {
    const batch = adminDb.batch();
    selected.slice(i, i + 400).forEach(path => batch.delete(adminDb.doc(path)));
    await batch.commit();
  }
  paths.clear();
});
after(async () => { globalThis.fetch = originalFetch; await adminDb.terminate(); });

for (const style of ["canonical", "missingClientId", "customId"] as const) test(`a tenant-filtered billing pass selects its ${style} contract before applying the batch limit`, async () => {
  const f = await fixture(style), result = await runContractBillingCycle({ tenantId: f.tenantId, maxContracts: 1, dryRun: true });
  assert.equal(result.processed, 1); assert.equal(result.results.length, 1);
  assert.equal(result.results[0].contractId, f.contractId);
  assert.equal(result.results[0].tenantId, f.tenantId); assert.equal(result.results[0].reason, "auto_billing_disabled");
});
test("a missing tenant never spends its batch scanning unrelated contracts", async () => {
  const f = await fixture(), result = await runContractBillingCycle({ tenantId: f.tenantId + "_missing", maxContracts: 1, dryRun: true });
  assert.equal(result.processed, 0); assert.deepEqual(result.results, []);
});
test("a legacy client alias owned by another tenant cannot authorize billing", async () => {
  const f = await fixture(); await set("tenants", f.clientId, { status: "active", billingStatus: "active" });
  await assert.rejects(() => runContractBillingCycle({ tenantId: f.tenantId, maxContracts: 1, dryRun: true }), /BILLING_TENANT_CLIENT_BINDING_AMBIGUOUS/);
});
test("two tenants sharing a legacy client alias require review before billing", async () => {
  const f = await fixture(); await set("tenants", f.tenantId + "_other", { legacyClientId: f.clientId, status: "active", billingStatus: "active" });
  await assert.rejects(() => runContractBillingCycle({ tenantId: f.tenantId, maxContracts: 1, dryRun: true }), /BILLING_TENANT_CLIENT_BINDING_AMBIGUOUS/);
});
test("an explicit foreign tenant on a contract cannot be overridden by its client alias", async () => {
  const f = await fixture(); await set("client_contracts", f.contractId, { tenantId: f.tenantId + "_foreign", clientId: f.clientId, status: "ativo", autoBillingEnabled: false });
  await assert.rejects(() => runContractBillingCycle({ tenantId: f.tenantId, maxContracts: 1, dryRun: true }), /BILLING_TENANT_CLIENT_BINDING_AMBIGUOUS/);
});

test("successive global billing passes reach the next contract instead of repeating the first batch", async () => {
  const prefix = "!qa_billing_rotation_" + randomUUID();
  const cursor = await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: prefix });
  const ids = [prefix + "_a", prefix + "_b", prefix + "_c"];
  for (const id of ids) {
    await set("tenants", id, { status: "active", billingStatus: "active" });
    await set("client_contracts", id, { status: "ativo", clientId: id, autoBillingEnabled: false });
  }
  for (const id of ids) {
    const result = await runContractBillingCycle({ maxContracts: 1 });
    assert.deepEqual(result.results.map(item => item.contractId), [id]);
    assert.equal(result.results[0].reason, "auto_billing_disabled");
    assert.equal((await cursor.get()).get("lastContractId"), id);
  }
});

test("global billing resolves a company after the old 3000-company boundary", async () => {
  const prefix = "!qa_billing_large_" + randomUUID(), tenantId = prefix + "_target";
  await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: prefix });
  for (let i = 0; i < 3_001; i += 400) {
    const batch = adminDb.batch();
    for (let n = i; n < Math.min(i + 400, 3_001); n++) {
      const ref = adminDb.collection("tenants").doc("!!qa_unrelated_" + prefix + n);
      paths.add(ref.path); batch.set(ref, { status: "active" });
    }
    await batch.commit();
  }
  await set("tenants", tenantId, { status: "active", billingStatus: "active" });
  await set("client_contracts", tenantId, { status: "ativo", clientId: tenantId, autoBillingEnabled: false });
  const result = await runContractBillingCycle({ maxContracts: 1 });
  assert.equal(result.results[0].tenantId, tenantId);
  assert.equal(result.results[0].reason, "auto_billing_disabled");
});

for (const conflict of ["duplicate_alias", "canonical_and_alias", "explicit_foreign_tenant"] as const) {
  test(`a global pass refuses ${conflict} and continues with the next contract`, async () => {
    const prefix = "!qa_global_binding_" + randomUUID(), clientId = prefix + "_client", first = prefix + "_a", second = prefix + "_b";
    await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: prefix });
    await set("tenants", clientId, { legacyClientId: clientId });
    if (conflict === "duplicate_alias") {
      await adminDb.collection("tenants").doc(clientId).delete();
      await set("tenants", clientId + "_one", { legacyClientId: clientId });
      await set("tenants", clientId + "_two", { legacyClientId: clientId });
    } else if (conflict === "canonical_and_alias") await set("tenants", clientId + "_alias", { legacyClientId: clientId });
    await set("client_contracts", first, { status: "ativo", clientId, autoBillingEnabled: false,
      ...(conflict === "explicit_foreign_tenant" ? { tenantId: clientId + "_foreign" } : {}) });
    await set("tenants", second, {});
    await set("client_contracts", second, { status: "ativo", clientId: second, autoBillingEnabled: false });
    const result = await runContractBillingCycle({ maxContracts: 2 });
    assert.deepEqual(result.results.map(item => [item.contractId, item.reason]), [
      [first, "BILLING_TENANT_CLIENT_BINDING_AMBIGUOUS"], [second, "auto_billing_disabled"],
    ]);
  });
}

test("an exhausted or deleted global cursor wraps and a preview does not consume it", async () => {
  const cursor = await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: "\uffffqa_deleted_tail" });
  const f = await fixture();
  const first = await adminDb.collection("client_contracts").where("status", "==", "ativo").orderBy("__name__").limit(1).get();
  const before = (await cursor.get()).data();
  const result = await runContractBillingCycle({ maxContracts: 1, dryRun: true });
  assert.equal(result.results[0].contractId, first.docs[0].id);
  assert.deepEqual((await cursor.get()).data(), before);
  // A tenant-scoped pass also leaves the global position alone.
  await runContractBillingCycle({ tenantId: f.tenantId, maxContracts: 1, dryRun: true });
  assert.deepEqual((await cursor.get()).data(), before);
});

test("overlapping global scans cannot consume the cursor twice", async () => {
  const cursor = await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: "qa_before" });
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const first = withContractBillingScan(false, async scan => {
    entered(); await held; assert.equal(await scan.canContinue(), true); await scan.complete("qa_after"); return "finished";
  });
  await started;
  try {
    assert.equal(await withContractBillingScan(false, async () => assert.fail("a second owner entered")), null);
    assert.equal((await runContractBillingCycle({ maxContracts: 1 })).skippedReason, "global_scan_already_running");
    const preview = await withContractBillingScan(true, async scan => { await scan.complete("not_saved"); return scan.afterId; });
    assert.equal(preview, "qa_before");
  } finally { release(); }
  assert.equal(await first, "finished");
  assert.equal((await cursor.get()).get("lastContractId"), "qa_after");
  assert.equal((await cursor.get()).get("runId"), undefined);
});

test("an interrupted global scan keeps its position and releases its lease", async () => {
  const cursor = await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: "qa_retry" });
  await assert.rejects(withContractBillingScan(false, async () => { throw new Error("QA_INTERRUPTED"); }), /QA_INTERRUPTED/);
  assert.equal((await cursor.get()).get("lastContractId"), "qa_retry");
  assert.equal((await cursor.get()).get("runId"), undefined);
});

test("a stale worker cannot advance or release a replacement worker's cursor", async () => {
  const cursor = await set("internal_job_locks", "contract_billing_scan_cursor", { lastContractId: "qa_before" });
  await assert.rejects(withContractBillingScan(false, async scan => {
    await cursor.update({ runId: "qa_replacement", expiresAtMs: Date.now() + 60_000 });
    await scan.complete("stale_write");
  }), /BILLING_SCAN_LEASE_LOST/);
  assert.equal((await cursor.get()).get("lastContractId"), "qa_before");
  assert.equal((await cursor.get()).get("runId"), "qa_replacement");
});
