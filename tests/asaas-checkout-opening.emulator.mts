import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { buildAsaasRecurringCheckoutPayload } from "../lib/asaas-checkout.ts";
import { BILLING_TERMS_VERSION } from "../lib/subscription-lifecycle.ts";
import { DEFAULT_PLATFORM_PLANS } from "../lib/platform-plans.ts";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8181");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const apiUrl = "https://api-sandbox.asaas.com/v3";
const providerKey = "fictitious-checkout-test-key";
const webhookToken = "fictitious-asaas-webhook-token-for-emulator";
process.env.ASAAS_API_URL = apiUrl;
process.env.ASAAS_API_KEY = providerKey;
process.env.ASAAS_WEBHOOK_TOKEN = webhookToken;
process.env.NEXT_PUBLIC_SITE_URL = "https://checkout-test.cyprian.invalid";

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST: startCheckout } = await import("../app/api/billing/asaas/checkout/route.ts");
const { GET: getSubscription } = await import("../app/api/billing/asaas/subscription/route.ts");
const { POST: webhook } = await import("../app/api/webhooks/asaas/route.ts");

type Payload = ReturnType<typeof buildAsaasRecurringCheckoutPayload>;

async function fixture(t: TestContext) {
  const key = randomUUID();
  const tenantId = `checkout_${key}`;
  const uid = `owner_${key}`;
  const email = `${uid}@checkout-test.invalid`;
  const password = "Local-Checkout-Test-2026!";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const contract = adminDb.collection("client_contracts").doc(tenantId);
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const attempts = adminDb.collection("asaas_checkout_attempts");
  const checkouts = adminDb.collection("asaas_checkouts");
  const eventRefs = new Set<string>();
  const checkoutRefs = new Set<string>();
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    const savedAttempts = await attempts.where("tenantId", "==", tenantId).get();
    await Promise.all([
      user.delete(), membership.delete(), adminDb.recursiveDelete(tenant), contract.delete(), entitlements.delete(),
      adminAuth.deleteUser(uid).catch(() => undefined),
      ...savedAttempts.docs.map(row => row.ref.delete()),
      ...[...eventRefs].map(id => adminDb.collection("asaas_webhook_events_internal").doc(id).delete()),
      ...[...checkoutRefs].map(id => checkouts.doc(id).delete()),
    ]);
  });

  await Promise.all([
    adminAuth.createUser({ uid, email, password, emailVerified: true }),
    tenant.set({ name: "Empresa de teste", status: "active", billingStatus: "trial",
      trialEndsAt: new Date(Date.now() + 86_400_000) }),
    user.set({ tenantId, email, role: "client_owner", status: "active" }),
    membership.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
  ]);
  const login = await realFetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const headers = { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };

  return {
    tenant, contract, entitlements, attempts, checkouts,
    mockProvider(handler: (payload: Payload) => Promise<Response> | Response) {
      const calls: Payload[] = [];
      globalThis.fetch = async (input, init) => {
        assert.equal(String(input), apiUrl + "/checkouts", "test must never contact a real provider");
        assert.equal(init?.method, "POST");
        assert.equal(new Headers(init?.headers).get("access_token"), providerKey);
        const payload = JSON.parse(String(init?.body)) as Payload;
        calls.push(payload);
        return handler(payload);
      };
      return calls;
    },
    start: (planId = "essencial") => startCheckout(new Request("http://test.invalid/api/billing/asaas/checkout", {
      method: "POST", headers, body: JSON.stringify({ tenantId, planId, termsVersion: BILLING_TERMS_VERSION }),
    })),
    async billing() {
      const response = await getSubscription(new Request(`http://test.invalid/api/billing/asaas/subscription?tenantId=${tenantId}`, { headers }));
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.billing;
    },
    async deliver(event: string, id: string, checkout: Record<string, unknown>, token = webhookToken) {
      assert.equal(typeof checkout.id, "string");
      checkoutRefs.add(String(checkout.id));
      eventRefs.add(createHash("sha256").update(id).digest("hex"));
      return webhook(new Request("http://test.invalid/api/webhooks/asaas", {
        method: "POST", headers: { "Content-Type": "application/json", "asaas-access-token": token },
        body: JSON.stringify({ id, event, checkout }),
      }));
    },
  };
}

function notification(payload: Payload, id: string, status = "ACTIVE") {
  return { id, status, callback: payload.callback, chargeTypes: payload.chargeTypes, items: payload.items };
}

test("one checkout is opened across two tabs, even when the webhook arrives before the provider response", { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const id = `checkout_${randomUUID()}`;
  const entered = Promise.withResolvers<Payload>();
  const response = Promise.withResolvers<Response>();
  const calls = f.mockProvider(payload => {
    entered.resolve(payload);
    return response.promise;
  });
  const starting = f.start();
  const payload = await entered.promise;
  try {
    const second = await f.start();
    assert.equal(second.status, 409);
    assert.equal((await second.json()).code, "checkout_opening");
    const other = await f.start("operacao");
    assert.equal(other.status, 409);
    assert.equal((await other.json()).code, "checkout_opening");
    assert.equal(calls.length, 1);
    assert.equal((await f.billing()).checkoutOpening, true);
    assert.equal((await f.billing()).checkoutUrl, null);
    await f.tenant.update({ name: "Empresa renomeada durante o checkout" });
    const created = await f.deliver("CHECKOUT_CREATED", `created_${id}`, notification(payload, id));
    assert.equal(created.status, 200);
    assert.equal((await created.json()).checkoutUpdated, true);
    assert.equal((await f.tenant.get()).data()?.billingStatus, "pending");
    assert.equal((await f.contract.get()).exists, false);
  } finally {
    response.resolve(Response.json({ id }));
  }
  const first = await starting;
  const result = await first.json();
  assert.equal(first.status, 200, JSON.stringify(result));
  const reused = await f.start();
  assert.equal((await reused.json()).checkoutUrl, result.checkoutUrl);
  assert.equal((await f.billing()).checkoutUrl, result.checkoutUrl);
  assert.equal((await f.billing()).checkoutOpening, false);
  assert.equal(calls.length, 1);
});

test("a lost response can only be recovered by matching authenticated proof and payment is applied once", { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const calls = f.mockProvider(() => { throw new TypeError("Synthetic connection failure after accepted request"); });
  const failed = await f.start();
  assert.equal(failed.status, 409);
  assert.equal((await failed.json()).code, "checkout_opening");
  const attemptId = (await f.tenant.get()).data()?.asaasCheckoutAttemptId;
  assert.equal((await f.attempts.doc(attemptId).get()).data()?.status, "review");
  assert.equal((await f.start()).status, 409);
  assert.equal(calls.length, 1);

  const id = `recovered_${randomUUID()}`;
  const checkout = notification(calls[0], id);
  const noAuth = await f.deliver("CHECKOUT_CREATED", `not_authorized_${id}`, checkout, "incorrect-token");
  assert.equal(noAuth.status, 401);
  const wrong = { ...checkout, callback: { ...checkout.callback, expiredUrl: "https://wrong.invalid" } };
  const wrongLink = await f.deliver("CHECKOUT_CREATED", `mismatched_url_${id}`, wrong);
  assert.equal((await wrongLink.json()).ignored, true);
  const wrongPrice = { ...checkout, items: [{ ...checkout.items[0], value: 0.01 }] };
  const ignored = await f.deliver("CHECKOUT_CREATED", `mismatched_price_${id}`, wrongPrice);
  assert.equal((await ignored.json()).ignored, true);
  assert.equal((await f.checkouts.doc(id).get()).exists, false);
  assert.equal((await f.billing()).checkoutOpening, true);

  const created = await f.deliver("CHECKOUT_CREATED", `bound_${id}`, checkout);
  assert.equal((await created.json()).checkoutUpdated, true);
  assert.equal((await f.billing()).checkoutUrl, `https://sandbox.asaas.com/checkoutSession/show?id=${id}`);
  assert.equal((await f.tenant.get()).data()?.billingStatus, "pending");
  assert.equal((await f.contract.get()).exists, false);
  assert.equal((await f.entitlements.get()).exists, false);

  const paid = { id, status: "PAID", customer: `cus_${id}`, subscriptionId: `sub_${id}` };
  const confirmed = await f.deliver("CHECKOUT_PAID", `paid_${id}`, paid);
  const confirmedBody = await confirmed.json();
  assert.equal(confirmed.status, 200, JSON.stringify(confirmedBody));
  assert.equal(confirmedBody.checkoutUpdated, true);
  assert.equal((await f.tenant.get()).data()?.billingStatus, "active");
  assert.equal((await f.tenant.get()).data()?.platformPlan, "essencial");
  assert.equal((await f.contract.get()).data()?.monthlyValue, DEFAULT_PLATFORM_PLANS.find(plan => plan.id === "essencial")?.monthlyPrice);
  assert.equal((await f.entitlements.get()).data()?.platformPlan, "essencial");
  const beforeReplay = (await f.contract.get()).updateTime;
  const replayed = await f.deliver("CHECKOUT_PAID", `paid_${id}`, paid);
  assert.equal((await replayed.json()).duplicate, true);
  assert.ok((await f.contract.get()).updateTime?.isEqual(beforeReplay!));
  assert.equal(calls.length, 1);
});

test("a definite refusal or confirmed expiration permits a new checkout, while a paused account cannot open one", { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const id = `new_${randomUUID()}`;
  const calls = f.mockProvider(() => {
    if (calls.length === 1) return Response.json({}, { status: 400 });
    if (calls.length === 2) throw new TypeError("Synthetic lost checkout response");
    return Response.json({ id });
  });
  await f.tenant.update({ status: "blocked" });
  const paused = await f.start();
  assert.equal(paused.status, 403);
  assert.equal(calls.length, 0);
  await f.tenant.update({ status: "active" });
  const rejected = await f.start();
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).code, "asaas_checkout_rejected");
  assert.equal((await f.tenant.get()).data()?.asaasCheckoutAttemptId, undefined);
  assert.equal((await f.billing()).checkoutOpening, false);
  const failed = await f.start();
  assert.equal(failed.status, 409);
  assert.notEqual(calls[0].callback.successUrl, calls[1].callback.successUrl);

  const expiredId = `expired_${randomUUID()}`;
  const expired = await f.deliver("CHECKOUT_EXPIRED", `expired_event_${expiredId}`, notification(calls[1], expiredId, "EXPIRED"));
  assert.equal((await expired.json()).checkoutUpdated, true);
  assert.equal((await f.billing()).checkoutStatus, "closed");
  assert.equal((await f.billing()).checkoutUrl, null);
  t.after(() => f.checkouts.doc(id).delete());
  assert.equal((await f.start()).status, 200);
  assert.equal(calls.length, 3);
});
