import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { GET: readReadiness, POST: verifyReadiness } = await import("../app/api/tenant/[tenantId]/readiness/route");
const { GET: readPreparation, POST: savePreparation } = await import("../app/api/tenant/[tenantId]/onboarding/route");

test("implementation and preparation require settings access for every company read", async t => {
  const suffix = randomUUID().replaceAll("-", "");
  const tenantId = `setup_access_${suffix}`;
  const foreignId = `${tenantId}_other`;
  const marker = `empresa-ficticia-${suffix}`;
  const accounts: string[] = [];
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const docs = [
    settings, adminDb.collection("tenants").doc(tenantId), adminDb.collection("tenants").doc(foreignId),
    adminDb.collection("tenant_settings").doc(foreignId),
  ];
  t.after(async () => {
    await Promise.all(docs.map(ref => ref.delete()));
    await Promise.all(accounts.map(uid => adminAuth.deleteUser(uid)));
    await adminDb.terminate();
  });

  async function member(role: "client_owner" | "client_admin" | "client_agent", capabilities?: string[]) {
    const uid = `${role}_${suffix}`;
    const email = `${uid}@demo.invalid`;
    const password = `${randomUUID()}Aa!`;
    const user = adminDb.collection("users").doc(uid);
    const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
    await adminAuth.createUser({ uid, email, password, emailVerified: true });
    accounts.push(uid);
    docs.push(user, membership);
    await Promise.all([
      user.set({ role, status: "active" }),
      membership.set({ userId: uid, tenantId, role, status: "active", ...(capabilities ? { capabilities } : {}) }),
    ]);
    const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(response.ok);
    return { token: (await response.json()).idToken as string, membership };
  }

  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ name: "Empresa de teste", status: "active", billingStatus: "active" }),
    adminDb.collection("tenants").doc(foreignId).set({ name: "Outra empresa", status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_settings").doc(foreignId).set({ name: `outra-${marker}` }),
    settings.set({ name: marker, onboarding: { product: { state: { company: { name: marker } } } } }),
  ]);
  const [owner, admin, agent] = await Promise.all([
    member("client_owner"), member("client_admin", ["view_metrics"]), member("client_agent"),
  ]);
  const endpoints = [
    ["readiness", readReadiness],
    ["onboarding", readPreparation],
    ["onboarding?view=setup", readPreparation],
  ] as const;
  const invoke = (endpoint: (typeof endpoints)[number], token?: string, company = tenantId) =>
    endpoint[1](new Request(`http://127.0.0.1/api/tenant/${company}/${endpoint[0]}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }), { params: Promise.resolve({ tenantId: company }) });

  for (const endpoint of endpoints) {
    const allowed = await invoke(endpoint, owner.token);
    assert.equal(allowed.status, 200);
    assert.match(await allowed.text(), new RegExp(marker));
    assert.match(allowed.headers.get("Cache-Control") ?? "", /private, no-store/);
    assert.equal((await invoke(endpoint)).status, 401);
    for (const denied of await Promise.all([
      invoke(endpoint, admin.token), invoke(endpoint, agent.token), invoke(endpoint, owner.token, foreignId),
    ])) {
      assert.equal(denied.status, 403);
      assert.doesNotMatch(await denied.text(), new RegExp(marker));
      assert.match(denied.headers.get("Cache-Control") ?? "", /no-store/);
    }
  }

  const context = { params: Promise.resolve({ tenantId }) };
  const unauthorizedWrite = (path: string, value: object) => new Request(`http://127.0.0.1/api/tenant/${tenantId}/${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  assert.equal((await verifyReadiness(unauthorizedWrite("readiness", {}), context)).status, 403);
  assert.equal((await savePreparation(unauthorizedWrite("onboarding", { action: "save_draft", data: {} }), context)).status, 403);
  assert.equal((await settings.get()).get("onboarding.product.state.company.name"), marker);
  assert.equal((await settings.get()).get("goLive"), undefined);

  await agent.membership.update({ capabilities: ["manage_settings"] });
  for (const endpoint of endpoints) assert.equal((await invoke(endpoint, agent.token)).status, 200);
  await agent.membership.update({ capabilities: ["respond_inbox"] });
  for (const endpoint of endpoints) assert.equal((await invoke(endpoint, agent.token)).status, 403);
});
