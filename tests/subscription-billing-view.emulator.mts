import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { BILLING_TERMS_VERSION } from "../lib/subscription-lifecycle.ts";

const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST || "";
const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
assert.match(firestoreEmulator, /^127\.0\.0\.1:\d+$/);
assert.match(authEmulator, /^127\.0\.0\.1:\d+$/);
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET, PATCH } = await import("../app/api/billing/asaas/subscription/route.ts");
const { POST } = await import("../app/api/billing/asaas/checkout/route.ts");
const { GET: me } = await import("../app/api/client-portal/me/route.ts");
const { GET: commercialFinance } = await import("../app/api/tenant/[tenantId]/finance/route.ts");
const { GET: automationSummary } = await import("../app/api/tenant/[tenantId]/automation-summary/route.ts");

test("the billing view retains tenant scope, reconciles presentation and paginates without exposing card data", async () => {
  process.env.ASAAS_API_KEY = "fictitious-for-billing-view-only";
  process.env.ASAAS_API_URL = "https://asaas.billing-test.invalid/v3";
  const suffix = randomUUID();
  const tenantId = `billing_${suffix}`;
  const uid = `actor_${suffix}`;
  const email = `${uid}@qa.invalid`;
  const password = "Subscription-test-only-42!";
  const tenantRef = adminDb.collection("tenants").doc(tenantId);
  const globalUser = adminDb.collection("users").doc(uid);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const checkoutRef = adminDb.collection("asaas_checkouts").doc(`checkout_${suffix}`);
  const billingFinance = adminDb.collection("financeiro").doc(`platform_charge_${suffix}`);
  const historicalBilling = adminDb.collection("financeiro").doc(`asaas_subscription_${suffix}`);
  const customerFinance = adminDb.collection("financeiro").doc(`customer_charge_${suffix}`);
  const operationLedger = ["pending", "retrying", "sent", "needs_review", "no_email"].map(status => ({
    ref: adminDb.collection("billing_operations").doc(`${status}_${suffix}`), status,
  }));
  const previousMail = { RESEND_API_KEY: process.env.RESEND_API_KEY, AUTH_EMAIL_FROM: process.env.AUTH_EMAIL_FROM };
  Object.assign(process.env, { RESEND_API_KEY: "qa-sender-only", AUTH_EMAIL_FROM: "Cyprian <billing@qa.invalid>" });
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
    const due = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await Promise.all([
      tenantRef.set({ name: "Empresa da revisão", asaasSubscriptionId: "sub_fixture",
        billingStatus: "past_due", billingBlockAt: new Date(Date.now() - 86_400_000), billingPaymentsSnapshot: [pix], platformPlan: "essencial" }),
      globalUser.set({ tenantId, email, role: "client_agent", status: "active" }),
      membership.set({ tenantId, userId: uid, role: "client_owner", status: "active" }),
      billingFinance.set({ tenantId, assignedTo: uid, asaasSubscriptionId: "sub_fixture", vencimento: due, valor: 329, paymentLink: pix.invoiceUrl }),
      historicalBilling.set({ tenantId, assignedTo: uid, contractAutoBilling: true, asaasSubscriptionId: "sub_previous", vencimento: due, valor: 200 }),
      customerFinance.set({ tenantId, assignedTo: uid, asaasSubscriptionId: "sub_commercial", vencimento: due, valor: 85 }),
      ...operationLedger.map(({ ref, status }) => ref.set({ tenantId, actorId: uid, status: "completed", emailStatus: status,
        emailProviderId: "private-provider-receipt-fixture", result: { protocol: "QA-" + status } })),
    ]);
    const authResponse = await realFetch(`http://${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(authResponse.status, 200);
    const credentials = await authResponse.json() as { idToken: string };
    const headers = { Authorization: `Bearer ${credentials.idToken}` };
    const read = (query = "") => GET(new Request(`http://test.invalid/api/billing/asaas/subscription?tenantId=${tenantId}${query}`, { headers }));
    const response = await read();
    assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.billing.tenantName, "Empresa da revisão");
    assert.equal(view.billing.accessDenial.code, "billing_grace_expired");
    assert.equal(view.billing.cardLastFour, "9921");
    assert.equal(view.payments[0].pixPayload, "qa-pix-code");
    assert.equal(view.payments[1].receiptUrl, paid.transactionReceiptUrl);
    assert.doesNotMatch(JSON.stringify(view), /test-secret-token/);
    const emailStatuses = (data: { activity: Array<{ protocol: string; receiptEmail: string }> }) =>
      Object.fromEntries(data.activity.map(item => [item.protocol, item.receiptEmail]));
    assert.deepEqual(emailStatuses(view), { "QA-pending": "pending", "QA-retrying": "pending", "QA-sent": "sent",
      "QA-needs_review": "review", "QA-no_email": "unavailable" });
    assert.doesNotMatch(JSON.stringify(view.activity), /private-provider-receipt-fixture/);
    delete process.env.AUTH_EMAIL_FROM;
    const unavailable = emailStatuses(await (await read()).json());
    assert.equal(unavailable["QA-pending"], "unavailable");
    assert.equal(unavailable["QA-sent"], "sent");
    process.env.AUTH_EMAIL_FROM = "Cyprian <billing@qa.invalid>";
    assert.equal(view.nextPaymentOffset, 2);
    const page = await (await read("&paymentOffset=2")).json();
    assert.deepEqual(page.payments.map((payment: { id: string }) => payment.id), ["pay_older"]);
    assert.equal(page.nextPaymentOffset, null);
    assert.equal((await read("&paymentOffset=-1")).status, 400);
    await membership.update({ role: "client_agent" });
    const providerCallsBeforeAccessCheck = providerPaths.length;
    const restricted = await read();
    assert.equal(restricted.status, 403);
    assert.equal(restricted.headers.get("cache-control"), "private, no-store");
    const restrictedBody = await restricted.json();
    assert.deepEqual(Object.keys(restrictedBody).sort(), ["billingAccess", "code", "error"]);
    assert.equal(restrictedBody.code, "billing_owner_required");
    assert.deepEqual(restrictedBody.billingAccess, { tenantId, tenantName: "Empresa da revisão", paused: true });
    for (const lookup of ["&paymentOffset=2", "&download=1"]) {
      const denied = await read(lookup);
      assert.equal(denied.status, 403);
      assert.deepEqual(Object.keys(await denied.json()).sort(), ["code", "error"]);
    }
    const writeDenied = await PATCH(new Request("http://test.invalid/api/billing/asaas/subscription", {
      method: "PATCH", headers, body: JSON.stringify({ tenantId, action: "cancel" }),
    }));
    assert.equal(writeDenied.status, 403);
    assert.equal((await writeDenied.json()).code, "billing_owner_required");
    const foreign = await GET(new Request("http://test.invalid/api/billing/asaas/subscription?tenantId=other_company", { headers }));
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).billingAccess, undefined);
    await tenantRef.update({ billingBlockAt: new Date(Date.now() + 86_400_000), providerCredential: "private-fixture" });
    const session = await me(new Request(`http://test.invalid/api/client-portal/me?tenantId=${tenantId}`, { headers }));
    assert.equal(session.status, 200);
    assert.deepEqual(session.headers.get("cache-control"), "private, no-store");
    const sessionBody = await session.json();
    assert.deepEqual(sessionBody.client, { id: tenantId, tenantId, name: "Empresa da revisão" });
    assert.equal(sessionBody.billing.status, "past_due");
    assert.deepEqual(Object.keys(sessionBody.billing).sort(), ["accessEndsAt", "blockAt", "status", "trialEndsAt"]);
    assert.doesNotMatch(JSON.stringify(sessionBody), /private-fixture|pay_open|sub_fixture|www\.asaas\.com/);
    const sales = await commercialFinance(new Request(`http://test.invalid/api/tenant/${tenantId}/finance`, { headers }), {
      params: Promise.resolve({ tenantId }),
    });
    const salesBody = await sales.json();
    assert.equal(sales.status, 200, JSON.stringify(salesBody));
    assert.deepEqual(salesBody.items.map((item: { id: string }) => item.id), [customerFinance.id]);
    const summary = await automationSummary(new Request(`http://test.invalid/api/tenant/${tenantId}/automation-summary`, { headers }), {
      params: Promise.resolve({ tenantId }),
    });
    const summaryBody = await summary.json();
    assert.equal(summary.status, 200, JSON.stringify(summaryBody));
    assert.equal(summaryBody.summary.finance.dueSoonTotal, 85);
    await tenantRef.update({ billingStatus: "active" });
    assert.equal((await (await read()).json()).billingAccess.paused, false);
    assert.equal(providerPaths.length, providerCallsBeforeAccessCheck);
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
    for (const [key, value] of Object.entries(previousMail)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await Promise.allSettled([adminAuth.deleteUser(uid), tenantRef.delete(), globalUser.delete(), membership.delete(), checkoutRef.delete(),
      billingFinance.delete(), historicalBilling.delete(), customerFinance.delete(), ...operationLedger.map(({ ref }) => ref.delete())]);
    await adminDb.terminate();
  }
});
