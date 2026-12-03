import assert from "node:assert/strict";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.ECOMMERCE_AGENT_JOBS_TOKEN = "fictitious-l39";
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { GET } = await import("../app/api/internal/jobs/commerce/actions/route");
const { allTenantModules } = await import("../lib/tenant-entitlements");
const state = adminDb.collection("operational_job_state").doc("ecommerce_agent_actions");
const settings = adminDb.collection("tenant_settings");
const tick = async (query = "tenantLimit=1&scanLimit=10", secret = "fictitious-l39") => {
  const response = await GET(new Request("http://127.0.0.1/api/internal/jobs/commerce/actions?" + query, {
    headers: secret ? { authorization: "Bearer " + secret } : {},
  }));
  return { status: response.status, body: await response.json() };
};

async function tenant(id: string, mode: "off" | "shadow", commerce = true) {
  await Promise.all([
    settings.doc(id).set({ tenantId: id, ecommerceAutomation: { agent: { mode } } }),
    adminDb.collection("tenants").doc(id).set({ status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(id).set({ tenantId: id, mode: "custom", modules: allTenantModules(commerce), limits: {} }),
  ]);
}

test("Cursor advances only through consumed prefix, visits all eligible tenants, and wraps", async () => {
  const ids = ["l39_a_off", "l39_b_first", "l39_c_unlicensed", "l39_d_second", "l39_e_third", "l39_f_fourth"];
  await Promise.all(ids.map((id, index) => tenant(id, index === 0 ? "off" : "shadow", index !== 2)));
  await state.set({ cursor: "l39_a" });
  for (const expected of ids.slice(1)) {
    const run = await tick();
    assert.equal(run.status, 200);
    assert.equal(run.body.tenants, 1);
    assert.equal(run.body.results[0].tenantId, expected);
    assert.equal(run.body.nextCursor, expected);
    if (expected === ids[2]) {
      assert.equal(run.body.results[0].skipped, "module_not_contracted");
      assert.equal((await settings.doc(expected).get()).get("lastEcommerceAgentRunId"), undefined);
    } else {
      assert.equal((await settings.doc(expected).get()).get("lastEcommerceAgentRunId"), run.body.results[0].runId);
    }
  }
  assert.equal((await tick()).body.results[0].tenantId, ids[1]);
  assert.equal((await settings.doc(ids[0]).get()).get("lastEcommerceAgentRunId"), undefined);
});

test("Invalid authentication and a live scheduler lease leave cursor and tenant untouched", async () => {
  await state.set({ cursor: "l39_a", runId: "fictitious-active-owner", leaseUntil: Date.now() + 60_000 });
  const before = (await state.get()).data();
  assert.equal((await tick("", "incorrect")).status, 401);
  assert.equal((await tick()).body.skipped, "already_running");
  assert.deepEqual((await state.get()).data(), before);
  await state.update({ leaseUntil: Date.now() - 1 });
  const reclaimed = await tick();
  assert.equal(reclaimed.body.results[0].tenantId, "l39_b_first");
  assert.equal((await state.get()).get("runId"), undefined);
});

test("Concurrent ticks cannot consume the same prefix twice", async () => {
  await state.set({ cursor: "l39_c_unlicensed" });
  const runs = await Promise.all([tick(), tick()]);
  assert(runs.every(run => run.status === 200));
  const processed = runs.flatMap(run => run.body.results.map((result: { tenantId: string }) => result.tenantId));
  assert(processed.includes("l39_d_second"));
  assert.equal(new Set(processed).size, processed.length);
  assert(processed.length >= 1 && processed.length <= 2);
  if (processed.length === 2) assert(processed.includes("l39_e_third"));
});

test("Default and maximum limits remain bounded when the catalog is inactive", async () => {
  const batch = adminDb.batch();
  for (let index = 0; index < 255; index++) {
    batch.set(settings.doc("l39_z_inactive_" + String(index).padStart(3, "0")), { ecommerceAutomation: { agent: { mode: "off" } } });
  }
  await batch.commit();
  await state.set({ cursor: "l39_z" });
  const normal = await tick("");
  assert.equal(normal.body.scannedTenants, 80);
  assert.equal(normal.body.tenants, 0);
  await state.set({ cursor: "l39_z" });
  const maximum = await tick("tenantLimit=999&scanLimit=999");
  assert.equal(maximum.body.scannedTenants, 250);
  assert.equal(maximum.body.tenants, 0);
});

after(async () => { await adminDb.terminate(); });
