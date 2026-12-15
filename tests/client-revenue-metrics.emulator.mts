import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET } = await import("../app/api/tenant/[tenantId]/metrics-summary/route.ts");
const { financePaymentDate, financeReceivedValue } = await import("../lib/asaas-payment-amounts.ts");
after(() => adminDb.terminate());

test("revenue selectors preserve gross, zero, legacy amounts and the original payment day", () => {
  assert.equal(financeReceivedValue({ status: "pago", valor: 125, paymentAmounts: { principal: 125, received: 112.5, net: 110 } }), 112.5);
  assert.equal(financeReceivedValue({ status: "pago", valor: 125, paymentAmounts: { principal: 125, received: 0 } }), 0);
  assert.equal(financeReceivedValue({ status: "pago", valor: 125, paymentAmounts: { principal: 999, received: 900 } }), 125);
  assert.equal(financeReceivedValue({ status: "pago", valor: 5.555 }), 5.555);
  assert.equal(financePaymentDate({ dataPagamento: "2026-12-01", updatedAt: "2026-12-15" }), "2026-12-01");
  assert.equal(financePaymentDate({ dataPagamento: "2026-02-31", paidAt: { seconds: 0 } })?.toString(), new Date(0).toString());
});

test("authenticated metrics count customer receipts by payment date and isolate business revenue", async () => {
  const tenantId = "qa_revenue_" + randomUUID(), uid = tenantId + "_owner";
  const email = uid + "@qa.invalid", password = "SyntheticRevenue2026!";
  const now = new Date(), today = now.toISOString().slice(0, 10), old = new Date("2020-01-01T12:00:00Z");
  const user = adminDb.collection("users").doc(uid), member = adminDb.collection("tenant_users").doc(tenantId + "_" + uid);
  const rows: FirebaseFirestore.DocumentReference[] = [];
  const set = (label: string, fields: Record<string, unknown>) => {
    const ref = adminDb.collection("financeiro").doc(tenantId + "_" + label); rows.push(ref);
    return ref.set({ tenantId, createdAt: now, updatedAt: now, ...fields });
  };
  await adminAuth.createUser({ uid, email, password });
  try {
    await Promise.all([
      user.set({ tenantId, uid, role: "client_owner", status: "active" }),
      member.set({ tenantId, userId: uid, role: "client_owner", status: "active", capabilities: ["manage_commercial"] }),
      set("discount", { createdAt: old, status: "pago", tipo: "Receita", valor: 125, dataPagamento: today,
        paymentAmounts: { principal: 125, received: 112.5, net: 110.01, paidDate: today } }),
      set("legacy", { status: "pago", valor: 25, dataPagamento: now }),
      set("old_payment", { status: "pago", valor: 800, dataPagamento: old }),
      set("expense", { status: "pago", tipo: "Despesa", valor: 500, dataPagamento: now }),
      set("subscription", { status: "pago", valor: 999, contractAutoBilling: true, paymentPurpose: "platform_billing", dataPagamento: now }),
      set("pending", { status: "pendente", valor: 300 }),
      set("other_tenant", { tenantId: tenantId + "_other", status: "pago", valor: 700, dataPagamento: now }),
    ]);
    const auth = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-only", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(auth.status, 200); const { idToken } = await auth.json();
    const request = (token?: string) => new Request("http://127.0.0.1/metrics?rangeDays=30", { headers: token ? { authorization: "Bearer " + token } : {} });
    const response = await GET(request(idToken), { params: Promise.resolve({ tenantId }) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).metrics.paidRevenue, 137.5);
    assert.equal((await GET(request(), { params: Promise.resolve({ tenantId }) })).status, 401);
    assert.equal((await GET(request(idToken), { params: Promise.resolve({ tenantId: tenantId + "_other" }) })).status, 403);
  } finally {
    await Promise.allSettled([...rows.map(ref => ref.delete()), user.delete(), member.delete(), adminAuth.deleteUser(uid)]);
  }
});
