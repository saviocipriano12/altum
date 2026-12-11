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
const { POST: prepareHandoff } = await import("../app/api/client-portal/support/handoff/route");
type Charge = { kind: "review" | "finance"; id: string };

test("support reads only the authorized subscription and keeps the customer's charges in Comercial", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenant = adminDb.collection("tenants").doc(`support_billing_${suffix}`);
  const foreign = adminDb.collection("tenants").doc(`support_billing_${suffix}_foreign`);
  const docs = [tenant, foreign];
  const users: string[] = [];
  t.after(async () => {
    const handoffs = await adminDb.collection("client_support_requests").where("tenantId", "==", tenant.id).get();
    await Promise.all(handoffs.docs.map(doc => doc.ref.delete()));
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

  async function login(role: "client_owner" | "client_viewer" | "client_agent") {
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
  const ask = (question: string, { token = owner, tenantId = tenant.id, previousTopic, charge }: { token?: string; tenantId?: string; previousTopic?: string; charge?: Charge } = {}) =>
    POST(new Request(`http://127.0.0.1/api/client-portal/support?tenantId=${tenantId}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question, previousTopic, charge }),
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

  const agent = await login("client_agent");
  const lead = adminDb.collection("leads").doc("support_diagnosis_lead_" + suffix);
  const paid = adminDb.collection("financeiro").doc("support_diagnosis_finance_" + suffix);
  const review = adminDb.collection("commercial_agent_actions").doc("support_diagnosis_review_" + suffix);
  const platform = adminDb.collection("financeiro").doc("asaas_subscription_support_diagnosis_" + suffix);
  const otherCompany = adminDb.collection("financeiro").doc("support_diagnosis_foreign_" + suffix);
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenant.id);
  docs.push(lead, paid, review, platform, otherCompany, entitlements);
  const link = { tenantId: tenant.id, leadId: lead.id };
  const finance = { kind: "finance", id: paid.id } as const;
  const action = { kind: "review", id: review.id } as const;
  await Promise.all([
    entitlements.set({ tenantId: tenant.id, mode: "custom", modules: { crm: true } }),
    lead.set({ tenantId: tenant.id, ownerId: "client_owner_" + suffix, nome: "NOME_PRIVADO", email: "teste@qa.invalid" }),
    paid.set({ ...link, tipo: "Receita", status: "pendente", asaasChargeId: "PROVEDOR_PRIVADO", invoiceUrl: "https://privado.invalid/pix",
      valor: 742, commercialAgentActionId: review.id }),
    review.set({ ...link, type: "review_charge", amount: 742, status: "execution_failed", executionPhase: "awaiting_confirmation" }),
    platform.set({ ...link, tipo: "Receita", status: "pago", asaasSubscriptionId: "fixture-hidden-provider-id", contractAutoBilling: true }),
    otherCompany.set({ tenantId: foreign.id, tipo: "Receita", status: "pago", valor: 542 }),
  ]);
  const inProgress = await ask("Conferir a situação desta cobrança", { charge: action });
  assert.equal(inProgress.status, 200);
  assert.deepEqual((await inProgress.clone().json()).charge, action);
  assert.match((await inProgress.json()).text, /Conferir emissão/);
  const issued = await ask("Meu cliente já pagou o Pix?", { charge: finance });
  assert.equal(issued.status, 200);
  assert.doesNotMatch(await issued.clone().text(), /NOME_PRIVADO|PROVEDOR_PRIVADO|privado.invalid|742/);
  assert.match((await issued.json()).text, /aguarda a confirmação do recebimento/);

  await paid.update({ status: "pago", asaasEvent: "PAYMENT_CONFIRMED" });
  const confirmed = await (await ask("Conferir a situação desta cobrança", { charge: finance })).json();
  assert.match(confirmed.text, /consta como confirmado/);
  assert.doesNotMatch(confirmed.text, /consta como recebido/);

  await review.update({ status: "executed", executionResult: { financeId: paid.id } });
  await paid.update({ status: "pago", asaasEvent: "PAYMENT_RECEIVED" });
  const nowPaid = await (await ask("E agora?", { charge: action, previousTopic: "commercial_billing" })).json();
  assert.deepEqual(nowPaid.charge, finance);
  assert.match(nowPaid.text, /consta como recebido/);
  await paid.update({ status: "cancelado", asaasEvent: "PAYMENT_REFUND_IN_PROGRESS" });
  const refund = await (await ask("Conferir a situação desta cobrança", { charge: finance })).json();
  assert.match(refund.text, /estorno está em andamento/);
  const plan = await (await ask("Qual é a situação da assinatura da Cyprian?", { charge: finance })).json();
  assert.equal(plan.topic, "billing");
  assert.equal(plan.charge, undefined);

  const deniedContexts = [
    { token: agent, charge: finance },
    { token: owner, charge: { kind: "finance", id: platform.id } as const },
    { token: owner, charge: { kind: "finance", id: otherCompany.id } as const },
  ];
  for (const options of deniedContexts) {
    const reply = await (await ask("Conferir a situação desta cobrança", options)).json();
    assert.equal(reply.charge, undefined);
    assert.match(reply.text, /indisponível para seu acesso/);
  }

  const draft = (charge: Charge, token: string) => prepareHandoff(new Request(`http://127.0.0.1/api/client-portal/support/handoff?tenantId=${tenant.id}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ summary: "Preciso conferir esta cobrança.", charge }),
  }));
  const prepared = await (await draft(finance, owner)).json();
  assert.match(prepared.message, new RegExp(paid.id));
  assert.equal((await (await draft(finance, owner)).json()).reference, prepared.reference);
  const privateRecord = await (await draft(finance, agent)).json();
  assert.doesNotMatch(privateRecord.message, new RegExp(paid.id));
  assert.doesNotMatch(privateRecord.message, /Registro comercial/);
});
