import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, mock, test } from "node:test";
import { Query } from "firebase-admin/firestore";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
const { adminAuth, adminDb } = await import("../app/lib/server/firebase-admin");
const { GET } = await import("../app/api/tenant/[tenantId]/leads/route");
const { GET: getPipeline } = await import("../app/api/tenant/[tenantId]/pipeline/route");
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

function list(query = "view=compact") {
  return GET(new Request("http://127.0.0.1/leads?" + query, { headers: { authorization: "Bearer " + token } }),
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

test("the initial list and stage definitions do not fetch the conversation signals or full pipeline", async () => {
  const original = Query.prototype.get;
  let chatReads = 0;
  let pipelineLeadReads = 0;
  const hook = mock.method(Query.prototype, "get", async function (this: FirebaseFirestore.Query) {
    const result = await original.call(this);
    if (result.docs.some(doc => doc.ref.path === "chats/" + chatId)) chatReads++;
    if (result.docs.some(doc => doc.ref.path === "leads/" + leadId)) pipelineLeadReads++;
    return result;
  });
  try {
    const first = await list("view=compact&signals=deferred");
    assert.equal(first.status, 200);
    const result = await first.json();
    assert.deepEqual(result.items.map((item: { id: string; chatSummary: unknown }) => [item.id, item.chatSummary]), [[leadId, null]]);
    assert.equal(chatReads, 0);
    pipelineLeadReads = 0;
    const stages = await getPipeline(new Request("http://127.0.0.1/pipeline?view=stages", { headers: { authorization: "Bearer " + token } }),
      { params: Promise.resolve({ tenantId }) });
    assert.equal(stages.status, 200);
    assert.ok((await stages.json()).stages.length > 0);
    assert.equal(pipelineLeadReads, 0);
  } finally {
    hook.mock.restore();
  }
});

test("deferred conversation signals return only requested, accessible CRM records and current channel authority", async () => {
  const changedChannel = adminDb.collection("tenant_channels").doc(tenantId + "_personal");
  const staleChat = adminDb.collection("chats").doc(tenantId + "_stale_channel_owner");
  const conflictingLead = adminDb.collection("leads").doc(tenantId + "_assignment_changed");
  try {
    await Promise.all([
      changedChannel.set({ tenantId, ownerUserId: "another-seller", channelScope: "personal" }),
      staleChat.set({ tenantId, leadId, ownerId: uid, status: "pending", channelId: changedChannel.id,
        channelOwnerUserId: uid, channelScope: "personal", contactPhotoUrl: "https://example.invalid/fictitious-photo" }),
      conflictingLead.set({ tenantId, nome: "Different current owner", ownerId: uid, assignedTo: "another-seller" }),
    ]);
    const first = await list("view=compact&signals=deferred");
    assert.deepEqual((await first.json()).items.map((item: { id: string }) => item.id), [leadId]);
    const params = new URLSearchParams({ view: "signals" });
    [leadId, conflictingLead.id, tenantId + "_other", tenantId + "_foreign"].forEach(id => params.append("leadId", id));
    const response = await list(params.toString());
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.deepEqual(items.map((item: { id: string }) => item.id), [leadId]);
    assert.equal(items[0].chatSummary.pending, 1);
    assert.equal(items[0].chatSummary.total, 1);
    assert.equal(items[0].contactPhotoUrl, "");
  } finally {
    await Promise.all([changedChannel.delete(), staleChat.delete(), conflictingLead.delete()]);
  }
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

test("list, deferred signals and board require current buyer evidence rather than an old cached ready label", async () => {
  const { intentVersion } = await import("../lib/server/crm/buyer-intent");
  const lead = adminDb.collection("leads").doc(leadId), chat = adminDb.collection("chats").doc(chatId);
  const source = adminDb.collection("messages").doc(tenantId + "_proposal_request");
  await source.set({ tenantId, chatId, leadId, sender: "client", type: "text", text: "Quero receber uma proposta.", createdAt: new Date() });
  const [leadSnapshot, chatSnapshot, message] = await Promise.all([lead.get(), chat.get(), source.get()]);
  await lead.update({ aiBuyerIntent: { schemaVersion: 1, kind: "proposal_requested", source: "customer_message", excerpt: message.get("text"),
    tenantId, leadId, chatId, messageId: source.id, messageVersion: intentVersion(message.updateTime), messageGeneration: intentVersion(message.createTime),
    leadGeneration: intentVersion(leadSnapshot.createTime), chatGeneration: intentVersion(chatSnapshot.createTime), contactId: null, contactGeneration: null,
    selectionId: null, occurredAtMs: Date.now(), sourceOrder: `${String(message.createTime!.seconds).padStart(12, "0")}:${String(message.createTime!.nanoseconds).padStart(9, "0")}` },
    qualification: { score: 100, band: "sales_ready", label: "Old ready label", nextAction: "preparar_proposta_comercial" } });
  const live = await (await list()).json();
  assert.equal(live.items[0].qualification.band, "sales_ready", "A valid request must survive the mapped lead DTO");
  await source.update({ text: "Estou só comparando, obrigada." });
  for (const query of ["view=compact", "view=compact&signals=deferred", "view=signals&leadId=" + leadId]) {
    const response = await list(query);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.equal(items[0].qualification.band, "warming", query);
    assert.equal(items[0].qualification.buyerIntent, null);
  }
  const response = await getPipeline(new Request("http://127.0.0.1/pipeline", { headers: { authorization: "Bearer " + token } }),
    { params: Promise.resolve({ tenantId }) });
  assert.equal(response.status, 200);
  const result = await response.json();
  const boardLead = result.columns.flatMap((column: { items: Array<{ id: string; qualification: { band: string } }> }) => column.items).find((item: { id: string }) => item.id === leadId);
  assert.equal(boardLead.qualification.band, "warming");
  assert.equal((await lead.get()).get("qualification.label"), "Old ready label", "Display refresh must not rewrite historical records");
});

after(async () => { await adminDb.terminate(); });
