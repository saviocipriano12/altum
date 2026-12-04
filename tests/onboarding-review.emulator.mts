import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adminAuth, adminDb } from "../app/lib/server/firebase-admin";
import { GET as getOnboarding, POST as saveOnboarding } from "../app/api/tenant/[tenantId]/onboarding/route";
import { POST as managePlan } from "../app/api/tenant/[tenantId]/onboarding/blueprint/route";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");

test("saving a draft preserves live data and applying requires the exact reviewed plan", async () => {
  const tenantId = `onboarding_review_${randomUUID()}`;
  const uid = `${tenantId}_admin`;
  const email = `${uid}@test.invalid`;
  const password = "Onboarding-Test-Only!3";
  const tenant = adminDb.collection("tenants").doc(tenantId);
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const user = adminDb.collection("users").doc(uid);
  const membership = adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`);
  const pipeline = adminDb.collection("pipeline").doc(tenantId);
  const manualStages = [{ id: "manual", label: "Minha etapa", order: 0 }];
  const draft = {
    company: { name: "Outro nome em rascunho", segment: "Serviços" },
    offer: { offeringType: "services", summary: "" },
    sales: { salesMotion: "appointment" },
  };
  const input = { ...draft, offer: { ...draft.offer, summary: "Consultas agendadas" } };
  const revised = { ...input, sales: { salesMotion: "direct_checkout" } };
  const scope = { params: Promise.resolve({ tenantId }) };

  try {
    await adminAuth.createUser({ uid, email, password, displayName: "Admin de teste", emailVerified: true });
    await Promise.all([
      tenant.set({ name: "Nome da empresa em uso", status: "active", billingStatus: "active", ownerId: uid }),
      settings.set({ tenantId, name: "Nome da empresa em uso", businessContext: { version: 1, source: "manual" } }),
      user.set({ name: "Admin de teste", email, status: "active", role: "client_admin" }),
      membership.set({ tenantId, userId: uid, status: "active", role: "client_admin", isDefault: true }),
      pipeline.set({ tenantId, customizationSource: "manual", stages: manualStages }),
    ]);
    const signedIn = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-only", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.ok(signedIn.ok);
    const { idToken } = await signedIn.json();
    const send = (data: unknown) => new Request(`http://127.0.0.1/api/tenant/${tenantId}/onboarding`, {
      method: "POST",
      headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    const saved = await saveOnboarding(send({ action: "save_draft", currentStep: 2, data: draft }), scope);
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal((await saved.json()).product.state.company.name, draft.company.name);
    const reopened = await getOnboarding(new Request(`http://127.0.0.1/api/tenant/${tenantId}/onboarding`, {
      headers: { Authorization: `Bearer ${idToken}` },
    }), scope);
    assert.equal(reopened.status, 200);
    const resumed = (await reopened.json()).product.state;
    assert.equal(resumed.company.name, draft.company.name);
    assert.equal(resumed.currentStep, 2);
    assert.equal(resumed.offer.summary, "");
    assert.equal((await settings.get()).get("onboarding.product.state.company.name"), draft.company.name);
    assert.equal((await settings.get()).get("businessContext.source"), "manual");
    assert.equal((await tenant.get()).get("name"), "Nome da empresa em uso");

    const unreviewed = await managePlan(send({ action: "apply", data: input }), scope);
    assert.equal(unreviewed.status, 409);
    const first = await (await managePlan(send({ action: "preview", data: input }), scope)).json();
    const changed = await managePlan(send({ action: "apply", data: revised, reviewedFingerprint: first.blueprint.fingerprint }), scope);
    assert.equal(changed.status, 409);
    const second = await (await managePlan(send({ action: "preview", data: revised }), scope)).json();
    const superseded = await managePlan(send({ action: "apply", data: input, reviewedFingerprint: first.blueprint.fingerprint }), scope);
    assert.equal(superseded.status, 409);
    assert.equal((await settings.get()).get("onboarding.product.status"), undefined);

    const applied = await managePlan(send({ action: "apply", data: revised, reviewedFingerprint: second.blueprint.fingerprint }), scope);
    assert.equal(applied.status, 200, await applied.clone().text());
    const result = (await applied.json()).applied;
    assert.equal(result.pipelineApplied, false);
    assert.equal(result.pipelinePreserved, true);
    assert.deepEqual((await pipeline.get()).get("stages"), manualStages);
    assert.equal((await settings.get()).get("onboarding.product.status"), "ready");
    assert.equal((await adminDb.collection("automations").where("tenantId", "==", tenantId).get()).size, result.automationsCreated);
    assert.equal((await adminDb.collection("kb_docs").where("tenantId", "==", tenantId).get()).size, result.knowledgeDocsCreated);
    const repeated = await managePlan(send({ action: "apply", data: revised, reviewedFingerprint: second.blueprint.fingerprint }), scope);
    assert.equal(repeated.status, 200);
    assert.deepEqual((await repeated.json()).applied, result);
    assert.equal((await adminDb.collection("audit_logs").where("tenantId", "==", tenantId).get()).size, 1);
  } finally {
    const generated = await Promise.all(["automations", "kb_docs", "audit_logs"].map((collection) => adminDb.collection(collection).where("tenantId", "==", tenantId).get()));
    await Promise.allSettled([
      ...generated.flatMap((snapshot) => snapshot.docs.map((doc) => doc.ref.delete())),
      ...[tenant, settings, user, membership, pipeline].map((doc) => doc.delete()),
      adminAuth.deleteUser(uid),
    ]);
  }
});
