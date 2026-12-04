import assert from "node:assert/strict";
import test, { after, before } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { GET: getAppointments } = await import("../app/api/tenant/[tenantId]/appointments/route.ts");
const { GET: getFollowUps } = await import("../app/api/tenant/[tenantId]/follow-ups/route.ts");
const { GET: getLead } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/route.ts");
const tenantId = `qa_commercial_link_${Date.now()}`;
const userId = `${tenantId}_agent`;
const peerId = `${tenantId}_peer`;
const ownLead = `${tenantId}_own_lead`;
const secondLead = `${tenantId}_second_lead`;
const peerLead = `${tenantId}_private_lead`;
const foreignLead = `${tenantId}_outside_lead`;
const refs: FirebaseFirestore.DocumentReference[] = [];
const appointmentId = (leadId: string) => `${leadId}_appointment`;
const taskId = (leadId: string) => `${leadId}_task`;
const itemIds = (body: { items: Array<{ id: string }> }) => body.items.map(({ id }) => id);
let token = "";

before(async () => {
  const email = `${userId}@qa.invalid`;
  const password = "TestFixtureOnly2026!";
  await adminAuth.createUser({ uid: userId, email, password });
  const batch = adminDb.batch();
  function write(collection: string, id: string, data: FirebaseFirestore.DocumentData) {
    const ref = adminDb.collection(collection).doc(id);
    refs.push(ref);
    batch.set(ref, data);
  }
  write("users", userId, { tenantId, role: "client_agent", status: "active" });
  write("tenant_users", `${tenantId}_${userId}`, { tenantId, userId, role: "client_agent", status: "active", capabilities: ["edit_leads"] });
  write("tenant_entitlements", tenantId, { tenantId, mode: "custom", modules: { crm: true, automation: false } });
  for (const leadId of [ownLead, secondLead, peerLead, foreignLead]) {
    const scope = leadId === foreignLead ? `${tenantId}_different` : tenantId;
    const ownerId = leadId === peerLead ? peerId : userId;
    write("leads", leadId, { tenantId: scope, ownerId, nome: "Contato de teste", email: "private@qa.invalid", pipelineStage: "captado" });
    write("appointments", appointmentId(leadId), { tenantId: scope, ownerId, leadId, startAt: "2027-01-15T13:00:00.000Z" });
    write("lead_tasks", taskId(leadId), { tenantId: scope, ownerId, leadId, title: "Retorno de teste", status: "pending" });
  }
  await batch.commit();
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local-only", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  token = (await response.json()).idToken;
});

after(async () => {
  await Promise.all(refs.map((ref) => ref.delete()));
  await adminAuth.deleteUser(userId);
  await adminDb.terminate();
});

function request(params: Record<string, string> = {}) {
  return new Request(`http://127.0.0.1/qa?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
}

const context = { params: Promise.resolve({ tenantId }) };

test("appointment deep links return only the selected appointment in an accessible opportunity", async () => {
  const exact = await getAppointments(request({ appointmentId: appointmentId(ownLead), leadId: ownLead }), context);
  assert.equal(exact.status, 200);
  assert.deepEqual(itemIds(await exact.json()), [appointmentId(ownLead)]);
  for (const params of [
    { appointmentId: appointmentId(ownLead), leadId: secondLead },
    { appointmentId: appointmentId(peerLead), leadId: peerLead },
    { appointmentId: appointmentId(foreignLead), leadId: foreignLead },
  ]) {
    const response = await getAppointments(request(params), context);
    assert.equal(response.status, 200);
    assert.deepEqual(itemIds(await response.json()), []);
  }
  const scoped = await getAppointments(request({ leadId: secondLead }), context);
  assert.deepEqual(itemIds(await scoped.json()), [appointmentId(secondLead)]);
});

test("manual returns work with the CRM entitlement and retain the assignment check", async () => {
  assert.equal((await getFollowUps(request(), context)).status, 403);
  for (const [leadId, ids] of [[ownLead, [taskId(ownLead)]], [peerLead, []], [foreignLead, []]] as const) {
    const response = await getFollowUps(request({ leadId, view: "agenda" }), context);
    assert.equal(response.status, 200);
    assert.deepEqual(itemIds(await response.json()), ids);
  }
});

test("the compact client lookup respects the tenant and assignment and omits unnecessary details", async () => {
  const compact = (leadId: string) => getLead(request({ view: "compact" }), { params: Promise.resolve({ tenantId, leadId }) });
  const response = await compact(ownLead);
  assert.equal(response.status, 200);
  const { lead } = await response.json();
  assert.equal(lead.id, ownLead);
  assert.equal(lead.pipelineStage, "captado");
  assert.equal(Object.hasOwn(lead, "email"), false);
  assert.equal((await compact(peerLead)).status, 403);
  const denied = await compact(foreignLead);
  assert.equal(denied.status, 403);
  assert.equal(Object.hasOwn(await denied.json(), "lead"), false);
});
