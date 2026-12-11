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
  const pendingChannel = adminDb.collection("tenant_channels").doc(`${tenantId}_pending`);
  const pausedChannel = adminDb.collection("tenant_channels").doc(`${tenantId}_paused`);
  const readyChannel = adminDb.collection("tenant_channels").doc(`${tenantId}_ready`);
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
      pendingChannel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
        connectionStatus: "connected", phoneNumberId: "1110", accessToken: "fixture-send-only" }),
      pausedChannel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active", distributionEnabled: false,
        connectionStatus: "ready", phoneNumberId: "1111", accessToken: "fixture-token", verifyToken: "fixture-verify", appSecret: "fixture-secret" }),
      readyChannel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
        phoneNumberId: "1112", accessToken: "fixture-token", verifyToken: "fixture-verify", appSecret: "fixture-secret" }),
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
    const { product: reopenedProduct, summary } = await reopened.json();
    const resumed = reopenedProduct.state;
    assert.equal(resumed.company.name, draft.company.name);
    assert.equal(resumed.currentStep, 2);
    assert.equal(resumed.offer.summary, "");
    assert.equal((await settings.get()).get("onboarding.product.state.company.name"), draft.company.name);
    assert.equal((await settings.get()).get("businessContext.source"), "manual");
    assert.equal((await tenant.get()).get("name"), "Nome da empresa em uso");
    const compact = await getOnboarding(new Request(`http://127.0.0.1/api/tenant/${tenantId}/onboarding?view=setup`, {
      headers: { Authorization: `Bearer ${idToken}` },
    }), scope);
    const compactPayload = await compact.json();
    assert.equal(compact.status, 200);
    assert.equal(compactPayload.onboarding, undefined);
    assert.equal(compactPayload.product.revision, reopenedProduct.revision);
    assert.equal(summary.operationalChannels, 1);
    assert.deepEqual(
      Object.fromEntries(compactPayload.product.channels.map(({ id, readyForMessaging }: { id: string; readyForMessaging: boolean }) => [id, readyForMessaging])),
      { [pendingChannel.id]: false, [pausedChannel.id]: false, [readyChannel.id]: true },
    );
    assert.doesNotMatch(JSON.stringify(compactPayload.product.channels), /fixture-token|fixture-verify|fixture-secret/);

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

    const edited = { ...revised, currentStep: 6, company: { ...revised.company, website: "https://new.example" } };
    const stored = await (await saveOnboarding(send({
      action: "save_draft", currentStep: 6, data: edited, expectedRevision: reopenedProduct.revision,
    }), scope)).json();
    assert.equal(stored.product.hasPendingDraft, true);
    assert.equal((await tenant.get()).get("name"), "Nome da empresa em uso");
    const preview = await (await managePlan(send({
      action: "preview", onboarding: true, data: edited, expectedRevision: stored.product.revision,
    }), scope)).json();
    assert.equal(preview.draftRevision, stored.product.revision);

    const anotherTab = { ...edited, company: { ...edited.company, website: "https://revised.example" } };
    const savedElsewhere = await (await saveOnboarding(send({
      action: "save_draft", currentStep: 6, data: anotherTab, expectedRevision: preview.draftRevision,
    }), scope)).json();
    assert.notEqual(savedElsewhere.product.revision, preview.draftRevision);
    const staleSave = await saveOnboarding(send({
      action: "save_draft", currentStep: 1, data: edited, expectedRevision: preview.draftRevision,
    }), scope);
    assert.equal(staleSave.status, 409);
    assert.equal((await staleSave.json()).code, "draft_changed");
    const outdatedApply = await managePlan(send({
      action: "apply", onboarding: true, data: edited, reviewedFingerprint: preview.blueprint.fingerprint, reviewedRevision: preview.draftRevision,
    }), scope);
    assert.equal(outdatedApply.status, 409);
    assert.equal((await tenant.get()).get("website"), undefined);

    const latest = await (await managePlan(send({
      action: "preview", onboarding: true, data: anotherTab, expectedRevision: savedElsewhere.product.revision,
    }), scope)).json();
    assert.equal(latest.blueprint.fingerprint, preview.blueprint.fingerprint, "website is a reviewable answer even when the suggested plan is unchanged");
    const applyBody = { action: "apply", onboarding: true, data: anotherTab, reviewedFingerprint: latest.blueprint.fingerprint, reviewedRevision: latest.draftRevision };
    const applications = await Promise.all([managePlan(send(applyBody), scope), managePlan(send(applyBody), scope)]);
    assert.deepEqual(applications.map(response => response.status), [200, 200]);
    const outcomes = await Promise.all(applications.map(response => response.json()));
    assert.deepEqual(outcomes[0], outcomes[1]);
    assert.equal(outcomes[0].applied.pipelinePreserved, true);
    assert.deepEqual((await pipeline.get()).get("stages"), manualStages);
    assert.equal((await tenant.get()).get("website"), "https://revised.example");
    assert.equal((await settings.get()).get("onboarding.product.hasPendingDraft"), false);
    assert.equal((await adminDb.collection("audit_logs").where("tenantId", "==", tenantId).get()).size, 2);
  } finally {
    const generated = await Promise.all(["automations", "kb_docs", "audit_logs"].map((collection) => adminDb.collection(collection).where("tenantId", "==", tenantId).get()));
    await Promise.allSettled([
      ...generated.flatMap((snapshot) => snapshot.docs.map((doc) => doc.ref.delete())),
      ...[tenant, settings, user, membership, pipeline, pendingChannel, pausedChannel, readyChannel].map((doc) => doc.delete()),
      adminAuth.deleteUser(uid),
    ]);
  }
});
