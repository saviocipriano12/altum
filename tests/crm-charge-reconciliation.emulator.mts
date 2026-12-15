import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  ASAAS_API_URL: "https://asaas-fixture.invalid/v3", ASAAS_API_KEY: "local-fake-provider",
  ASAAS_WEBHOOK_TOKEN: "local-fake-charge-webhook",
});
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST: issueCharge } = await import("../app/api/tenant/[tenantId]/finance/create-charge/route.ts");
const { POST: prepareCharge } = await import("../app/api/tenant/[tenantId]/commercial-agent/actions/route.ts");
const { PATCH: decideCharge } = await import("../app/api/tenant/[tenantId]/commercial-agent/actions/[actionId]/route.ts");
const { PATCH: updateFinance } = await import("../app/api/tenant/[tenantId]/finance/[financeId]/route.ts");
const { POST: receivePayment } = await import("../app/api/webhooks/asaas/route.ts");
const { asaasCommercialPaymentProof } = await import("../lib/server/crm/asaas-commercial-proof.ts");
const tenantId = `qa_charge_${randomUUID()}`, uid = `${tenantId}_operator`, leadId = `${tenantId}_lead`;
const managerId = `${tenantId}_manager`;
const context = { params: Promise.resolve({ tenantId }) };
const originalFetch = globalThis.fetch;
const payments = new Map<string, { id: string; externalReference: string; invoiceUrl: string; billingType: string; customer: string }>();
const customers = new Map<string, { id: string; externalReference: string; email: string }>();
const emitted: string[] = [];
const ledgers: string[] = [];
let providerMode = "lost-response";
let qrAvailable = true;
let pauseCustomerLookup: (() => Promise<void>) | undefined;
let pausePaymentReceipt: (() => Promise<void>) | undefined;
let wrongReceiptCustomer = false;
let token: string;
let managerToken: string;

globalThis.fetch = (url, init) => {
  const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
  if (target.hostname === "127.0.0.1") return originalFetch(url, init);
  assert.equal(target.hostname, "asaas-fixture.invalid", "Only the simulated provider may receive a commercial request");
  if (target.pathname === "/v3/customers") {
    const wait = pauseCustomerLookup?.();
    pauseCustomerLookup = undefined;
    assert.ok(target.searchParams.get("externalReference"), "Existing fixtures identify a known customer by its exact application reference");
    const externalReference = target.searchParams.get("externalReference")!;
    const customer = { id: "customer_" + createHash("sha256").update(externalReference).digest("hex").slice(0, 20), externalReference, email: "contato@qa.invalid" };
    customers.set(customer.id, customer);
    const result = Response.json({ data: [customer], hasMore: false });
    return wait ? wait.then(() => result) : Promise.resolve(result);
  }
  if (target.pathname.startsWith("/v3/customers/")) {
    const wait = pauseCustomerLookup?.(); pauseCustomerLookup = undefined;
    const result = Response.json(customers.get(target.pathname.split("/").at(-1)!));
    return wait ? wait.then(() => result) : Promise.resolve(result);
  }
  if (target.pathname.endsWith("/pixQrCode")) {
    if (!qrAvailable) return Promise.reject(new Error("Simulated QR timeout"));
    return Promise.resolve(Response.json({ payload: "PIX-ficticio" }));
  }
  assert.equal(target.pathname, "/v3/payments");
  if (init?.method === "POST") {
    const { externalReference, billingType, customer } = JSON.parse(String(init.body)) as { externalReference: string; billingType: string; customer: string };
    emitted.push(externalReference);
    assert.ok(["lost-response", "confirmed"].includes(providerMode));
    const receipt = { id: "pay_" + externalReference.slice("altum:".length), externalReference,
      invoiceUrl: "https://example.test/pay", billingType, customer };
    payments.set(externalReference, receipt);
    if (providerMode === "confirmed") {
      const wait = pausePaymentReceipt?.();
      pausePaymentReceipt = undefined;
      const response = () => Response.json(wrongReceiptCustomer ? { ...receipt, customer: "customer_someone_else" } : receipt);
      return wait ? wait.then(response) : Promise.resolve(response());
    }
    return Promise.reject(new Error("Simulated provider response lost"));
  }
  if (providerMode === "lookup-failed") return Promise.resolve(Response.json({}, { status: 503 }));
  const receipt = providerMode === "receipt-visible" ? payments.get(target.searchParams.get("externalReference") || "") : null;
  return Promise.resolve(Response.json({ data: receipt ? [receipt] : [] }));
};

async function signInOperator(userId: string, role: "client_agent" | "client_admin") {
  const email = `${userId}@qa.invalid`, password = "QaChargeLocalOnly2026!";
  await adminAuth.createUser({ uid: userId, email, password });
  await adminDb.collection("users").doc(userId).set({ tenantId, uid: userId, name: "Operadora fictícia", role, status: "active" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).set({ tenantId, userId, role, status: "active", capabilities: ["manage_commercial"] });
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).idToken as string;
}

before(async () => {
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, name: "Empresa fictícia" });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true }, limits: {} });
  await adminDb.collection("leads").doc(leadId).set({ tenantId, ownerId: uid, nome: "Cliente fictício", email: "contato@qa.invalid" });
  [token, managerToken] = await Promise.all([signInOperator(uid, "client_agent"), signInOperator(managerId, "client_admin")]);
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const collection of ["financeiro", "orcamentos", "commercial_agent_actions", "commercial_payer_bindings", "leads", "tenant_entitlements", "tenant_users", "users", "tenants"]) {
    const records = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const record of records.docs) await adminDb.recursiveDelete(record.ref);
  }
  await adminAuth.deleteUser(uid);
  await adminAuth.deleteUser(managerId);
  for (const id of ledgers) await adminDb.collection("asaas_webhook_events_internal").doc(id).delete();
  await adminDb.terminate();
});

function request(body: Record<string, unknown>, bearer = token) {
  return new Request("http://127.0.0.1/qa", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
}

const input = { leadId, amount: 125, dueDate: "2099-01-31", billingType: "BOLETO", description: "Análise fictícia" };

async function preparedAction(dedupeKey: string, budgetId?: string) {
  const response = await prepareCharge(request({ ...input, dedupeKey, budgetId }), context);
  assert.equal(response.status, 201, await response.clone().text());
  const { action } = await response.json();
  const ref = adminDb.collection("commercial_agent_actions").doc(action.id);
  await ref.update({ status: "approved" });
  return ref;
}

test("the same approval reconciles a lost response without issuing another one-off payment", async () => {
  const ref = await preparedAction("qa-lost-response");
  const issue = () => issueCharge(request({ ...input, approvalActionId: ref.id }), context);
  const first = await issue();
  assert.equal(first.status, 502);
  assert.equal((await first.json()).code, "charge_reconciliation_pending");
  assert.equal(emitted.length, 1);
  assert.equal((await ref.get()).data()?.status, "execution_failed");

  const replay = await prepareCharge(request({ ...input, dedupeKey: "qa-lost-response", description: "Não altera o que já foi aprovado" }), context);
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).action.id, ref.id);
  assert.equal((await ref.get()).data()?.payload.description, input.description);
  assert.equal((await issue()).status, 502);
  assert.equal(emitted.length, 1);

  providerMode = "receipt-visible";
  const reconciled = await issue();
  assert.equal(reconciled.status, 200, await reconciled.clone().text());
  const result = await reconciled.json();
  assert.equal(result.chargeId, payments.get(emitted[0])?.id);
  assert.equal(emitted.length, 1);
  const finance = await adminDb.collection("financeiro").doc(result.financeId).get();
  assert.equal(finance.data()?.status, "pendente");
  const repeated = await issue();
  assert.equal((await repeated.json()).reused, true);
  assert.equal(emitted.length, 1);
});

test("the provider lookup must be available before issuing an approved payment", async () => {
  const ref = await preparedAction("qa-lookup-failed");
  const calls = emitted.length;
  providerMode = "lookup-failed";
  const response = await issueCharge(request({ ...input, approvalActionId: ref.id }), context);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "charge_preparation_unavailable");
  const preserved = await ref.get();
  assert.equal(preserved.get("status"), "approved");
  assert.equal(preserved.get("executionPhase"), "interrupted_before_send");
  assert.equal(emitted.length, calls);

  providerMode = "confirmed";
  const checkOnly = await issueCharge(request({ ...input, approvalActionId: ref.id, reconcileOnly: true }), context);
  assert.equal(checkOnly.status, 409);
  assert.equal(emitted.length, calls);
  const resumed = await issueCharge(request({ ...input, approvalActionId: ref.id }), context);
  assert.equal(resumed.status, 200);
  assert.equal(emitted.length, calls + 1);
  assert.equal(emitted.at(-1), preserved.get("externalReference"));
});

for (const hasExistingRevenue of [true, false]) {
  test(`a linked charge preserves one receivable with existing projection: ${hasExistingRevenue}`, async () => {
    const budgetId = `${tenantId}_budget_${hasExistingRevenue}`;
    const original = adminDb.collection("financeiro").doc(`${budgetId}_finance`);
    const budgetRevenue = adminDb.collection("financeiro").where("tenantId", "==", tenantId).where("orcamentoId", "==", budgetId);
    await adminDb.collection("orcamentos").doc(budgetId).set({ tenantId, leadId, status: "Aprovado", valorTotal: input.amount });
    if (hasExistingRevenue) {
      await original.set({ tenantId, leadId, orcamentoId: budgetId, tipo: "Receita", status: "pendente", valor: input.amount });
    }
    const first = await preparedAction(`${budgetId}_first`, budgetId);
    // Earlier versions could create multiple approvals. Issuance still guards them.
    const other = adminDb.collection("commercial_agent_actions").doc(randomUUID().replaceAll("-", ""));
    await other.set((await first.get()).data()!);
    const issue = (approvalActionId: string) => issueCharge(request({ ...input, budgetId, approvalActionId }), context);
    const previousCalls = emitted.length;
    providerMode = "lost-response";
    assert.equal((await issue(first.id)).status, 502);
    assert.equal((await issue(other.id)).status, 409);
    const reserved = await budgetRevenue.get();
    assert.equal(reserved.size, 1);
    const [entry] = reserved.docs;
    assert.equal(entry.get("commercialAgentActionId"), first.id);
    if (hasExistingRevenue) assert.equal(entry.id, original.id);
    const manual = await updateFinance(new Request("http://127.0.0.1/qa", {
      method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: "pago", expectedStatus: "pendente" }),
    }), { params: Promise.resolve({ tenantId, financeId: entry.id }) });
    assert.equal(manual.status, 409);
    providerMode = "receipt-visible";
    const confirmed = await issue(first.id);
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).financeId, entry.id);
    assert.equal(emitted.length, previousCalls + 1);
    assert.equal((await budgetRevenue.get()).size, 1);
    assert.equal((await entry.ref.get()).get("status"), "pendente");

    const providerReceipt = payments.get(emitted.at(-1)!)!;
    const notification = {
      id: randomUUID(), event: "PAYMENT_RECEIVED", dateCreated: new Date().toISOString(),
      payment: { id: providerReceipt.id, externalReference: providerReceipt.externalReference,
        status: "RECEIVED", value: input.amount, billingType: "BOLETO" },
    };
    const send = (event: typeof notification) => receivePayment(new Request("http://127.0.0.1/qa-asaas", {
      method: "POST", headers: { "content-type": "application/json", "asaas-access-token": "local-fake-charge-webhook" },
      body: JSON.stringify(event),
    }));
    if (hasExistingRevenue) {
      const unbound = { ...notification, id: randomUUID(),
        payment: { ...notification.payment, externalReference: `altum:${other.id}` } };
      ledgers.push(createHash("sha256").update(unbound.id).digest("hex"));
      assert.equal((await send(unbound)).status, 500);
      assert.equal((await entry.ref.get()).get("status"), "pendente");
    }
    const ledgerId = createHash("sha256").update(notification.id).digest("hex");
    ledgers.push(ledgerId);
    if (!hasExistingRevenue) {
      const proof = asaasCommercialPaymentProof(notification.event, notification.payment, notification.dateCreated);
      const oldFacts = { protocol: proof.protocol, chargeId: proof.chargeId, event: proof.event, providerStatus: proof.providerStatus,
        amountCents: proof.amountCents, method: proof.method, occurredAtMs: proof.occurredAtMs, clockDomain: proof.clockDomain,
        platformReference: true, authorityFingerprint: proof.authorityFingerprint };
      const fingerprint = createHash("sha256").update(JSON.stringify(oldFacts)).digest("hex");
      await adminDb.collection("asaas_webhook_events_internal").doc(ledgerId).set({ event: notification.event,
        chargeId: providerReceipt.id, status: "failed", error: "ASAAS_REFERENCE_INVALID",
        commercialPayment: { ...oldFacts, fingerprint } });
    }
    const delivery = await send(notification);
    assert.equal(delivery.status, 200, await delivery.clone().text());
    const paid = await entry.ref.get();
    assert.equal(paid.get("status"), "pago");
    assert.equal((await (await send(notification)).json()).duplicate, true);
    assert.ok(paid.updateTime?.isEqual((await entry.ref.get()).updateTime!));
  });
}

test("a cancellation reviewed while a manual entry was pending cannot cancel a newly recorded payment", async () => {
  const ref = adminDb.collection("financeiro").doc(`${tenantId}_manual`);
  await ref.set({ tenantId, leadId, ownerId: uid, tipo: "Receita", status: "pago", valor: 125 });
  const recorded = await ref.get();
  const res = await updateFinance(new Request("http://127.0.0.1/qa", { method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ status: "cancelado", expectedStatus: "pendente" }),
  }), { params: Promise.resolve({ tenantId, financeId: ref.id }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "FINANCE_MUTATION_CONFLICT");
  assert.ok((await ref.get()).updateTime!.isEqual(recorded.updateTime!));
});

test("two sellers preparing the same proposal get one review and keep the saved terms", async () => {
  const proposal = adminDb.collection("orcamentos").doc(tenantId + "_concurrent_prep");
  const budgetId = proposal.id;
  const data = { tenantId, leadId, status: "Aprovado", valorTotal: input.amount };
  await proposal.set(data);
  const outstanding = adminDb.collection("commercial_agent_actions").where("tenantId", "==", tenantId).where("payload.budgetId", "==", budgetId);
  const count = emitted.length;
  const one = { ...input, budgetId, dedupeKey: "seller-one", description: "Oferta do vendedor 1" };
  const two = { ...input, budgetId, dedupeKey: "seller-two", dueDate: "2099-02-15", billingType: "PIX", description: "Oferta do vendedor 2" };
  const answers = await Promise.all([
    prepareCharge(request(one), context), prepareCharge(request(two, managerToken), context),
  ]);
  assert.deepEqual(answers.map(response => response.status).sort(), [200, 201]);
  const receipts = await Promise.all(answers.map(response => response.json()));
  assert.equal(receipts[0].action.id, receipts[1].action.id);
  assert.notEqual(receipts[0].reused, receipts[1].reused);
  const selected = answers[0].status === 201 ? one : two;
  const review = (await outstanding.get()).docs[0];
  assert.equal((await outstanding.get()).size, 1);
  assert.equal(review.get("payload.billingType"), selected.billingType);
  assert.equal(review.get("payload.dueDate"), selected.dueDate);
  assert.equal(review.get("payload.description"), selected.description);
  assert.equal((await proposal.get()).get("chargePreparationActionId"), review.id);

  const wrongAmount = await prepareCharge(request({ ...input, budgetId, amount: input.amount + 1 }), context);
  assert.equal(wrongAmount.status, 409);
  await review.ref.update({ status: "rejected" });
  const retry = await prepareCharge(request(selected), context);
  assert.equal(retry.status, 201);
  const next = (await retry.json()).action.id;
  assert.notEqual(next, review.id);

  await proposal.delete();
  await proposal.set(data);
  const decision = await decideCharge(new Request("http://127.0.0.1/qa", {
    method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ decision: "approved" }),
  }), { params: Promise.resolve({ tenantId, actionId: next }) });
  assert.equal(decision.status, 404);
  assert.equal((await proposal.get()).get("chargeApprovalStatus"), undefined);
  assert.equal(emitted.length, count);
});

test("a provider QR failure preserves the issued Pix and the same receipt can recover its code", async () => {
  const details = { ...input, billingType: "PIX" };
  const prep = await prepareCharge(request({ ...details, dedupeKey: "qa-qr-recovery" }), context);
  const { action } = await prep.json();
  const ref = adminDb.collection("commercial_agent_actions").doc(action.id);
  await ref.update({ status: "approved" });
  const count = emitted.length;
  const issue = () => issueCharge(request({ ...details, approvalActionId: action.id }), context);
  providerMode = "confirmed";
  qrAvailable = false;
  const first = await issue();
  assert.equal(first.status, 200);
  const receipt = await first.json();
  assert.ok(receipt.invoiceUrl);
  assert.equal(receipt.pix, undefined);
  assert.equal((await ref.get()).get("status"), "executed");

  qrAvailable = true;
  const retry = await issue();
  assert.equal(retry.status, 200);
  const replay = await retry.json();
  assert.equal(replay.reused, true);
  assert.equal(replay.chargeId, receipt.chargeId);
  assert.equal(replay.financeId, receipt.financeId);
  assert.equal(replay.pix.payload, "PIX-ficticio");
  assert.equal(emitted.length, count + 1);
});

test("an expired preparation can resume while its old request can no longer send the payment", async () => {
  const ref = await preparedAction("qa-interrupted-before-send");
  const customerRequested = Promise.withResolvers<void>();
  const releaseOld = Promise.withResolvers<void>();
  pauseCustomerLookup = () => {
    customerRequested.resolve();
    return releaseOld.promise;
  };
  providerMode = "confirmed";
  const calls = emitted.length;
  const issue = (reconcileOnly = false) => issueCharge(request({ ...input, approvalActionId: ref.id, reconcileOnly }), context);
  const old = issue();
  try {
    await Promise.race([customerRequested.promise, old.then(result => assert.fail("Preparation stopped before the customer lookup. HTTP " + result.status))]);
    const started = await ref.get();
    assert.equal(started.get("executionPhase"), "preparing");
    assert.equal(emitted.length, calls);
    await ref.update({ executionStartedAt: new Date(Date.now() - 360_000) });
    assert.equal((await issue(true)).status, 409);
    assert.equal(emitted.length, calls);
    const resumed = await issue();
    assert.equal(resumed.status, 200, await resumed.clone().text());
    assert.equal(emitted.length, calls + 1);
    assert.notEqual((await ref.get()).get("executionAttemptId"), started.get("executionAttemptId"));
  } finally {
    releaseOld.resolve();
  }
  assert.equal((await old).status, 409);
  assert.equal(emitted.length, calls + 1);
  assert.equal((await ref.get()).get("executionPhase"), "confirmed");
});

test("a receipt for an expired dispatch is recovered once and a delayed response cannot overwrite it", async () => {
  const ref = await preparedAction("qa-provider-receipt-delayed");
  const paymentRequested = Promise.withResolvers<void>();
  const releaseReceipt = Promise.withResolvers<void>();
  pausePaymentReceipt = () => {
    paymentRequested.resolve();
    return releaseReceipt.promise;
  };
  providerMode = "confirmed";
  const calls = emitted.length;
  const issue = (reconcileOnly = false) => issueCharge(request({ ...input, approvalActionId: ref.id, reconcileOnly }), context);
  const first = issue();
  try {
    await Promise.race([paymentRequested.promise, first.then(result => assert.fail("Dispatch stopped before reaching the provider. HTTP " + result.status))]);
    const sent = await ref.get();
    assert.equal(sent.get("executionPhase"), "dispatching");
    assert.equal(emitted.length, calls + 1);
    assert.equal((await issue(true)).status, 409);
    await ref.update({ executionStartedAt: new Date(Date.now() - 360_000) });

    const pending = await issue(true);
    assert.equal(pending.status, 502);
    assert.equal((await pending.json()).code, "charge_reconciliation_pending");
    assert.equal(emitted.length, calls + 1);

    providerMode = "receipt-visible";
    const verified = await issue(true);
    assert.equal(verified.status, 200, await verified.clone().text());
    const { financeId } = await verified.json();
    await adminDb.collection("financeiro").doc(financeId).update({ status: "pago", payoutStatus: "liquidado" });
  } finally {
    releaseReceipt.resolve();
  }
  assert.equal((await first).status, 409);
  const finished = await ref.get();
  const ledger = await adminDb.collection("financeiro").doc(finished.get("financeId")).get();
  assert.equal(finished.get("status"), "executed");
  assert.equal(ledger.get("status"), "pago");
  assert.equal(ledger.get("payoutStatus"), "liquidado");
  assert.equal(emitted.length, calls + 1);
});

test("an emission cannot substitute a different payer email supplied by the browser", async () => {
  const ref = await preparedAction("qa-payer-body-replaced"), calls = emitted.length;
  const response = await issueCharge(request({ ...input, approvalActionId: ref.id, customerInfo: { email: "outro@qa.invalid" } }), context);
  assert.equal(response.status, 409); assert.equal((await response.json()).code, "charge_customer_outdated");
  assert.equal(emitted.length, calls); assert.equal((await ref.get()).get("status"), "approved");
});

test("payer identity changed during lookup prevents the payment dispatch", async () => {
  const ref = await preparedAction("qa-payer-changed-during-lookup"), calls = emitted.length;
  providerMode = "confirmed";
  pauseCustomerLookup = async () => { await adminDb.collection("leads").doc(leadId).update({ email: "alterado@qa.invalid" }); };
  try {
    const response = await issueCharge(request({ ...input, approvalActionId: ref.id }), context);
    assert.equal(response.status, 409); assert.equal((await response.json()).code, "charge_customer_outdated");
    assert.equal(emitted.length, calls); assert.equal((await ref.get()).get("status"), "approved");
  } finally { await adminDb.collection("leads").doc(leadId).update({ email: "contato@qa.invalid" }); }
});

test("a provider receipt for a different customer is not projected and can reconcile the same dispatch", async () => {
  const ref = await preparedAction("qa-payer-receipt-mismatch"), calls = emitted.length;
  providerMode = "confirmed"; wrongReceiptCustomer = true;
  try {
    const first = await issueCharge(request({ ...input, approvalActionId: ref.id }), context);
    assert.equal(first.status, 502); assert.equal((await first.json()).code, "charge_reconciliation_pending");
    assert.equal((await ref.get()).get("status"), "execution_failed"); assert.equal(emitted.length, calls + 1);
    wrongReceiptCustomer = false; providerMode = "receipt-visible";
    const recovered = await issueCharge(request({ ...input, approvalActionId: ref.id, reconcileOnly: true }), context);
    assert.equal(recovered.status, 200, await recovered.clone().text()); assert.equal(emitted.length, calls + 1);
  } finally { wrongReceiptCustomer = false; }
});

test("removing a payer email after an uncertain dispatch does not prevent checking its existing receipt", async () => {
  const ref = await preparedAction("qa-payer-reconcile-without-current-email"), calls = emitted.length;
  providerMode = "lost-response";
  assert.equal((await issueCharge(request({ ...input, approvalActionId: ref.id }), context)).status, 502);
  await adminDb.collection("leads").doc(leadId).update({ email: "" });
  try {
    providerMode = "receipt-visible";
    const response = await issueCharge(request({ ...input, approvalActionId: ref.id, reconcileOnly: true }), context);
    assert.equal(response.status, 200, await response.clone().text()); assert.equal(emitted.length, calls + 1);
  } finally { await adminDb.collection("leads").doc(leadId).update({ email: "contato@qa.invalid" }); }
});

test("the payer binding remains inaccessible to an authenticated client through the database API", async () => {
  const binding = (await adminDb.collection("commercial_payer_bindings").where("tenantId", "==", tenantId).get()).docs[0];
  assert.ok(binding);
  const url = `http://127.0.0.1:8080/v1/projects/demo-altum-qa-lab/databases/(default)/documents/commercial_payer_bindings/${binding.id}`;
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${managerToken}` } })).status, 403);
  assert.equal((await fetch(url, { method: "PATCH", headers: { authorization: `Bearer ${managerToken}`, "content-type": "application/json" },
    body: JSON.stringify({ fields: { tenantId: { stringValue: tenantId }, customerId: { stringValue: "customer_replaced" } } }) })).status, 403);
});
