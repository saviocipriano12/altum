import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const parsed = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
  assert.ok(["127.0.0.1", "localhost"].includes(parsed.hostname), "No external service in automation configuration QA");
  return originalFetch(url, options);
};
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST, GET } = await import("../app/api/tenant/[tenantId]/automations/route.ts");
const { PATCH } = await import("../app/api/tenant/[tenantId]/automations/[automationId]/route.ts");
const { saveAutomationConfiguration, automationConfigurationRevision } = await import("../lib/server/automation-configuration.ts");
const tenantId = `qa_auto_pipeline_${Date.now()}_${randomUUID().slice(0, 6)}`, uid = `${tenantId}_owner`;
let token: string;
const stages = [{ id: "entrada", label: "Contato recebido", position: 0 }, { id: "diagnostico", label: "Entender a operação", position: 1 }, { id: "contrato", label: "Contrato confirmado", position: 2, isTerminal: true }];
const pipeline = adminDb.collection("pipeline").doc(tenantId);
before(async () => {
  await adminAuth.createUser({ uid, email: `${uid}@qa.invalid`, password: "OnlyLocalQa2026!" });
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await adminDb.collection("users").doc(uid).set({ tenantId, status: "active", role: "client_admin" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, status: "active", role: "client_admin", capabilities: ["manage_automations"] });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, automation: true } });
  await pipeline.set({ tenantId, stages });
  const result = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${uid}@qa.invalid`, password: "OnlyLocalQa2026!", returnSecureToken: true }),
  });
  assert.equal(result.status, 200); token = (await result.json()).idToken;
});
after(async () => {
  globalThis.fetch = originalFetch;
  assert.ok(tenantId.startsWith("qa_auto_pipeline_"));
  for (const name of ["tenants", "users", "tenant_users", "tenant_entitlements", "pipeline", "automations"]) {
    for (const doc of (await adminDb.collection(name).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  }
  await adminAuth.deleteUser(uid); await adminDb.terminate();
});
const context = { params: Promise.resolve({ tenantId }) };
function request(body: unknown, method = "POST") { return new Request("http://127.0.0.1/qa", { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); }
const rule = (stageId: string, active = true) => ({ name: "Regra fictícia", trigger: "lead_stage_changed", enabled: active, status: active ? "active" : "paused", conditions: { stageIn: ["diagnostico", "etapa_historica"] }, actions: [{ type: "move_stage", stageId }] });
async function stored(name: string, active = false) { const ref = adminDb.collection("automations").doc(`${tenantId}_${name}`); await ref.set({ tenantId, ...rule("fase_removida", active) }); return ref; }

test("authenticated automation keeps custom stage IDs and historical filters", async () => {
  const result = await POST(request(rule("contrato")), context);
  assert.equal(result.status, 200, await result.clone().text());
  const ref = adminDb.collection("automations").doc((await result.json()).automationId);
  const data = (await ref.get()).data()!;
  assert.equal(data.actions[0].stageId, "contrato");
  assert.deepEqual(data.conditions.stageIn, ["diagnostico", "etapa_historica"]);
});
test("creating an active rule for an absent stage cannot leave a broken record", async () => {
  const before = (await adminDb.collection("automations").where("tenantId", "==", tenantId).get()).size;
  const result = await POST(request(rule("fase_removida")), context);
  assert.equal(result.status, 400); assert.equal((await result.json()).code, "invalid_pipeline_stage");
  assert.equal((await adminDb.collection("automations").where("tenantId", "==", tenantId).get()).size, before);
});
test("activation checks the persisted destination and preserves a paused invalid rule", async () => {
  const ref = await stored("activation"), before = await ref.get();
  const result = await PATCH(request({ enabled: true, status: "active" }, "PATCH"), { params: Promise.resolve({ tenantId, automationId: ref.id }) });
  assert.equal(result.status, 400); assert.equal((await result.json()).code, "invalid_pipeline_stage");
  assert.ok((await ref.get()).updateTime!.isEqual(before.updateTime!));
});
test("a broken active rule can be paused even when the pipeline configuration is invalid", async () => {
  const ref = await stored("pause", true); await pipeline.update({ stages: [] });
  try {
    const result = await PATCH(request({ enabled: false, status: "paused" }, "PATCH"), { params: Promise.resolve({ tenantId, automationId: ref.id }) });
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal((await ref.get()).get("enabled"), false);
    assert.equal((await ref.get()).get("actions")[0].stageId, "fase_removida");
  } finally { await pipeline.update({ stages }); }
});
test("independent task routines do not require reading a funnel they do not use", async () => {
  await pipeline.update({ stages: [] });
  try {
    const result = await POST(request({ ...rule("contrato"), conditions: {}, actions: [{ type: "create_task", title: "Conferir cliente fictício" }] }), context);
    assert.equal(result.status, 200, await result.clone().text());
  } finally { await pipeline.update({ stages }); }
});
test("a funnel changed after the preview is checked again by the authenticated save", async () => {
  await pipeline.update({ stages: stages.map(stage => stage.id === "contrato" ? { ...stage, id: "onboarding" } : stage) });
  try {
    const result = await POST(request(rule("contrato")), context);
    assert.equal(result.status, 400); assert.equal((await result.json()).code, "invalid_pipeline_stage");
  } finally { await pipeline.update({ stages }); }
});
test("an overlapping edit cannot overwrite a newer automation version", async () => {
  const ref = await stored("overlap"), old = await ref.get();
  await ref.update({ name: "Nome revisado por outra pessoa" }); const latest = await ref.get();
  await assert.rejects(saveAutomationConfiguration(ref, { tenantId, ...rule("contrato", false) }, old.updateTime!),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "automation_changed");
  assert.ok((await ref.get()).updateTime!.isEqual(latest.updateTime!));
});

test("the authenticated list carries the exact generation and revision shown in the editor", async () => {
  const ref = await stored("listed");
  const result = await GET(new Request("http://127.0.0.1/qa", { headers: { authorization: `Bearer ${token}` } }), context);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).items.find((row: { id: string }) => row.id === ref.id).revision, automationConfigurationRevision(await ref.get()));
});

test("repeated and concurrent creation requests produce one automation and one receipt", async () => {
  const body = { ...rule("contrato", false), requestId: randomUUID() };
  const results = await Promise.all([POST(request(body), context), POST(request(body), context)]);
  assert.ok(results.every(result => result.status === 200));
  const first = await results[0].json(), second = await results[1].json();
  assert.equal(first.automationId, second.automationId);
  assert.deepEqual([first.replayed, second.replayed].sort(), [false, true]);
  const receipt = await adminDb.collection("tenants").doc(tenantId).collection("automation_configuration_receipts").where("automationId", "==", first.automationId).get();
  assert.equal(receipt.size, 1);
  const again = await (await POST(request(body), context)).json();
  assert.equal(again.automationId, first.automationId); assert.equal(again.replayed, true); assert.equal(again.isCurrent, true);
  const reordered = await (await POST(request(Object.fromEntries(Object.entries(body).reverse())), context)).json();
  assert.equal(reordered.automationId, first.automationId); assert.equal(reordered.replayed, true);
});

test("reusing a creation request for different content cannot change or duplicate the accepted automation", async () => {
  const body = { ...rule("contrato", false), requestId: randomUUID() };
  const first = await (await POST(request(body), context)).json(), ref = adminDb.collection("automations").doc(first.automationId), before = await ref.get();
  const result = await POST(request({ ...body, name: "Outra intenção" }), context);
  assert.equal(result.status, 409); assert.equal((await result.json()).code, "automation_attempt_mismatch");
  assert.ok((await ref.get()).updateTime!.isEqual(before.updateTime!));
});

test("a lost acknowledgement is recovered from the committed receipt without another creation", async () => {
  const body = { ...rule("contrato", false), requestId: randomUUID() }, original = adminDb.runTransaction.bind(adminDb);
  let injected = false;
  const fault = mock.method(adminDb, "runTransaction", async (work: Parameters<typeof adminDb.runTransaction>[0]) => {
    const result = await original(work);
    if (!injected) { injected = true; throw new Error("QA_AUTOMATION_ACK_LOST"); }
    return result;
  });
  try { assert.equal((await POST(request(body), context)).status, 500); } finally { fault.mock.restore(); }
  const result = await POST(request(body), context); assert.equal(result.status, 200);
  const recovered = await result.json(); assert.equal(recovered.replayed, true); assert.equal(recovered.isCurrent, true);
});

test("a browser editing an earlier revision cannot replace the newer configuration", async () => {
  const ref = await stored("browser-conflict"), revision = automationConfigurationRevision(await ref.get());
  await ref.update({ name: "Edição de outro navegador" }); const latest = await ref.get();
  const result = await PATCH(request({ name: "Minha edição antiga", requestId: randomUUID(), expectedRevision: revision }, "PATCH"), { params: Promise.resolve({ tenantId, automationId: ref.id }) });
  assert.equal(result.status, 409); assert.equal((await result.json()).code, "automation_changed");
  assert.ok((await ref.get()).updateTime!.isEqual(latest.updateTime!));
});

test("replaying an accepted edit after a later change confirms its receipt but never reapplies it", async () => {
  const ref = await stored("edit-replay"), body = { name: "Primeira edição", requestId: randomUUID(), expectedRevision: automationConfigurationRevision(await ref.get()) };
  const route = { params: Promise.resolve({ tenantId, automationId: ref.id }) };
  assert.equal((await PATCH(request(body, "PATCH"), route)).status, 200);
  await ref.update({ name: "Edição posterior" }); const latest = await ref.get();
  const result = await PATCH(request(body, "PATCH"), route); assert.equal(result.status, 200);
  const payload = await result.json(); assert.equal(payload.replayed, true); assert.equal(payload.isCurrent, false);
  assert.ok((await ref.get()).updateTime!.isEqual(latest.updateTime!));
});

test("a recreated automation is not overwritten by the previous generation's browser edit", async () => {
  const ref = await stored("recreated"), revision = automationConfigurationRevision(await ref.get());
  await ref.delete(); await ref.set({ tenantId, ...rule("contrato", false), name: "Nova geração" }); const latest = await ref.get();
  const result = await PATCH(request({ name: "Edição antiga", requestId: randomUUID(), expectedRevision: revision }, "PATCH"), { params: Promise.resolve({ tenantId, automationId: ref.id }) });
  assert.equal(result.status, 409); assert.ok((await ref.get()).updateTime!.isEqual(latest.updateTime!));
});

test("recovering an accepted creation after its deletion never resurrects the automation", async () => {
  const body = { ...rule("contrato", false), requestId: randomUUID() };
  const first = await (await POST(request(body), context)).json(), ref = adminDb.collection("automations").doc(first.automationId);
  await ref.delete();
  const result = await POST(request(body), context); assert.equal(result.status, 200);
  const replay = await result.json(); assert.equal(replay.replayed, true); assert.equal(replay.isCurrent, false);
  assert.equal((await ref.get()).exists, false);
});
