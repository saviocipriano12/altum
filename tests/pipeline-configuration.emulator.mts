import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => { const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url); assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "No real provider in pipeline QA"); return originalFetch(input, init); };
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST, GET } = await import("../app/api/tenant/[tenantId]/pipeline/route.ts");
const { normalizePipelineStages } = await import("../lib/pipeline.ts");
const tenantId = `qa_pipeline_config_${randomUUID()}`, uid = `${tenantId}_owner`, viewer = `${tenantId}_viewer`;
const base = normalizePipelineStages([{ id: "entrada", label: "Entrada" }, { id: "contato", label: "Diagnóstico" }, { id: "ganho", label: "Contrato assinado" }, { id: "perdido", label: "Sem acordo" }]);
const pipeline = adminDb.collection("pipeline").doc(tenantId), context = { params: Promise.resolve({ tenantId }) };
let token = "", viewerToken = "";
before(async () => {
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true } });
  for (const userId of [uid, viewer]) {
    const role = userId === uid ? "client_admin" : "client_viewer";
    await adminAuth.createUser({ uid: userId, email: `${userId}@qa.invalid`, password: "OnlyLocalPipeline2026!" });
    await adminDb.collection("users").doc(userId).set({ tenantId, role, status: "active" });
    await adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).set({ tenantId, userId, role, status: "active" });
    const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${userId}@qa.invalid`, password: "OnlyLocalPipeline2026!", returnSecureToken: true }) });
    assert.equal(response.status, 200); const idToken = (await response.json()).idToken;
    if (userId === uid) token = idToken; else viewerToken = idToken;
  }
});
after(async () => {
  globalThis.fetch = originalFetch;
  for (const collection of ["tenants", "users", "tenant_users", "tenant_entitlements", "pipeline", "leads", "automations", "automatic_follow_up_policies"]) for (const row of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
  for (const userId of [uid, viewer]) await adminAuth.deleteUser(userId);
  await adminDb.terminate();
});
function request(body: unknown, credential = token) { return new Request("http://127.0.0.1/qa", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${credential}` }, body: JSON.stringify(body) }); }
async function reset() { await pipeline.set({ tenantId, stages: base }); }
function attempt(stages = base) { return { requestId: randomUUID(), stages, expectedStages: base }; }
const renamed = () => base.map(stage => ({ ...stage, label: `${stage.label} QA` }));

test("saving renamed sale results preserves stable IDs, order and terminal meaning", async () => {
  await reset(); const response = await POST(request(attempt(renamed())), context);
  assert.equal(response.status, 200, await response.clone().text()); const body = await response.json();
  assert.equal(body.stages[2].id, "ganho"); assert.equal(body.stages[2].isTerminal, true); assert.equal(body.stages[2].label, "Contrato assinado QA");
  const read = await GET(new Request("http://127.0.0.1/qa?view=stages", { headers: { authorization: `Bearer ${token}` } }), context);
  assert.deepEqual((await read.json()).stages, body.stages);
});
test("a company without a won stage can add its named result with the canonical sale identity", async () => {
  const current = base.filter(stage => stage.id !== "ganho").map((stage, position) => ({ ...stage, position }));
  await pipeline.set({ tenantId, stages: current });
  const response = await POST(request({ requestId: randomUUID(), expectedStages: current, stages: [...current, { id: "ganho", label: "Compra confirmada", position: 3, isTerminal: true }] }), context);
  assert.equal(response.status, 200, await response.clone().text()); const result = await response.json();
  assert.equal(result.stages[3].id, "ganho"); assert.equal(result.stages[3].label, "Compra confirmada"); assert.equal(result.stages[3].isTerminal, true);
});
test("an old editor cannot overwrite a newer funnel and keeps that version intact", async () => {
  await reset(); await pipeline.update({ stages: renamed() }); const before = await pipeline.get();
  const response = await POST(request(attempt()), context); assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_changed");
  assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!));
});
test("concurrent repeats produce one accepted change and one durable receipt", async () => {
  await reset(); const body = attempt(renamed()); const responses = await Promise.all([POST(request(body), context), POST(request(body), context)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  const payloads = await Promise.all(responses.map(response => response.json())); assert.deepEqual(payloads.map(body => body.replayed).sort(), [false, true]);
});
test("a lost acknowledgement is recovered without rewriting the pipeline", async () => {
  await reset(); const body = attempt(renamed()), original = adminDb.runTransaction; let lost = false;
  const fault = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    const result = await Reflect.apply(original, this, args);
    if (!lost && result && typeof result === "object" && "replayed" in result && result.replayed === false) { lost = true; throw new Error("QA_PIPELINE_ACK_LOST"); }
    return result;
  });
  try { assert.equal((await POST(request(body), context)).status, 500); } finally { fault.mock.restore(); }
  assert.equal(lost, true); const before = await pipeline.get(); const response = await POST(request(body), context);
  assert.equal(response.status, 200); assert.equal((await response.json()).replayed, true); assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!));
});
test("recovery after a later change returns current configuration without replaying the old edit", async () => {
  await reset(); const body = attempt(renamed()); assert.equal((await POST(request(body), context)).status, 200);
  await pipeline.update({ stages: base }); const before = await pipeline.get();
  const response = await POST(request(body), context); assert.equal(response.status, 200); const result = await response.json();
  assert.equal(result.isCurrent, false); assert.deepEqual(result.stages, base); assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!));
});
test("reusing an accepted request for another configuration is rejected", async () => {
  await reset(); const body = attempt(); assert.equal((await POST(request(body), context)).status, 200);
  const response = await POST(request({ ...body, stages: renamed() }), context); assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_attempt_mismatch");
});
for (const fields of [{ pipelineStage: "contato" }, { stage: "contato_iniciado" }, { pipelineStage: "contato_enviado", deletedAt: new Date() }, { pipelineStage: "Contato iniciado" }, { stage: "CONTATO ENVIADO" }]) {
  test(`removal protects occupied primary, legacy or archived opportunity: ${JSON.stringify(fields)}`, async () => {
    await reset(); const lead = adminDb.collection("leads").doc(`${tenantId}_${randomUUID()}`); await lead.set({ tenantId, ...fields });
    try { const response = await POST(request(attempt(base.filter(stage => stage.id !== "contato"))), context); assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_stage_in_use"); }
    finally { await lead.delete(); }
  });
}
test("an obsolete secondary stage does not incorrectly block removal", async () => {
  await reset(); const lead = adminDb.collection("leads").doc(`${tenantId}_${randomUUID()}`); await lead.set({ tenantId, pipelineStage: "entrada", stage: "contato" });
  try { assert.equal((await POST(request(attempt(base.filter(stage => stage.id !== "contato"))), context)).status, 200); } finally { await lead.delete(); }
});
test("changing the type of an occupied stage cannot silently close existing opportunities", async () => {
  await reset(); const lead = adminDb.collection("leads").doc(`${tenantId}_${randomUUID()}`); await lead.set({ tenantId, pipelineStage: "contato" }); const before = await lead.get();
  try {
    const response = await POST(request(attempt(base.map(stage => stage.id === "contato" ? { ...stage, isTerminal: true } : stage))), context);
    assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_stage_in_use"); assert.ok((await lead.get()).updateTime!.isEqual(before.updateTime!));
  } finally { await lead.delete(); }
});
test("an active stage automation must be updated or paused before removing its destination", async () => {
  await reset(); const rule = adminDb.collection("automations").doc(`${tenantId}_rule`); await rule.set({ tenantId, enabled: true, status: "active", actions: [{ type: "move_stage", stageId: "contato" }] });
  try {
    const body = attempt(base.filter(stage => stage.id !== "contato")); const response = await POST(request(body), context); assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_stage_automation");
    await rule.update({ enabled: false, status: "paused" }); assert.equal((await POST(request(body), context)).status, 200);
  } finally { await rule.delete(); }
});
test("automatic follow-up prevents closing or removing its active stage", async () => {
  await reset(); const policy = adminDb.collection("automatic_follow_up_policies").doc(tenantId); await policy.set({ tenantId, enabled: true, stageId: "contato" });
  try {
    const response = await POST(request(attempt(base.map(stage => stage.id === "contato" ? { ...stage, isTerminal: true } : stage))), context);
    assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_stage_follow_up");
  } finally { await policy.delete(); }
});
test("a viewer cannot save or replay an owner's accepted configuration", async () => {
  await reset(); const body = attempt(); assert.equal((await POST(request(body), context)).status, 200);
  assert.equal((await POST(request(body, viewerToken), context)).status, 403);
});
test("invalid stage type and missing expected configuration are rejected before a write", async () => {
  await reset(); const before = await pipeline.get();
  assert.equal((await POST(request({ requestId: randomUUID(), stages: base }), context)).status, 400);
  assert.equal((await POST(request({ ...attempt(), stages: base.map(stage => ({ ...stage, isTerminal: "false" })) }), context)).status, 400);
  assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!));
});

test("a revoked manager cannot commit after the initial route authorization", async () => {
  await reset(); const before = await pipeline.get(), original = adminDb.runTransaction; let revoked = false;
  const fault = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    if (!revoked) {
      revoked = true;
      await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).update({ role: "client_viewer" });
      await adminDb.collection("users").doc(uid).update({ role: "client_viewer" });
    }
    return Reflect.apply(original, this, args);
  });
  try { assert.equal((await POST(request(attempt(renamed())), context)).status, 403); assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!)); }
  finally {
    fault.mock.restore();
    await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).update({ role: "client_admin" });
    await adminDb.collection("users").doc(uid).update({ role: "client_admin" });
  }
});
test("confirmed recovery distinguishes a later invalid configuration from an unconfirmed save", async () => {
  await reset(); const body = attempt(renamed()); assert.equal((await POST(request(body), context)).status, 200);
  await pipeline.update({ stages: [] }); const before = await pipeline.get();
  try { const response = await POST(request(body), context); assert.equal(response.status, 409); assert.equal((await response.json()).code, "pipeline_current_unavailable"); assert.ok((await pipeline.get()).updateTime!.isEqual(before.updateTime!)); }
  finally { await reset(); }
});
test("legacy save callers retain their contract and still cannot remove occupied stages", async () => {
  await reset(); const response = await POST(request({ stages: renamed() }), context); assert.equal(response.status, 200); assert.ok(Array.isArray((await response.json()).stages));
});
test("recovering a confirmed save after pipeline removal does not recreate the deleted configuration", async () => {
  await reset(); const body = attempt(renamed()); assert.equal((await POST(request(body), context)).status, 200);
  await pipeline.delete(); const response = await POST(request(body), context);
  assert.equal(response.status, 200); assert.equal((await response.json()).isCurrent, false); assert.equal((await pipeline.get()).exists, false);
});
