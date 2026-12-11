import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import Stripe from "stripe";
import { BILLING_TERMS_VERSION } from "../lib/subscription-lifecycle.ts";

Object.assign(process.env, {
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "", STRIPE_SECRET_KEY: "sk_test_card_fixture",
  STRIPE_WEBHOOK_SECRET: "whsec_card_fixture", NEXT_PUBLIC_SITE_URL: "https://cyprian.fixture.invalid",
});
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST: card } = await import("../app/api/billing/stripe/card-update/route.ts");
const { POST: webhook } = await import("../app/api/webhooks/stripe/route.ts");
const { GET: billing } = await import("../app/api/billing/asaas/subscription/route.ts");
const { POST: asaasCheckout } = await import("../app/api/billing/asaas/checkout/route.ts");

test("the hosted card flow binds the exact subscription and reconciles cancellation, delay and repeated delivery", async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = "qa_card_" + suffix;
  const customerId = "cus_" + suffix;
  const subscriptionId = "sub_" + suffix;
  const previousId = "pm_original_" + suffix;
  const newId = "pm_replacement_" + suffix;
  const owner = "owner_" + suffix;
  const seller = "seller_" + suffix;
  const clientId = tenantId + "_contract";
  const password = randomUUID() + "Aa!";
  const tenantRef = adminDb.collection("tenants").doc(tenantId);
  const contractRef = adminDb.collection("client_contracts").doc(clientId);
  const operation = adminDb.collection("stripe_card_updates").doc(tenantId);
  const refs = [tenantRef, contractRef, operation, ...[owner, seller].flatMap(uid => [
    adminDb.collection("users").doc(uid), adminDb.collection("tenant_users").doc(tenantId + "_" + uid),
  ])];

  const fakeSubscription = {
    id: subscriptionId, customer: customerId, currency: "brl", status: "active", collection_method: "charge_automatically",
    default_payment_method: previousId, items: { data: [{ current_period_end: 1_850_000_000, quantity: 1,
      price: { currency: "brl", unit_amount: 32900, recurring: { interval: "month", interval_count: 1 } } }], has_more: false },
    payment_settings: { payment_method_types: ["card"] }, cancel_at_period_end: false,
  };
  let creatingFailed = true;
  let applyFailure = true;
  let ready = false;
  let methodCustomer = customerId;
  let mutations = 0;
  let reads = 0;
  const sessionLog = new Map<string, { id: string; status: string; metadata: Record<string, string>; setup_intent: string; customer: string; mode: string; url: string }>();
  const confirmedKeys = new Set<string>();
  const eventIds: string[] = [];
  const CommonJsStripe = createRequire(import.meta.url)("stripe") as typeof Stripe;
  const clients = [new Stripe(process.env.STRIPE_SECRET_KEY!), new CommonJsStripe(process.env.STRIPE_SECRET_KEY!)];
  const restore: Array<() => void> = [];

  function mock<Args extends unknown[]>(resource: (client: Stripe) => object, name: string, impl: (...args: Args) => unknown) {
    for (const proto of new Set(clients.map(client => Object.getPrototypeOf(resource(client))))) {
      const original = proto[name];
      proto[name] = impl;
      restore.push(() => { proto[name] = original; });
    }
  }
  mock(client => client.subscriptions, "retrieve", async (id: string, params?: { expand?: string[] }) => {
    assert.equal(id, subscriptionId);
    reads++;
    return params?.expand ? { ...fakeSubscription, default_payment_method: {
      id: fakeSubscription.default_payment_method, type: "card", card: { last4: fakeSubscription.default_payment_method === previousId ? "4242" : "1881" },
    } } : { ...fakeSubscription };
  });
  mock(client => client.invoices, "list", async (filters: Stripe.InvoiceListParams) => {
    assert.equal(filters.customer, customerId);
    assert.equal(filters.subscription, subscriptionId);
    return { data: [{ id: "in_owned_" + suffix, customer: customerId, currency: "brl", total: 32900, status: "open",
      status_transitions: {}, due_date: 1_800_000_000, hosted_invoice_url: "https://invoice.stripe.com/fixture",
      parent: { subscription_details: { subscription: subscriptionId } } }] };
  });
  mock(client => client.checkout.sessions, "create", async (input: Stripe.Checkout.SessionCreateParams, options: { idempotencyKey: string }) => {
    assert.equal(input.mode, "setup");
    assert.deepEqual(input.payment_method_types, ["card"]);
    assert.equal(input.customer, customerId);
    assert.equal(input.subscription_data, undefined);
    assert.equal(input.line_items, undefined);
    assert.equal(new URL(input.success_url!).hostname, "cyprian.fixture.invalid");
    assert.deepEqual(input.setup_intent_data?.metadata, input.metadata);
    assert.equal(input.metadata?.subscriptionId, subscriptionId);
    let session = sessionLog.get(options.idempotencyKey);
    if (!session) {
      const id = `cs_test_${suffix}_${sessionLog.size}`;
      session = { id, setup_intent: "seti_" + id, status: "open", metadata: input.metadata!,
        customer: customerId, mode: "setup", url: `https://checkout.stripe.com/c/pay/${id}` };
      sessionLog.set(options.idempotencyKey, session);
    }
    if (creatingFailed) {
      creatingFailed = false;
      throw new Error("QA response lost after creating a session");
    }
    return { ...session };
  });
  mock(client => client.checkout.sessions, "retrieve", async (id: string) => {
    const session = [...sessionLog.values()].find(item => item.id === id);
    assert.ok(session);
    return { ...session };
  });
  mock(client => client.setupIntents, "retrieve", async (id: string) => {
    const session = [...sessionLog.values()].find(item => item.setup_intent === id);
    assert.ok(session);
    return {
      id, status: ready ? "succeeded" : "processing", customer: customerId, metadata: session.metadata,
      payment_method: { id: newId, customer: methodCustomer, type: "card", card: { last4: "1881" } },
    };
  });
  mock(client => client.subscriptions, "update", async (id: string, patch: Stripe.SubscriptionUpdateParams, options: { idempotencyKey: string }) => {
    assert.equal(id, subscriptionId);
    assert.deepEqual(patch, { default_payment_method: newId });
    if (!confirmedKeys.has(options.idempotencyKey)) {
      confirmedKeys.add(options.idempotencyKey);
      fakeSubscription.default_payment_method = newId;
      mutations++;
    }
    if (applyFailure) {
      applyFailure = false;
      throw new Error("QA response lost after updating the subscription");
    }
    return { ...fakeSubscription };
  });

  async function login(uid: string, role: string) {
    const email = uid + "@qa.invalid";
    await adminAuth.createUser({ uid, email, emailVerified: true, password });
    await Promise.all([
      adminDb.collection("users").doc(uid).set({ uid, email, status: "active", role }),
      adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, role, status: "active" }),
    ]);
    const res = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).idToken as string;
  }
  function authenticated(token: string, path: string, payload?: Record<string, unknown>) {
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    return new Request("http://localhost/" + path, { headers, ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}) });
  }
  function sendEvent(checkout: (typeof sessionLog extends Map<string, infer T> ? T : never), id: string) {
    if (!eventIds.includes(id)) eventIds.push(id);
    const payload = JSON.stringify({ id, type: "checkout.session.completed", livemode: false, data: { object: checkout } });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
    return webhook(new Request("http://localhost/api/webhooks/stripe", {
      method: "POST", body: payload, headers: { "stripe-signature": signature },
    }));
  }

  try {
    await Promise.all([
      tenantRef.set({ tenantId, legacyClientId: clientId, status: "active", billingStatus: "active", platformPlan: "essencial",
        stripeSubscriptionId: subscriptionId, stripeCustomerId: customerId, stripeSubscriptionStatus: "active" }),
      contractRef.set({ tenantId, clientId, billingProvider: "stripe", stripeSubscriptionId: subscriptionId, stripeCustomerId: customerId }),
    ]);
    const ownerToken = await login(owner, "client_owner"), sellerToken = await login(seller, "client_agent");
    const path = "api/billing/stripe/card-update";
    const action = (type: string) => card(authenticated(ownerToken, path, { tenantId, action: type }));
    const read = () => billing(authenticated(ownerToken, "api/billing/asaas/subscription?tenantId=" + tenantId));
    assert.equal((await card(authenticated(sellerToken, path, { tenantId, action: "open" }))).status, 403);
    assert.equal((await card(authenticated(ownerToken, path, { tenantId: tenantId + "_other", action: "open" }))).status, 403);
    assert.equal((await card(authenticated(ownerToken, path, { tenantId, action: "open", customerId }))).status, 400);
    assert.equal(reads, 0);

    const protectedCheckout = await asaasCheckout(authenticated(ownerToken, "api/billing/asaas/checkout", {
      tenantId, planId: "essencial", termsVersion: BILLING_TERMS_VERSION,
    }));
    assert.equal(protectedCheckout.status, 409);
    const before = await (await read()).json();
    assert.equal(before.billing.provider, "stripe");
    assert.equal(before.billing.cardLastFour, "4242");
    assert.equal(before.payments[0].invoiceUrl, "https://invoice.stripe.com/fixture");
    assert.equal((await action("open")).status, 503);
    const resumed = await (await action("open")).json();
    assert.equal(resumed.state, "open");
    assert.equal(sessionLog.size, 1);
    assert.equal((await (await action("sync")).json()).state, "open");
    assert.equal(fakeSubscription.default_payment_method, previousId);

    const initial = [...sessionLog.values()][0];
    initial.status = "expired";
    assert.equal((await (await action("sync")).json()).state, "expired");
    assert.equal((await (await action("open")).json()).state, "open");
    const current = [...sessionLog.values()][1];
    current.status = "complete";
    assert.equal((await (await action("sync")).json()).state, "waiting");
    ready = true;
    methodCustomer = "cus_someone_else";
    assert.equal((await action("sync")).status, 409);
    assert.equal(fakeSubscription.default_payment_method, previousId);
    methodCustomer = customerId;

    assert.equal((await sendEvent({ ...initial, status: "complete" }, "evt_card_stale_" + suffix)).status, 200);
    assert.equal(mutations, 0);
    const eventId = "evt_card_complete_" + suffix;
    assert.ok((await sendEvent(current, eventId)).status >= 400);
    assert.equal(mutations, 1);
    assert.equal((await sendEvent(current, eventId)).status, 200);
    assert.equal((await (await sendEvent(current, eventId)).json()).duplicate, true);
    assert.equal((await (await action("sync")).json()).state, "applied");
    assert.equal(mutations, 1);
    assert.equal((await operation.get()).get("state"), "applied");
    const final = await (await read()).json();
    assert.equal(final.billing.subscriptionId, subscriptionId);
    assert.equal(final.billing.cardLastFour, "1881");
    assert.doesNotMatch(JSON.stringify(final), /pm_replacement|checkout.stripe.com|cus_/);
    assert.equal((await adminDb.collection("audit_logs").where("tenantId", "==", tenantId).get()).size, 1);
  } finally {
    for (const reset of restore.reverse()) reset();
    const audits = await adminDb.collection("audit_logs").where("tenantId", "==", tenantId).get();
    await Promise.all([...refs.map(ref => ref.delete()), ...audits.docs.map(doc => doc.ref.delete()),
      ...eventIds.map(id => adminDb.collection("stripe_webhook_events").doc(id).delete()),
      ...[owner, seller].map(uid => adminAuth.deleteUser(uid).catch(() => undefined)),
    ]);
    await adminDb.terminate();
  }
});
