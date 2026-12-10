import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/auth/bootstrap/route.ts");

test("concurrent registration creates one trial and resuming preserves access and trial dates", async () => {
  const uid = `bootstrap_${randomUUID()}`;
  const tenantId = `saas_${uid}`;
  const email = `${uid}@qa.invalid`;
  const password = "Synthetic-Bootstrap-75!";
  const clinic = adminDb.collection("tenants").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  const contract = adminDb.collection("client_contracts").doc(tenantId);
  const audit = adminDb.collection("audit_logs").where("tenantId", "==", tenantId);
  try {
    await adminAuth.createUser({ uid, email, password, emailVerified: false });
    const session = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const { idToken } = await session.json();
    assert.equal(session.status, 200);

    const submit = (companyName: string, selectedPlanId = "essencial") => POST(new Request("http://qa.invalid/api/auth/bootstrap", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ name: "Usuária fictícia", companyName, selectedPlanId, acceptedTerms: true }),
    }));
    const attempts = await Promise.all([submit("Empresa de teste A"), submit("Empresa de teste B")]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201]);
    assert.ok((await Promise.all(attempts.map(response => response.json()))).every(body => body.tenantId === tenantId));
    assert.equal((await audit.get()).size, 1);
    const started = (await clinic.get()).data()!;
    assert.equal(started.billingStatus, "trial");
    assert.equal((await user.get()).get("emailVerified"), false);
    assert.equal((await membership.get()).get("tenantId"), tenantId);
    assert.equal((await settings.get()).get("name"), started.name);
    assert.equal((await contract.get()).get("title"), "Assinatura Cyprian");
    assert.equal((await entitlements.get()).get("entitlementSource"), "trial");

    await user.update({ emailVerified: true });
    await entitlements.set({ entitlementSource: "admin_custom", modules: { crm: false }, limits: { users: 1 } });
    const saved = (await entitlements.get()).data();
    const resumed = await submit("Tentativa de sobrescrever", "operacao");
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).existing, true);
    assert.deepEqual((await entitlements.get()).data(), saved);
    assert.equal((await user.get()).get("emailVerified"), true);
    assert.deepEqual((await clinic.get()).data(), started);
    assert.equal((await audit.get()).size, 1);

    await entitlements.delete();
    assert.equal((await submit("Retomada de empresa antiga")).status, 200);
    assert.equal((await entitlements.get()).get("entitlementSource"), "trial");
    await entitlements.delete();
    await clinic.update({ billingStatus: "active" });
    assert.equal((await submit("Retomada de empresa com assinatura")).status, 200);
    assert.equal((await entitlements.get()).exists, false);
    assert.equal((await audit.get()).size, 1);
  } finally {
    const logs = await audit.get();
    await Promise.allSettled([adminAuth.deleteUser(uid), clinic.delete(), user.delete(), membership.delete(), settings.delete(),
      entitlements.delete(), contract.delete(), ...logs.docs.map(row => row.ref.delete())]);
    await adminDb.terminate();
  }
});
