import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { BILLING_TERMS_VERSION } from "../lib/subscription-lifecycle.ts";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET } = await import("../app/api/billing/asaas/subscription/route.ts");
const { POST } = await import("../app/api/billing/asaas/checkout/route.ts");

test("the billing view retains tenant scope, reconciles presentation and paginates without exposing card data", async () => {
  process.env.ASAAS_API_KEY = "fictitious-for-billing-view-only";
  process.env.ASAAS_API_URL = "https://asaas.billing-test.invalid/v3";
  const suffix = randomUUID();
  const tenantId = `billing_${suffix}`;
  const uid = `actor_${suffix}`;
  const email = `${uid}@qa.invalid`;
  const password = "Subscription-test-only-42!";
  const tenantRef = adminDb.collection("tenants").doc(tenantId);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const checkoutRef = adminDb.collection("asaas_checkouts").doc(`checkout_${suffix}`);
  const providerPaths: string[] = [];
  const realFetch = globalThis.fetch;
  let available = true;
  const pix = { id: "pay_open", status: "OVERDUE", value: 329, dueDate: "2026-12-03", billingType: "PIX",
    invoiceUrl: "https://www.asaas.com/i/open" };
  const paid = { id: "pay_paid", status: "RECEIVED", value: 329, dueDate: "2026-11-03", billingType: "CREDIT_CARD",
    transactionReceiptUrl: "https://www.asaas.com/comprovantes/receipt",
    creditCard: { creditCardNumber: "1234", creditCardToken: "test-secret-token" } };
  const older = { id: "pay_older", status: "REFUNDED", value: 200, billingType: "CREDIT_CARD" };

  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "asaas.billing-test.invalid") return realFetch(input, options);
    assert.equal(options?.method, "GET");
    providerPaths.push(url.pathname);
    if (!available) return Response.json({}, { status: 503 });
    if (url.pathname === "/v3/subscriptions/sub_fixture") return Response.json({
      billingType: "CREDIT_CARD", value: 329, nextDueDate: "2027-01-03",
      creditCard: { creditCardNumber: "9921", creditCardToken: "test-secret-token" },
    });
    if (url.pathname === "/v3/subscriptions/sub_fixture/payments") {
      return Response.json(url.searchParams.get("offset") ? { data: [older], hasMore: false } : { data: [pix, paid], hasMore: true });
    }
    if (url.pathname === "/v3/subscriptions/sub_fixture/invoices") return Response.json({ data: [] });
    if (url.pathname === "/v3/payments/pay_open/pixQrCode") return Response.json({ payload: "qa-pix-code" });
    assert.fail("unexpected provider call");
  };

  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    await Promise.all([
      tenantRef.set({ name: "Empresa da revisão", asaasSubscriptionId: "sub_fixture",
        billingStatus: "past_due", billingBlockAt: new Date(Date.now() - 86_400_000), billingPaymentsSnapshot: [pix], platformPlan: "essencial" }),
      membership.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
    ]);
    const authResponse = await realFetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(authResponse.status, 200);
    const credentials = await authResponse.json() as { idToken: string };
    const read = (query = "") => GET(new Request(`http://test.invalid/api/billing/asaas/subscription?tenantId=${tenantId}${query}`, {
      headers: { Authorization: `Bearer ${credentials.idToken}` },
    }));
    const response = await read();
    assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.billing.tenantName, "Empresa da revisão");
    assert.equal(view.billing.accessDenial.code, "billing_grace_expired");
    assert.equal(view.billing.cardLastFour, "9921");
    assert.equal(view.payments[0].pixPayload, "qa-pix-code");
    assert.equal(view.payments[1].receiptUrl, paid.transactionReceiptUrl);
    assert.doesNotMatch(JSON.stringify(view), /test-secret-token/);
    assert.equal(view.nextPaymentOffset, 2);
    const page = await (await read("&paymentOffset=2")).json();
    assert.deepEqual(page.payments.map((payment: { id: string }) => payment.id), ["pay_older"]);
    assert.equal(page.nextPaymentOffset, null);
    assert.equal((await read("&paymentOffset=-1")).status, 400);
    await membership.update({ role: "client_agent" });
    assert.equal((await read("&paymentOffset=2")).status, 403);
    await membership.update({ role: "client_owner" });
    const previousPixCalls = providerPaths.filter(path => path.endsWith("/pixQrCode")).length;
    available = false;
    const cached = await (await read()).json();
    assert.equal(cached.paymentsAvailable, false);
    assert.equal(cached.invoicesAvailable, false);
    assert.equal(cached.payments[0].pixPayload, null);
    assert.equal(providerPaths.filter(path => path.endsWith("/pixQrCode")).length, previousPixCalls);
    await checkoutRef.set({ tenantId, status: "closed", createdAt: new Date() });
    await tenantRef.update({ billingStatus: "pending", asaasCheckoutId: checkoutRef.id });
    const closed = await (await read()).json();
    assert.equal(closed.billing.checkoutStatus, "closed");
    assert.equal(closed.billing.checkoutUrl, null);
    await checkoutRef.update({ status: "pending" });
    const beforeCheckout = providerPaths.length;
    const repeated = await POST(new Request("http://test.invalid/api/billing/asaas/checkout", {
      method: "POST",
      headers: { Authorization: `Bearer ${credentials.idToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, planId: "essencial", termsVersion: BILLING_TERMS_VERSION }),
    }));
    assert.equal(repeated.status, 409);
    assert.equal((await repeated.json()).code, "checkout_pending");
    assert.equal(providerPaths.length, beforeCheckout);
  } finally {
    globalThis.fetch = realFetch;
    await Promise.allSettled([adminAuth.deleteUser(uid), tenantRef.delete(), membership.delete(), checkoutRef.delete()]);
    await adminDb.terminate();
  }
});
