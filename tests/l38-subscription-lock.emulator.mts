import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.CRON_SECRET = "fictitious-l38";
process.env.ASAAS_API_KEY = "fictitious-l38";
process.env.ASAAS_API_URL = "http://127.0.0.1:48233/v3";
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { GET, maxDuration } = await import("../app/api/internal/jobs/finance/subscriptions/route");
const lock = adminDb.collection("internal_job_locks").doc("subscription_reconciliation");
const request = (token = "fictitious-l38") => GET(new Request("http://127.0.0.1/api/internal/jobs/finance/subscriptions", {
  headers: token ? { authorization: "Bearer " + token } : {},
}));

function heldRequest() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  return { enter, entered, hold, release };
}

test("Unauthorized subscription requests cannot acquire the lease", async () => {
  assert.equal((await request("")).status, 401);
  assert.equal((await request("wrong")).status, 401);
  assert.equal((await lock.get()).exists, false);
});

test("An expired predecessor cannot release a successor lease or admit a third worker", async () => {
  const tenantId = "l38_" + randomUUID(), subscriptionId = "fixture_" + randomUUID();
  await adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingProvider: "asaas",
    billingStatus: "active", asaasSubscriptionId: subscriptionId });
  const guards = [heldRequest(), heldRequest()];
  let reads = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== "http://127.0.0.1:48233") return originalFetch(input, init);
    assert.equal(init?.method || "GET", "GET");
    if (url.pathname === `/v3/subscriptions/${subscriptionId}/payments`) return Response.json({ data: [] });
    assert.equal(url.pathname, `/v3/subscriptions/${subscriptionId}`);
    const barrier = guards[reads++];
    assert(barrier, "unexpected third provider request");
    barrier.enter();
    await barrier.hold;
    return Response.json({ status: "ACTIVE" });
  };
  const inFlight: Array<Promise<Response>> = [];
  const waitFor = async (barrier: ReturnType<typeof heldRequest>, work: Promise<Response>) => {
    const timer = AbortSignal.timeout(25_000);
    await Promise.race([barrier.entered, work.then(() => { throw new Error("handler ended before test barrier"); }),
      new Promise((_, reject) => timer.addEventListener("abort", () => reject(new Error("test barrier timed out")), { once: true }))]);
  };
  try {
    const first = request();
    inFlight.push(first);
    await waitFor(guards[0], first);
    const initial = (await lock.get()).data()!;
    assert.equal(typeof initial.runId, "string");
    assert(initial.until > Date.now() + maxDuration * 1000);
    assert.equal((await (await request()).json()).skipped, true);
    await lock.update({ until: Date.now() - 1 });
    const second = request();
    inFlight.push(second);
    await waitFor(guards[1], second);
    const successor = (await lock.get()).data()!;
    assert.notEqual(successor.runId, initial.runId);
    guards[0].release();
    assert.equal((await first).status, 200);
    assert.deepEqual((await lock.get()).data(), successor);
    assert.equal((await (await request()).json()).skipped, true);
    assert.equal(reads, 2);
    guards[1].release();
    assert.equal((await second).status, 200);
    assert.equal((await lock.get()).get("until"), 0);
    assert.equal((await lock.get()).get("runId"), undefined);
  } finally {
    for (const barrier of guards) barrier.release();
    await Promise.allSettled(inFlight);
    globalThis.fetch = originalFetch;
  }
});

after(async () => { await adminDb.terminate(); });
