import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { Query } from "firebase-admin/firestore";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { GET } = await import("../app/api/tenant/[tenantId]/leads/route");
const tenantId = "l41_" + randomUUID(), uid = tenantId + "_seller";
const leadId = tenantId + "_lead", chatId = tenantId + "_chat";
let token: string;

before(async () => {
  const email = uid + "@qa.invalid", password = "OnlyFictitiousL41!";
  await adminAuth.createUser({ uid, email, password });
  const lead = { tenantId, nome: "Fictitious lead", ownerId: uid, status: "novo" };
  const chat = { tenantId, leadId, ownerId: uid, status: "pending" };
  await Promise.all([
    adminDb.collection("users").doc(uid).set({ tenantId, status: "active", role: "client_agent", email }),
    adminDb.collection("tenant_users").doc(tenantId + "_" + uid).set({ tenantId, userId: uid, status: "active", role: "client_agent", capabilities: ["edit_leads"] }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true } }),
    adminDb.collection("leads").doc(leadId).set(lead),
    adminDb.collection("leads").doc(tenantId + "_other").set({ ...lead, ownerId: "other" }),
    adminDb.collection("leads").doc(tenantId + "_foreign").set({ ...lead, tenantId: "other" }),
    adminDb.collection("chats").doc(chatId).set(chat),
    adminDb.collection("chats").doc(tenantId + "_other").set({ ...chat, ownerId: "other" }),
    adminDb.collection("chats").doc(tenantId + "_foreign").set({ ...chat, tenantId: "other" }),
  ]);
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  token = (await login.json()).idToken;
});

function list() {
  return GET(new Request("http://127.0.0.1/leads?view=compact", { headers: { authorization: "Bearer " + token } }),
    { params: Promise.resolve({ tenantId }) });
}

test("healthy summaries preserve true pending counts and the existing commercial scope", async () => {
  const response = await list();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.items.map((item: { id: string }) => item.id), [leadId]);
  assert.equal(result.items[0].chatSummary.pending, 1);
  assert.equal(result.items[0].chatSummary.total, 1);
  assert.equal(result.pagination.total, 1);
});

for (const scenario of ["error", "slow"] as const) {
  test(`a ${scenario} chat summary returns the scoped list with an unknown summary`, { timeout: 12_000 }, async () => {
    const original = Query.prototype.get;
    let hit = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const hook = mock.method(Query.prototype, "get", async function (this: FirebaseFirestore.Query) {
      const result = await original.call(this);
      if (result.docs.some(doc => doc.ref.path === "chats/" + chatId)) {
        hit = true;
        if (scenario === "error") throw new Error("fictitious summary read failure");
        await held;
      }
      return result;
    });
    try {
      const response = await list();
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(hit, true);
      assert.deepEqual(result.items.map((item: { id: string }) => item.id), [leadId]);
      assert.equal(result.items[0].chatSummary, null);
      assert.equal(result.items[0].salesJourney, undefined);
      assert.equal(result.pagination.total, 1);
    } finally {
      release();
      hook.mock.restore();
    }
  });
}

test("failure of the lead query remains an explicit CRM error", async () => {
  const original = Query.prototype.get;
  const hook = mock.method(Query.prototype, "get", async function (this: FirebaseFirestore.Query) {
    const result = await original.call(this);
    if (result.docs.some(doc => doc.ref.path === "leads/" + leadId)) throw new Error("fictitious lead read failure");
    return result;
  });
  try {
    const response = await list();
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error, "Falha ao listar leads.");
  } finally {
    hook.mock.restore();
  }
});

after(async () => { await adminDb.terminate(); });
