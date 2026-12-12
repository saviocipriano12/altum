import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
assert.match(firestoreHost, /^127\.0\.0\.1:\d+$/);
assert.match(authHost, /^127\.0\.0\.1:\d+$/);
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: firestoreHost, FIREBASE_AUTH_EMULATOR_HOST: authHost,
  FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { GET, PATCH } = await import("../app/api/tenant/[tenantId]/leads/[leadId]/whatsapp-permission/route.ts");
const { enqueueOutboundCampaign, previewOutboundCampaign } = await import("../lib/server/outbound-campaigns.ts");
const { hasWhatsAppOptOut } = await import("../lib/server/whatsapp-compliance.ts");
const { appendCampaignPhoneOptOut, getCampaignPhonePreference, hasCampaignPhoneOptOut } = await import("../lib/server/whatsapp-campaign-opt-out.ts");
const tenantId = "qa_crm_permission_" + randomUUID().replaceAll("-", "");
const phone = "5511955554101";
const first = tenantId + "_first", alias = tenantId + "_alias", campaignId = tenantId + "_campaign";
const records: FirebaseFirestore.DocumentReference[] = [];
const users: string[] = [];
let owner: string, agent: string, viewer: string, another: string;

async function set(collection: string, id: string, data: Record<string, unknown>) {
  const ref = adminDb.collection(collection).doc(id);
  records.push(ref);
  await ref.set(data);
  return ref;
}

async function session(key: string, role: string) {
  const uid = tenantId + "_" + key, email = uid + "@demo.invalid", password = randomUUID() + "Aa!";
  await adminAuth.createUser({ uid, email, password, displayName: "Equipe de teste", emailVerified: true });
  users.push(uid);
  await Promise.all([
    set("users", uid, { uid, role, status: "active", email, name: "Equipe de teste" }),
    set("tenant_users", tenantId + "_" + uid, { tenantId, userId: uid, role, status: "active" }),
  ]);
  const login = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(login.status, 200);
  return (await login.json()).idToken as string;
}

async function permission(id: string, token?: string, body?: object) {
  const request = new Request(`http://127.0.0.1/api/tenant/${tenantId}/leads/${id}/whatsapp-permission`, {
    method: body ? "PATCH" : "GET",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const context = { params: Promise.resolve({ tenantId, leadId: id }) };
  const response = await (body ? PATCH : GET)(request, context);
  return { status: response.status, data: await response.json() };
}

before(async () => {
  await set("tenants", tenantId, { tenantId, name: "Empresa fictícia", status: "active", billingStatus: "active" });
  [owner, agent, viewer, another] = await Promise.all([
    session("owner", "client_owner"), session("agent", "client_agent"),
    session("viewer", "client_viewer"), session("other", "client_agent"),
  ]);
  await Promise.all([
    set("leads", first, { tenantId, telefone: "+55 (11) 95555-4101", assignedTo: tenantId + "_agent", pipelineStage: "proposta" }),
    set("leads", alias, { tenantId, telefone: phone, assignedTo: tenantId + "_viewer", pipelineStage: "outro" }),
    set("outbound_campaigns", campaignId, { tenantId, name: "Campanha fictícia", status: "draft", channelId: "qa", messageTemplate: "Mensagem fictícia.", filters: { stageIds: ["proposta"] } }),
  ]);
});

after(async () => {
  for (const collection of ["lead_events", "whatsapp_campaign_opt_outs_internal", "outbound_campaign_runs", "outbound_campaign_jobs"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    records.push(...rows.docs.map(row => row.ref));
  }
  await Promise.allSettled([...records.map(ref => ref.delete()), ...users.map(uid => adminAuth.deleteUser(uid))]);
  await adminDb.terminate();
});

test("o aceite registrado na ficha entra na campanha e a recusa em outro cadastro prevalece", async () => {
  const grant = { decision: "allowed", phone, source: "whatsapp" };
  assert.equal((await permission(first)).status, 401);
  assert.equal((await permission(first, another)).status, 403);
  assert.equal((await permission(first, another, grant)).status, 403);
  assert.equal((await permission(alias, viewer)).data.status, "unrecorded");
  assert.equal((await permission(alias, viewer, grant)).status, 403);
  assert.equal((await permission(first, agent, { decision: "allowed", phone })).data.code, "missing_evidence");
  assert.equal((await permission(first, agent, { ...grant, phone: "5511955554999" })).data.code, "phone_changed");
  assert.equal((await previewOutboundCampaign({ tenantId, campaignId })).summary.estimatedSend, 0);

  const concurrent = await Promise.all([permission(first, agent, grant), permission(first, agent, grant)]);
  assert.ok(concurrent.every(result => result.status === 200 && result.data.status === "allowed" &&
    result.data.acceptanceOrigin === "whatsapp"));
  const firstReview = await previewOutboundCampaign({ tenantId, campaignId });
  assert.equal(firstReview.summary.estimatedSend, 1);
  const original = await adminDb.collection("leads").doc(first).get();
  assert.equal(original.get("whatsappCampaignConsent.evidence"), "whatsapp");
  assert.equal(original.get("whatsappCampaignConsent.recordedBy"), tenantId + "_agent");

  assert.equal((await permission(alias, owner, { decision: "blocked", phone })).data.status, "blocked");
  const afterManualRefusal = await permission(first, agent);
  assert.equal(afterManualRefusal.data.status, "blocked");
  assert.equal(afterManualRefusal.data.blockOrigin, "crm");
  assert.equal((await permission(first, agent, grant)).data.code, "phone_blocked");
  assert.equal((await previewOutboundCampaign({ tenantId, campaignId })).summary.blockedByConsent, 1);
  assert.equal(await hasCampaignPhoneOptOut(tenantId + "_foreign", phone), false);
  assert.equal(hasWhatsAppOptOut((await adminDb.collection("leads").doc(alias).get()).data()!), false);

  const events = await adminDb.collection("lead_events").where("tenantId", "==", tenantId).get();
  assert.equal(events.size, 2);
  assert.ok(events.docs.every(event => event.get("type") === "whatsapp_campaign_permission"));

  const blocked = await permission(first, agent);
  const reauthorize = { decision: "reauthorized", phone, source: "form", refusalId: blocked.data.manualRefusalId };
  assert.equal(typeof reauthorize.refusalId, "string");
  assert.equal((await permission(first, agent, reauthorize)).data.code, "confirmation_required");
  assert.equal((await permission(first, another, { ...reauthorize, confirmedAfterRefusal: true })).status, 403);
  assert.equal((await permission(first, agent, { ...reauthorize, confirmedAfterRefusal: true, refusalId: "old" })).status, 409);
  const restored = { ...reauthorize, confirmedAfterRefusal: true };
  const repeated = await Promise.all([permission(first, agent, restored), permission(first, agent, restored)]);
  assert.ok(repeated.every(result => result.status === 200 && result.data.status === "allowed" && result.data.acceptanceOrigin === "form"));
  assert.equal((await permission(first, agent)).data.acceptanceOrigin, "form");
  const preference = await getCampaignPhonePreference(tenantId, phone);
  assert.equal(preference.blocked, false);
  assert.ok(preference.reauthorizationId);
  const audit = await adminDb.collection("lead_events").doc(preference.reauthorizationId).get();
  assert.equal(audit.get("replacesRefusalId"), reauthorize.refusalId);
  assert.equal((await adminDb.collection("lead_events").where("tenantId", "==", tenantId).get()).size, 3);
  const newReview = await previewOutboundCampaign({ tenantId, campaignId });
  assert.equal(newReview.summary.estimatedSend, 1);
  assert.notEqual(newReview.reviewToken, firstReview.reviewToken);
  const enqueue = { tenantId, campaignId, actor: { id: tenantId + "_agent", name: "Pessoa de teste" }, scheduledAt: new Date(Date.now() + 3600000) };
  await assert.rejects(enqueueOutboundCampaign({ ...enqueue, clientRequestId: "qa-old-preview", reviewToken: firstReview.reviewToken }), { code: "CAMPAIGN_REVIEW_CHANGED" });
  const approved = await enqueueOutboundCampaign({ ...enqueue, clientRequestId: "qa-new-preview", reviewToken: newReview.reviewToken });
  const plan = (await adminDb.collection("outbound_campaign_runs").doc(approved.runId).get()).get("admissionPlan");
  assert.equal(plan.recipientReauthorizations[first], preference.reauthorizationId);

  for (const source of ["crm_import", "whatsapp_keyword"] as const) {
    const refusal = adminDb.batch();
    appendCampaignPhoneOptOut(refusal, { tenantId, phone, source, sourceId: reauthorize.refusalId });
    await refusal.commit();
    const afterRefusal = await permission(first, agent);
    assert.equal(afterRefusal.data.status, "blocked");
    assert.equal(afterRefusal.data.blockOrigin, source === "crm_import" ? "import" : "whatsapp");
    assert.equal(afterRefusal.data.manualRefusalId, undefined);
    assert.equal((await permission(first, agent, restored)).status, 409);
    assert.equal(await hasCampaignPhoneOptOut(tenantId, phone), true);
  }
});

test("a ficha distingue aceite importado e restrição geral de contato sem liberar o número", async () => {
  const importedPhone = "5511955554102";
  const leadId = tenantId + "_import_origin";
  const lead = await set("leads", leadId, {
    tenantId, telefone: importedPhone, assignedTo: tenantId + "_agent",
    whatsappCampaignConsent: { allowed: true, phone: importedPhone, source: "crm_import" },
  });
  const allowed = await permission(leadId, agent);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.acceptanceOrigin, "import");

  await lead.update({ doNotContact: true });
  const contactBlocked = await permission(leadId, agent);
  assert.equal(contactBlocked.data.status, "blocked");
  assert.equal(contactBlocked.data.blockOrigin, "contact");
  assert.equal(contactBlocked.data.manualRefusalId, undefined);
  assert.equal(contactBlocked.data.acceptanceOrigin, undefined);
  assert.equal((await permission(leadId, agent, { decision: "allowed", phone: importedPhone, source: "whatsapp" })).status, 409);
});

test("uma ficha excluída fica indisponível e o formulário antigo não altera a preferência do número", async () => {
  const stalePhone = "5511955554103";
  const leadId = tenantId + "_deleted";
  await set("leads", leadId, {
    tenantId, telefone: stalePhone, assignedTo: tenantId + "_agent", deletedAt: new Date(),
  });
  assert.equal((await permission(leadId, agent)).status, 404);
  assert.equal((await permission(leadId, agent, { decision: "blocked", phone: stalePhone })).status, 404);
  assert.equal(await hasCampaignPhoneOptOut(tenantId, stalePhone), false);
});
