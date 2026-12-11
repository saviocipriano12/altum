import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin");
const { POST } = await import("../app/api/client-portal/support/route");

test("support reads only the authorized subscription and keeps the customer's charges in Comercial", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenant = adminDb.collection("tenants").doc(`support_billing_${suffix}`);
  const foreign = adminDb.collection("tenants").doc(`support_billing_${suffix}_foreign`);
  const docs = [tenant, foreign];
  const users: string[] = [];
  t.after(async () => {
    await Promise.all(docs.map(ref => ref.delete()));
    await Promise.all(users.map(uid => adminAuth.deleteUser(uid)));
    await adminDb.terminate();
  });

  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.hostname, "127.0.0.1");
    return localFetch(input, init);
  });

  async function login(role: "client_owner" | "client_viewer") {
    const uid = `${role}_${suffix}`;
    const email = `${uid}@demo.invalid`;
    const password = `${randomUUID()}Aa!`;
    const user = adminDb.collection("users").doc(uid);
    const membership = adminDb.collection("tenant_users").doc(`${tenant.id}_${uid}`);
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    users.push(uid);
    docs.push(user, membership);
    await Promise.all([
      user.set({ role, status: "active" }),
      membership.set({ role, status: "active", userId: uid, tenantId: tenant.id }),
    ]);
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(session.ok);
    return (await session.json()).idToken as string;
  }

  await Promise.all([
    tenant.set({ name: "Empresa de teste", status: "active", billingStatus: "past_due", asaasSubscriptionId: "fixture-hidden-provider-id" }),
    foreign.set({ name: "Outra empresa", status: "active", billingStatus: "refund_pending" }),
  ]);
  const [owner, viewer] = await Promise.all([login("client_owner"), login("client_viewer")]);
  const ask = (question: string, { token = owner, tenantId = tenant.id, previousTopic }: { token?: string; tenantId?: string; previousTopic?: string } = {}) =>
    POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${tenantId}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question, previousTopic }),
    }));

  const overdue = await ask("Já paguei a assinatura da Cyprian e continua em atraso?");
  assert.equal(overdue.status, 200);
  assert.match(overdue.headers.get("Cache-Control") ?? "", /no-store/);
  assert.doesNotMatch(await overdue.clone().text(), /fixture-hidden-provider-id/);
  const reported = await overdue.json();
  assert.equal(reported.destination, "billing");
  assert.equal(reported.offerHandoff, true);
  assert.match(reported.text, /consta com pagamento em atraso/);

  const roleGuide = await (await ask("Minha assinatura está atrasada?", { token: viewer })).json();
  assert.equal(roleGuide.destination, undefined);
  assert.match(roleGuide.text, /Peça a quem administra/);
  assert.doesNotMatch(roleGuide.text, /consta com pagamento/);
  const denied = await ask("Minha assinatura está atrasada?", { tenantId: foreign.id });
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /reembolso/);

  const sales = await (await ask("Meu cliente já pagou o Pix do pedido?", { previousTopic: "billing" })).json();
  assert.equal(sales.topic, "commercial_billing");
  assert.equal(sales.destination, "commercial_billing");
  assert.doesNotMatch(sales.text, /assinatura|em atraso/);

  const card = await (await ask("Como troco o cartão?")).json();
  assert.equal(card.destination, "billing");
  assert.match(card.text, /forma de pagamento/);
  assert.doesNotMatch(card.text, /consta com pagamento/);

  await tenant.update({ billingStatus: "active" });
  const current = await (await ask("E qual é a situação agora?", { previousTopic: "billing" })).json();
  assert.equal(current.destination, "billing");
  assert.match(current.text, /consta como ativa/);
  assert.match(current.text, /cobrança específica/);

  await tenant.update({ billingStatus: "fixture_unknown" });
  const missing = await (await ask("Qual o status da assinatura?")).json();
  assert.equal(missing.offerHandoff, true);
  assert.match(missing.text, /Não consegui verificar/);
  assert.equal((await tenant.get()).get("billingStatus"), "fixture_unknown");
});
