import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { POST } = await import("../app/api/tenant/[tenantId]/leads/route.ts");
const { processPendingAutomationActions } = await import("../lib/server/automations.ts");
const tenantId = `qa_manual_creation_${randomUUID()}`, uid = `${tenantId}_seller`;
let token: string;
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const target = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
  assert.ok(["127.0.0.1", "localhost"].includes(target.hostname), "External transport forbidden in manual creation QA");
  return originalFetch(url, init);
};
before(async () => {
  await adminAuth.createUser({ uid, email: `${uid}@qa.invalid`, password: "QaManualCreation2026!" });
  await adminDb.collection("users").doc(uid).set({ tenantId, role: "client_agent", status: "active", name: "Vendedor ficticio Shopify" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, role: "client_agent", status: "active", capabilities: ["edit_leads"] });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, automation: true }, limits: {} });
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, name: "Empresa fictícia", status: "active" });
  await adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: [{ id: "entrada", label: "Entrada" }, { id: "escolha", label: "Escolhendo" }, { id: "concluido", label: "Concluido", isTerminal: true }] });
  await adminDb.collection("automations").doc(`${tenantId}_auto`).set({ tenantId, name: "Recepcao manual ficticia", enabled: true, status: "active", trigger: "lead_created", conditions: {}, actions: [{ type: "create_task", title: "Acompanhar escolha ficticia" }] });
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${uid}@qa.invalid`, password: "QaManualCreation2026!", returnSecureToken: true }), signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200); token = (await response.json()).idToken;
});
after(async () => {
  globalThis.fetch = originalFetch;
  for (const collection of ["leads", "jobs", "lead_tasks", "lead_notes", "automations", "pipeline", "tenants", "tenant_users", "users", "tenant_entitlements", "contacts", "contact_identity_aliases", "tenant_usage_monthly", "audit_logs", "ai_logs"]) {
    for (const row of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(row.ref);
  }
  await adminAuth.deleteUser(uid); await adminDb.terminate();
});
function request(email: string, telefone = "") {
  return new Request("http://127.0.0.1/qa", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ nome: "Cliente ficticio da loja", email, telefone }),
  });
}
async function interruptedCreation() {
  const email = `${randomUUID()}@qa.invalid`, original = adminDb.runTransaction;
  let interrupted = false;
  const hook = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    const result = await Reflect.apply(original, this, args);
    if (!interrupted && result && typeof result === "object" && "record" in result && (result.record as { sourceType?: string })?.sourceType === "manual") { interrupted = true; throw new Error("QA_MANUAL_CREATION_ACK_LOST"); }
    return result;
  });
  try { assert.equal((await POST(request(email), { params: Promise.resolve({ tenantId }) })).status, 500); }
  finally { hook.mock.restore(); }
  assert.equal(interrupted, true);
  const leads = await adminDb.collection("leads").where("tenantId", "==", tenantId).where("email", "==", email).get();
  assert.equal(leads.size, 1);
  return { email, lead: leads.docs[0].ref };
}
test("authenticated manual creation survives lost commit acknowledgement and duplicate request without losing its automation", async () => {
  const { email, lead } = await interruptedCreation();
  assert.equal((await POST(request(email), { params: Promise.resolve({ tenantId }) })).status, 409);
  await processPendingAutomationActions({ tenantId });
  const tasks = () => adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", lead.id).where("source", "==", "tenant_automation").get();
  assert.equal((await tasks()).size, 1);
  await processPendingAutomationActions({ tenantId }); assert.equal((await tasks()).size, 1);
});

async function rootFor(leadId: string) {
  const roots = await adminDb.collection('jobs').where('tenantId', '==', tenantId).where('leadId', '==', leadId).where('type', '==', 'crm_lead_created_occurrence').get();
  assert.equal(roots.size, 1); return roots.docs[0].ref;
}

test("simultaneous CRM saves for the same email create one contact and one automatic task", async () => {
  const email = `${randomUUID()}@qa.invalid`;
  const context = { params: Promise.resolve({ tenantId }) };
  const member = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  await member.update({ capabilities: ["edit_leads", "manage_pipeline"] });
  const saves = await Promise.all(Array.from({ length: 4 }, (_, index) => POST(request(index % 2 ? email.toUpperCase() : email), context)))
    .finally(() => member.update({ capabilities: ["edit_leads"] }));
  assert.deepEqual(saves.map(response => response.status).sort(), [201, 409, 409, 409]);
  const [created] = saves.filter(response => response.status === 201);
  const { leadId } = await created.json();
  for (const response of saves.filter(item => item.status === 409)) {
    assert.equal((await response.json()).leadId, leadId);
  }
  const rows = await adminDb.collection("leads").where("tenantId", "==", tenantId).where("email", "==", email).get();
  assert.deepEqual(rows.docs.map(row => row.id), [leadId]);
  const tasks = await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId).get();
  assert.equal(tasks.size, 1);
  await rows.docs[0].ref.update({ assignedTo: `${uid}_other` });
  const restricted = await POST(request(email), context);
  assert.equal(restricted.status, 409);
  assert.equal((await restricted.json()).leadId, undefined);
});

test("manual creation recognizes a legacy local phone and keeps an international number distinct", async () => {
  const context = { params: Promise.resolve({ tenantId }) };
  const legacy = adminDb.collection("leads").doc();
  await legacy.set({ tenantId, nome: "Contato antigo fictício", telefone: "(11) 99999-0000", assignedTo: uid });

  const samePhone = await POST(request("", "+55 11 99999 0000"), context);
  assert.equal(samePhone.status, 409);
  assert.equal((await samePhone.json()).leadId, legacy.id);

  const international = await POST(request("", "+1 199 999 0000"), context);
  assert.equal(international.status, 201);
  assert.equal((await international.json()).item.telefone, "11999990000");
});

test("two distinct CRM saves cannot consume the final contact slot twice", async () => {
  const context = { params: Promise.resolve({ tenantId }) };
  const leads = adminDb.collection("leads").where("tenantId", "==", tenantId);
  const initialSize = (await leads.count().get()).data().count;
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  await entitlements.update({ "limits.contacts": initialSize + 1 });
  try {
    const saves = await Promise.all(Array.from({ length: 2 }, () => POST(request(`${randomUUID()}@qa.invalid`), context)));
    assert.deepEqual(saves.map(response => response.status).sort(), [201, 409]);
    assert.equal((await saves.find(response => response.status === 409)!.json()).code, "tenant_limit_exceeded");
    assert.equal((await leads.count().get()).data().count, initialSize + 1);
  } finally {
    await entitlements.update({ limits: {} });
  }
});

test('normal authenticated support creation preserves unassigned contact and one automation receipt', async () => {
  const response = await POST(request(`${randomUUID()}@qa.invalid`), { params: Promise.resolve({ tenantId }) });
  assert.equal(response.status, 201, await response.clone().text());
  const body = await response.json(), lead = (await adminDb.collection('leads').doc(body.leadId).get()).data()!;
  assert.equal(lead.ownerId, null);
  const root = await rootFor(body.leadId), row = (await root.get()).data()!;
  assert.equal(row.status, 'done'); assert.equal(row.creationAuthority, 'tenant_actor'); assert.equal(row.actorId, uid);
  const tasks = await adminDb.collection('lead_tasks').where('tenantId', '==', tenantId).where('leadId', '==', body.leadId).get();
  assert.equal(tasks.size, 1); assert.equal(tasks.docs[0].data().stageSourceId, root.id);
  assert.equal((await adminDb.collection('jobs').doc(tasks.docs[0].data().automationEffectId).get()).data()?.status, 'done');
});

test("a CRM customer can be created with automations disabled, without a retroactive task", async () => {
  const entitlements = adminDb.collection("tenant_entitlements").doc(tenantId);
  await entitlements.update({ "modules.automation": false });
  let leadId: string;
  try {
    const response = await POST(request(`${randomUUID()}@qa.invalid`), { params: Promise.resolve({ tenantId }) });
    assert.equal(response.status, 201, await response.clone().text());
    leadId = (await response.json()).leadId;
    const taskQuery = adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId);
    assert.equal((await taskQuery.get()).size, 0);
  } finally {
    await entitlements.update({ "modules.automation": true });
  }

  await processPendingAutomationActions({ tenantId });
  const persisted = await adminDb.collection("leads").doc(leadId).get();
  assert.equal(persisted.get("tenantId"), tenantId);
  const tasks = await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", leadId).get();
  assert.equal(tasks.size, 0);
});

for (const revocation of ['capability', 'membership', 'actor', 'assignment', 'event_actor', 'authority_downgrade', 'module'] as const) {
  test(`pending manual creation revalidates ${revocation} without changing the customer`, async () => {
    const member = adminDb.collection('tenant_users').doc(`${tenantId}_${uid}`), user = adminDb.collection('users').doc(uid);
    await member.update({ capabilities: ['edit_leads', 'manage_pipeline'], status: 'active' });
    const { lead } = await interruptedCreation(), root = await rootFor(lead.id), row = (await root.get()).data()!;
    const event = lead.collection('events').doc(row.sourceEventId);
    if (revocation === 'capability') await member.update({ capabilities: ['manage_pipeline'] });
    if (revocation === 'membership') await member.update({ status: 'blocked' });
    if (revocation === 'actor') await user.update({ status: 'blocked' });
    if (revocation === 'assignment') await lead.update({ assignedTo: `${uid}_other`, ownerId: `${uid}_other`, ownerUserId: `${uid}_other` });
    if (revocation === 'event_actor') await event.update({ actorId: `${uid}_other` });
    if (revocation === 'authority_downgrade') { await root.update({ creationAuthority: 'service' }); await event.update({ creationAuthority: 'service' }); }
    if (revocation === 'module') await adminDb.collection('tenant_entitlements').doc(tenantId).update({ 'modules.crm': false, 'modules.automation': false });
    const before = await lead.get();
    try {
      await processPendingAutomationActions({ tenantId });
      assert.equal((await root.get()).data()?.status, 'reconciliation_required');
      assert.equal((await adminDb.collection('lead_tasks').where('tenantId', '==', tenantId).where('leadId', '==', lead.id).get()).size, 0);
      assert.ok((await lead.get()).updateTime!.isEqual(before.updateTime!));
    } finally {
      await member.update({ capabilities: ['edit_leads'], status: 'active' }); await user.update({ status: 'active' });
      await adminDb.collection('tenant_entitlements').doc(tenantId).update({ 'modules.crm': true, 'modules.automation': true });
    }
  });
}

test('occurrence write failure rolls back manual customer and audit atomically', async () => {
  const email = `${randomUUID()}@qa.invalid`, { Transaction } = await import('firebase-admin/firestore'), original = Transaction.prototype.create;
  const hook = mock.method(Transaction.prototype, 'create', function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if ((args[1] as FirebaseFirestore.DocumentData).type === 'crm_lead_created_occurrence') throw new Error('QA_MANUAL_CREATION_ROOT_UNAVAILABLE');
    return Reflect.apply(original, this, args);
  });
  const before = await adminDb.collection('audit_logs').where('tenantId', '==', tenantId).get();
  try { assert.equal((await POST(request(email), { params: Promise.resolve({ tenantId }) })).status, 500); }
  finally { hook.mock.restore(); }
  assert.equal((await adminDb.collection('leads').where('tenantId', '==', tenantId).where('email', '==', email).get()).size, 0);
  assert.equal((await adminDb.collection('audit_logs').where('tenantId', '==', tenantId).get()).size, before.size);
});


test("lookups read one matching record after indexing a large portfolio and still catch old contacts before migration", async () => {
  const { Transaction } = await import("firebase-admin/firestore");
  const { backfillCrmContactLookupPage, crmContactLookupMatches } = await import("../lib/server/crm/contact-lookup.ts");
  const { PATCH } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/route.ts");
  const existingEmail = `antigo-${randomUUID()}@qa.invalid`;
  const newEmail = `atual-${randomUUID()}@qa.invalid`;
  const phone = "+55 31 99999-8888";
  const tenantLeads = adminDb.collection("leads");
  const old = tenantLeads.doc();
  const batch = adminDb.batch();
  const originalUpdatedAt = new Date("2025-01-02T03:00:00Z");
  batch.create(old, { tenantId, email: " " + existingEmail.toUpperCase() + " ", telefone: "(31) 99999-8888",
    assignedTo: uid, nome: "Cadastro anterior", updatedAt: originalUpdatedAt });
  const filler = Array.from({ length: 235 }, () => tenantLeads.doc());
  filler.forEach((ref, index) => {
    batch.create(ref, { tenantId, nome: "Contato de volume " + index, email: `volume-${index}@qa.invalid` });
  });
  await batch.commit();
  const context = { params: Promise.resolve({ tenantId }) };

  const original = Transaction.prototype.get;
  const leadQuerySizes: number[] = [];
  const hook = mock.method(Transaction.prototype, "get", async function(this: FirebaseFirestore.Transaction, query: unknown) {
    const result = await Reflect.apply(original, this, [query]);
    if (result?.docs?.[0]?.ref.parent.id === "leads") leadQuerySizes.push(result.size);
    return result;
  });
  try {
    const oldMatch = await POST(request(existingEmail), context);
    assert.equal(oldMatch.status, 409);
    assert.equal((await oldMatch.json()).leadId, old.id);
    assert.ok(Math.max(...leadQuerySizes) >= 236);
    const dryRun = await backfillCrmContactLookupPage(tenantId, undefined, false);
    assert.equal(dryRun.inspected, 150);
    assert.equal((await old.get()).get("crmContactLookupScope"), undefined);

    let cursor: string | undefined;
    let indexed = 0;
    do {
      const page = await backfillCrmContactLookupPage(tenantId, cursor, true);
      indexed += page.pending;
      cursor = page.nextCursor;
    } while (cursor);
    assert.ok(indexed >= 236);
    assert.equal(crmContactLookupMatches((await old.get()).data()!), true);
    assert.equal((await old.get()).get("updatedAt").toDate().toISOString(), originalUpdatedAt.toISOString());
    assert.equal((await backfillCrmContactLookupPage(tenantId, undefined, false)).pending, 0);

    leadQuerySizes.length = 0;
    const indexedMatch = await POST(request("", phone), context);
    assert.equal(indexedMatch.status, 409);
    assert.equal((await indexedMatch.json()).leadId, old.id);
    assert.deepEqual(leadQuerySizes, [1]);

    const edit = new Request("http://127.0.0.1/qa", {
      method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ email: newEmail }),
    });
    const [creation, change] = await Promise.all([
      POST(request(newEmail), context),
      PATCH(edit, { params: Promise.resolve({ tenantId, leadId: old.id }) }),
    ]);
    const conflict = [creation, change].find(item => item.status === 409);
    assert.ok(conflict);
    assert.ok(creation.status === 201 || change.status === 200, `Unexpected statuses ${creation.status}, ${change.status}`);
    assert.equal((await tenantLeads.where("tenantId", "==", tenantId).where("email", "==", newEmail).count().get()).data().count, 1);

    // An old writer that does not maintain the index must trigger the fallback.
    const raw = tenantLeads.doc();
    await raw.create({ tenantId, nome: "Outro legado", telefone: "(81) 99999-7777", assignedTo: uid });
    const rawMatch = await POST(request("", "+55 81 99999-7777"), context);
    assert.equal(rawMatch.status, 409);
    assert.equal((await rawMatch.json()).leadId, raw.id);
  } finally {
    hook.mock.restore();
    const cleanup = adminDb.batch();
    filler.forEach(ref => cleanup.delete(ref));
    await cleanup.commit();
  }
});
