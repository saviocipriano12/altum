import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, mock, type TestContext } from "node:test";

assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { deliverSubscriptionReceipts } = await import("../lib/server/subscription-notifications.ts");
const { GET } = await import("../app/api/internal/jobs/finance/receipts/route.ts");

const realFetch = globalThis.fetch;
const rows: FirebaseFirestore.DocumentReference[] = [];
const email = "subscription-fixture@qa.invalid";
const from = "Cyprian <billing@qa.invalid>";
const token = "qa-receipts-cron";
const request = (credential?: string) => GET(new Request("http://127.0.0.1/api/internal/jobs/finance/receipts", {
  headers: credential ? { authorization: "Bearer " + credential } : {},
}));

async function record(input: FirebaseFirestore.DocumentData = {}, tenantId = "qa-receipt-" + randomUUID(), id = randomUUID()) {
  const ref = adminDb.collection("billing_operations").doc(id);
  rows.push(ref);
  await ref.create({ tenantId, actorId: "qa-cancel-operator", status: "completed", emailStatus: "pending",
    result: { ok: true, action: "cancelled", protocol: "QA-123" }, ...input });
  return { ref, tenantId };
}

type Send = (payload: Record<string, string>, key: string) => Promise<Response> | Response;

function setup(t: TestContext, send: Send, getEmail = () => email) {
  const previous = { RESEND_API_KEY: process.env.RESEND_API_KEY, AUTH_EMAIL_FROM: process.env.AUTH_EMAIL_FROM, CRON_SECRET: process.env.CRON_SECRET };
  Object.assign(process.env, { RESEND_API_KEY: "qa-resend-only", AUTH_EMAIL_FROM: from, CRON_SECRET: token });
  const account = mock.method(adminAuth, "getUser", async (uid: string) => ({ uid, email: getEmail() }));
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input, init);
    assert.equal(url.href, "https://api.resend.com/emails");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer qa-resend-only");
    return send(JSON.parse(String(init?.body)), new Headers(init?.headers).get("idempotency-key") || "");
  };
  t.after(async () => {
    account.mock.restore();
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.all(rows.splice(0).map(row => row.delete()));
  });
}

test("a receipt remains queued when the application has no configured sender", async t => {
  setup(t, () => assert.fail("No sender allows no provider request"));
  delete process.env.AUTH_EMAIL_FROM;
  const { ref, tenantId } = await record();
  assert.deepEqual(await deliverSubscriptionReceipts(tenantId), { sent: 0, configured: false });
  assert.equal((await ref.get()).get("emailStatus"), "pending");
  assert.equal((await ref.get()).get("emailAttemptedAt"), undefined);
});

test("the confirmed cancellation is sent once when the tenant callback and the schedule overlap", async t => {
  let calls = 0;
  let enter!: () => void;
  let release!: () => void;
  const providerCalled = new Promise<void>(resolve => { enter = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  setup(t, async (payload, key) => {
    calls++;
    assert.equal(payload.to, email);
    assert.equal(payload.from, from);
    assert.match(payload.text, /QA-123/);
    assert.match(key, /^altum-billing-/);
    enter();
    await finish;
    return Response.json({ id: "receipt-synthetic-1" });
  });
  const tenantId = "qa-receipt-overlap-" + randomUUID();
  // The old tenant-only query exhausted its limit on previously sent receipts.
  await Promise.all(Array.from({ length: 30 }, (_, i) => record({ emailStatus: "sent" }, tenantId, "a_" + tenantId + "_" + i)));
  const { ref } = await record({}, tenantId, "z_" + tenantId);
  assert.equal((await request()).status, 401);
  const inFlight = deliverSubscriptionReceipts(tenantId);
  try {
    await Promise.race([providerCalled, inFlight.then(() => assert.fail("The new receipt was omitted"))]);
    const scheduled = await request(token);
    assert.equal(scheduled.status, 200);
    assert.deepEqual(await scheduled.json(), { sent: 0, configured: true });
    assert.equal(calls, 1);
  } finally {
    release();
    await inFlight;
  }
  assert.equal((await ref.get()).get("emailStatus"), "sent");
  assert.equal((await ref.get()).get("emailNextAttemptAt"), undefined);
  assert.equal((await ref.get()).get("emailProviderId"), "receipt-synthetic-1");
});

test("a lost provider response is retried with the same key and payload, without delaying a new receipt", async t => {
  const attempts: { payload: Record<string, string>; key: string }[] = [];
  setup(t, (payload, key) => {
    attempts.push({ payload, key });
    if (attempts.length === 1) throw new Error("simulated interrupted response");
    return Response.json({ id: "receipt-synthetic-" + attempts.length });
  });
  const first = await record();
  assert.equal((await deliverSubscriptionReceipts(first.tenantId)).sent, 0);
  const interrupted = await first.ref.get();
  assert.equal(interrupted.get("emailStatus"), "retrying");
  assert.ok(interrupted.get("emailNextAttemptAt") > Date.now());
  const second = await record();
  assert.equal((await (await request(token)).json()).sent, 1);
  assert.equal((await second.ref.get()).get("emailStatus"), "sent");
  await first.ref.update({ emailNextAttemptAt: Date.now() - 1 });
  assert.equal((await (await request(token)).json()).sent, 1);
  assert.deepEqual(attempts[2], attempts[0]);
  assert.equal((await first.ref.get()).get("emailAttemptedAt"), interrupted.get("emailAttemptedAt"));
  assert.equal((await first.ref.get()).get("emailStatus"), "sent");
});

test("an expired attempt and a changed destination are marked for review without resending", async t => {
  let destination = email;
  let attempts = 0;
  setup(t, () => {
    attempts++;
    // A response without a valid receipt ID is not proof of an accepted send.
    return Response.json({ unexpected: true });
  }, () => destination);
  const expired = await record({ emailAttemptedAt: Date.now() - 24 * 60 * 60_000 });
  await deliverSubscriptionReceipts(expired.tenantId);
  assert.equal((await expired.ref.get()).get("emailStatus"), "needs_review");
  assert.equal(attempts, 0);
  const changed = await record();
  await deliverSubscriptionReceipts(changed.tenantId);
  assert.equal((await changed.ref.get()).get("emailStatus"), "retrying");
  destination = "new-fixture@qa.invalid";
  await changed.ref.update({ emailNextAttemptAt: Date.now() - 1 });
  await request(token);
  assert.equal((await changed.ref.get()).get("emailStatus"), "needs_review");
  assert.equal(attempts, 1);
});

after(async () => {
  globalThis.fetch = realFetch;
  await adminDb.terminate();
});
