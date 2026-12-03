import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.ASAAS_WEBHOOK_TOKEN = "FICTITIOUS_L28_ONLY";
process.env.ASAAS_API_KEY = "FICTITIOUS_L28_ONLY";
process.env.ASAAS_API_URL = "http://127.0.0.1:48233/v3";
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/webhooks/asaas/route");
const { cancelPlatformSubscription } = await import("../lib/server/subscription-cancellation");
const { reconcilePlatformSubscriptions } = await import("../lib/server/subscription-reconciliation");

async function fixture(billingStatus = "pending", status = "blocked") {
  const tenantId = "l28_" + randomUUID();
  const clientId = tenantId + "_legacy";
  const checkoutId = tenantId + "_checkout";
  const customer = tenantId + "_customer";
  const subscription = tenantId + "_subscription";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const contract = adminDb.collection("client_contracts").doc(clientId);
  const checkout = adminDb.collection("asaas_checkouts").doc(checkoutId);
  const entitlement = adminDb.collection("tenant_entitlements").doc(tenantId);
  await Promise.all([
    tenant.set({ legacyClientId: clientId, status, billingStatus, billingProvider: "asaas",
      asaasCustomerId: customer, asaasSubscriptionId: subscription, asaasCheckoutId: checkoutId,
      pendingPlan: "operacao", platformPlan: "operacao" }),
    contract.set({ tenantId, clientId, asaasCustomerId: customer, asaasSubscriptionId: subscription,
      accessStatus: "pending", platformAccessStatus: "pending" }),
    checkout.set({ checkoutId, tenantId, planId: "operacao", status: "pending", monthlyPrice: 100 }),
    entitlement.set({ tenantId, mode: "custom", entitlementSource: "admin_fixture", modules: { crm: true } }),
  ]);
  return { tenant, contract, checkout, entitlement, tenantId, checkoutId, customer, subscription };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function state(f: Fixture) {
  const [tenant, contract, checkout, entitlement, alternate] = await Promise.all([
    f.tenant.get(), f.contract.get(), f.checkout.get(), f.entitlement.get(),
    adminDb.collection("client_contracts").doc(f.tenantId).get(),
  ]);
  return {
    tenant: tenant.data(), contract: contract.data(), checkout: checkout.data(),
    entitlement: entitlement.data(), alternate: alternate.exists,
  };
}
async function send(event: string, fields: Record<string, unknown>) {
  const response = await POST(new Request("http://127.0.0.1/api/webhooks/asaas", {
    method: "POST", headers: { "content-type": "application/json", "asaas-access-token": "FICTITIOUS_L28_ONLY" },
    body: JSON.stringify({ id: randomUUID(), event, dateCreated: "2026-11-01T12:00:00Z", ...fields }),
  }));
  return { status: response.status, body: await response.json() };
}
function checkoutEvent(f: Fixture, subscription = f.subscription) {
  return { checkout: { id: f.checkoutId, customer: f.customer, subscription } };
}
async function evidence(name: string, fn: (detail: Record<string, unknown>) => Promise<void>) {
  const detail: Record<string, unknown> = {};
  let error: string | null = null;
  try { await fn(detail); }
  catch (failure) { error = String(failure); throw failure; }
  finally {
    await appendFile(process.env.L01_EVIDENCE + "/lab/l28-projection.jsonl",
      JSON.stringify({ name, detail, error, pass: !error }) + "\n");
  }
}

test("Checkout activates the canonical legacy contract and preserves administrative entitlements", () => evidence("checkout-canonical", async d => {
  const f = await fixture(), before = await state(f);
  const response = await send("CHECKOUT_PAID", checkoutEvent(f));
  const activated = await state(f);
  const replay = await send("CHECKOUT_PAID", checkoutEvent(f));
  const afterReplay = await state(f);
  Object.assign(d, { before, response, activated, replay, afterReplay });
  assert.equal(response.status, 200);
  assert.equal(activated.tenant?.billingStatus, "active");
  assert.equal(activated.contract?.accessStatus, "active");
  assert.equal(activated.contract?.platformAccessStatus, "active");
  assert.equal(activated.checkout?.status, "paid");
  assert.equal(activated.alternate, false);
  assert.deepEqual(activated.entitlement, before.entitlement);
  assert.equal(replay.body.ignored, true);
  assert.deepEqual(afterReplay, activated);
}));

test("Old paid checkout cannot reopen a cancelled tenant", () => evidence("checkout-terminal", async d => {
  const f = await fixture("cancelled"), before = await state(f);
  const response = await send("CHECKOUT_PAID", checkoutEvent(f)), after = await state(f);
  Object.assign(d, { before, response, after });
  assert.equal(response.status, 200);
  assert.equal(response.body.requiresReconciliation, true);
  assert.deepEqual(after, before);
}));

test("Checkout cannot claim a subscription already bound to a different tenant", () => evidence("checkout-cross-tenant", async d => {
  const f = await fixture(), foreign = await fixture();
  const before = await state(f), foreignBefore = await state(foreign);
  const response = await send("CHECKOUT_PAID", checkoutEvent(f, foreign.subscription));
  const after = await state(f), foreignAfter = await state(foreign);
  Object.assign(d, { before, foreignBefore, response, after, foreignAfter });
  assert(response.status >= 400);
  assert.deepEqual(after, before);
  assert.deepEqual(foreignAfter, foreignBefore);
}));

test("Subscription inactivation blocks both views of the existing contract", () => evidence("subscription-inactive", async d => {
  const f = await fixture("active", "active"), before = await state(f);
  const response = await send("SUBSCRIPTION_INACTIVATED", { subscription: {
    id: f.subscription, customer: f.customer, status: "INACTIVE", externalReference: "altum:" + f.tenantId + ":operacao",
  } });
  const after = await state(f);
  Object.assign(d, { before, response, after });
  assert.equal(response.status, 200);
  assert.equal(after.tenant?.status, "blocked");
  assert.equal(after.contract?.accessStatus, "blocked");
  assert.equal(after.contract?.platformAccessStatus, "blocked");
  assert.equal(after.contract?.billingStatus, "cancelled");
}));

test("Paid invoice on a cancelled generation preserves denied access and records payment", () => evidence("late-payment", async d => {
  const f = await fixture("cancelled"), before = await state(f);
  const charge = f.tenantId + "_invoice";
  const response = await send("PAYMENT_RECEIVED", { payment: {
    id: charge, customer: f.customer, subscription: f.subscription, status: "RECEIVED", value: 100,
    externalReference: "altum:" + f.tenantId + ":operacao", dueDate: "2026-11-01", billingType: "PIX",
  } });
  const after = await state(f);
  const finance = (await adminDb.collection("financeiro").doc("asaas_subscription_" + charge).get()).data();
  Object.assign(d, { before, response, after, finance });
  assert.equal(response.status, 200);
  assert.equal(finance?.status, "pago");
  assert.equal(after.tenant?.billingStatus, "cancelled");
  assert.equal(after.tenant?.status, "blocked");
  assert.equal(after.contract?.billingStatus, "cancelled");
  assert.equal(after.contract?.accessStatus, "blocked");
  assert.equal(after.contract?.platformAccessStatus, "blocked");
  assert.deepEqual(after.entitlement, before.entitlement);
}));

test("Billing overview reports expired Asaas access even before reconciliation persists it", () => evidence("overview-access", async d => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const { GET } = await import("../app/api/admin/billing/overview/route");
  const f = await fixture("cancel_scheduled", "active");
  await f.tenant.update({ cancelAtPeriodEnd: true, accessEndsAt: new Date(Date.now() - 60_000) });
  await f.contract.update({ billingProvider: "asaas", platformAccessMode: "asaas_subscription", platformAccessStatus: "active", accessStatus: "active" });
  const uid = "l28-admin-" + randomUUID(), email = uid + "@qa.invalid", password = "FictitiousLocalOnly2026!";
  await adminAuth.createUser({ uid, email, password });
  await adminDb.collection("users").doc(uid).set({ uid, email, role: "agency_admin", status: "active" });
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  const { idToken } = await login.json();
  const before = await state(f);
  const response = await GET(new Request("http://127.0.0.1/api/admin/billing/overview", { headers: { authorization: "Bearer " + idToken } }));
  const body = await response.json();
  const customer = body.customers?.find((row: { tenantId: string }) => row.tenantId === f.tenantId);
  const after = await state(f);
  Object.assign(d, { before, http: response.status, customer, after });
  assert.equal(response.status, 200);
  assert.equal(customer?.billingStatus, "cancel_scheduled");
  assert.equal(customer?.accessStatus, "blocked");
  assert.deepEqual(after, before);
}));

test("Cancellation and refund reconciliation keep lifecycle separate from effective access", () => evidence("cancel-refund", async d => {
  const f = await fixture("active", "active");
  await f.tenant.update({ subscriptionStartedAt: new Date() });
  const paymentId = f.tenantId + "_payment";
  const calls: string[] = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "http://127.0.0.1:48233") return fetch(input, init);
    const key = (init?.method || "GET") + " " + url.pathname;
    calls.push(key);
    if (key === "GET /v3/subscriptions/" + f.subscription + "/payments") {
      return Response.json({ data: [{ id: paymentId, status: "RECEIVED", value: 100, dueDate: "2026-11-01" }] });
    }
    if (key === "DELETE /v3/subscriptions/" + f.subscription || key === "POST /v3/payments/" + paymentId + "/refund") return Response.json({});
    if (key === "GET /v3/payments/" + paymentId) return Response.json({ status: "REFUNDED" });
    return Response.json({}, { status: 404 });
  };
  try {
    const before = await state(f);
    const result = await cancelPlatformSubscription({ tenantId: f.tenantId, subscriptionId: f.subscription, actorId: "fictitious", reason: "fixture", contractId: f.contract.id });
    const cancelled = await state(f);
    const reconciliation = await reconcilePlatformSubscriptions();
    const after = await state(f);
    Object.assign(d, { before, result, cancelled, reconciliation, after, calls });
    assert.equal(result.action, "refund_pending");
    assert.equal(cancelled.contract?.billingStatus, "refund_pending");
    assert.equal(cancelled.contract?.platformAccessStatus, "active");
    assert.equal(after.tenant?.billingStatus, "cancelled");
    assert.equal(after.contract?.billingStatus, "cancelled");
    assert.equal(after.contract?.accessStatus, "blocked");
    assert.equal(after.contract?.platformAccessStatus, "blocked");
    assert.equal(calls.filter(call => call.endsWith("/refund")).length, 1);
  } finally { globalThis.fetch = fetch; }
}));

after(async () => { await adminDb.terminate(); });
