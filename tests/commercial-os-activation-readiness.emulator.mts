import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { persistWhatsAppChannelHealth, whatsappChannelFromSnapshot } from "@/app/lib/server/whatsapp-channel";
import { completeEvolutionWebhookBinding, prepareEvolutionWebhookBinding } from "@/lib/server/messaging/evolution-webhook-binding";
import { adminAuth, adminDb } from "@/app/lib/server/firebase-admin";
import { GET as getSuspension, POST as postSuspension } from "@/app/api/tenant/[tenantId]/commercial-operations/suspension/route";
import { POST as postResumption } from "@/app/api/tenant/[tenantId]/commercial-operations/resumption/route";
import { certifyAndEnableCommercialOs, commercialOsActivationRefs, commercialOsOutboundJobCertificate, evaluateCommercialOsActivation,
  hasCertifiedCommercialOsExecution, suspendCommercialOsExecution } from "@/lib/server/commercial-os/activation-readiness";
import { reviewCommercialAction } from "@/lib/server/commercial-os/action-approval";
import { claimCommercialAction, proposeCommercialAction, recordCommercialActionReceipt } from "@/lib/server/commercial-os/action-store";
import { recordRoutedCommercialEvent } from "@/lib/server/commercial-os/case-routing";
import { transferCommercialCase } from "@/lib/server/commercial-os/case-store";
import { claimCommercialCaseWork, finishCommercialCaseWork } from "@/lib/server/commercial-os/case-work-queue";
import { getCommercialOperationInbox } from "@/lib/server/commercial-os/operation-inbox";
import { runProposalDeliveryJob } from "@/lib/server/commercial-os/proposal-delivery-job";
import { activateOperatingPlanVersion, createOperatingPlanVersion }
  from "@/lib/server/commercial-os/operating-plan";

const suffix = randomUUID().slice(0, 8);

test("readiness reports every missing operating boundary instead of enabling a partial tenant", () => {
  const report = evaluateCommercialOsActivation({ tenantId: "missing", plan: null, planRevision: null,
    users: [], channels: [], knowledge: new Map(), commerceConnections: [],
    runtime: { executionGate: false, modelAvailable: false } });
  assert.equal(report.ready, false);
  assert.deepEqual(new Set(report.blockers.map((item) => item.code)), new Set([
    "runtime_disabled", "model_unavailable", "plan_not_active", "agent_missing",
    "entry_assignment_missing", "human_handoff_missing", "channel_not_operational",
  ]));
});

async function readyTenant(name: string, textAuthority: "execute" | "propose" = "execute") {
  const tenantId = `activation-${name}-${suffix}`, faqId = `faq-${name}-${suffix}`;
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true },
    commercialOs: { executionEnabled: false, executor: "legacy" } });
  await adminDb.collection("tenant_users").doc(`human-${name}-${suffix}`).set({ tenantId,
    userId: "seller-human", status: "active", role: "client_agent" });
  await adminDb.collection("tenant_channels").doc(`channel-${name}-${suffix}`).set({ tenantId,
    type: "whatsapp", status: "active", connectionStatus: "ready" });
  await adminDb.collection("kb_docs").doc(faqId).set({ tenantId, type: "faq", useInAi: true,
    content: "Trocas podem ser solicitadas em até sete dias após o recebimento." });
  await adminDb.collection("ecommerce_connections").doc(`shop-${name}-${suffix}`).set({ tenantId,
    provider: "shopify", status: "active" });
  const sales = { kind: "agent" as const, id: "sales-agent" };
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Retail operation",
    businessType: "retail", entryAssignment: { roleId: "sales", assignee: sales },
    knowledgeSources: [{ documentId: faqId, type: "faq" }], roles: [
      { roleId: "sales", assignees: [sales], actions: { send_text: textAuthority, send_media: "execute" } },
      { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog-agent" }],
        actions: { send_text: "deny", send_media: "propose" } },
    ] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0,
    activationId: "plan-v1" });
  return { tenantId };
}

test("certification atomically disables legacy AI and binds execution to the exact plan revision", async () => {
  const { tenantId } = await readyTenant("success");
  const result = await certifyAndEnableCommercialOs({ tenantId, activationId: "go-live-v1",
    expectedPlanRevision: 1, requestedBy: "altum-test" }, {
    runtime: { executionGate: true, modelAvailable: true },
  });
  assert.equal(result.status, "activated");
  assert.equal(result.report.ready, true);
  const settings = (await adminDb.collection("tenant_settings").doc(tenantId).get()).data();
  assert.equal(settings?.ai?.enabled, false);
  assert.equal(settings?.commercialOs?.executionEnabled, true);
  assert.equal(settings?.commercialOs?.executor, "commercial_os");
  assert.equal(settings?.commercialOs?.activation?.planRevision, 1);

  const previous = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), true);
    const duplicate = await certifyAndEnableCommercialOs({ tenantId, activationId: "go-live-v1",
      expectedPlanRevision: 1, requestedBy: "altum-test" }, {
      runtime: { executionGate: true, modelAvailable: true },
    });
    assert.equal(duplicate.status, "duplicate");
    await createOperatingPlanVersion({ tenantId, versionId: "v2", name: "Changed operation",
      businessType: "retail", entryAssignment: { roleId: "sales", assignee: { kind: "agent", id: "sales-agent" } },
      roles: [{ roleId: "sales", assignees: [{ kind: "agent", id: "sales-agent" }],
        actions: { send_text: "execute", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId, versionId: "v2", expectedRevision: 1,
      activationId: "plan-v2" });
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), false);
  } finally {
    if (previous === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous;
  }
});

test("certification requires recent Evolution session proof and its current webhook binding", async () => {
  const { tenantId } = await readyTenant("qr-proof");
  const channelId = "channel-qr-proof-" + suffix;
  const channelRef = adminDb.collection("tenant_channels").doc(channelId);
  await channelRef.update({ provider: "evolution", phoneNumber: "5531999999999", accessToken: "fixture-api-key",
    metadata: { gatewayEndpoint: "https://evolution.example.invalid", sessionId: "pilot-" + suffix } });
  await adminDb.collection("tenant_channels").doc(channelId + "-social").set({ tenantId,
    type: "instagram", status: "active", connectionStatus: "ready", routingReady: true });
  const runtime = { executionGate: true, modelAvailable: true };
  const certify = (activationId: string, expectedSuspensionId?: string) => certifyAndEnableCommercialOs({
    tenantId, activationId, expectedPlanRevision: 1, requestedBy: "altum-test", expectedSuspensionId,
  }, { runtime });
  const assertBlocked = async (activationId: string, code: string, expectedSuspensionId?: string) => {
    const result = await certify(activationId, expectedSuspensionId);
    assert.equal(result.status, "blocked");
    assert.ok(result.report.blockers.some(blocker => blocker.code === code));
    assert.deepEqual(result.report.evidence.operationalChannels, []);
  };
  await assertBlocked("cached-ready", "whatsapp_connection_unverified");
  assert.equal((await adminDb.collection("tenant_settings").doc(tenantId).get()).get("ai.enabled"), true);

  const snapshot = await channelRef.get();
  const channel = whatsappChannelFromSnapshot(snapshot);
  assert.ok(channel);
  assert.equal(await persistWhatsAppChannelHealth(snapshot, { connectionStatus: "ready" }), true);
  await assertBlocked("without-callback", "whatsapp_connection_unverified");
  const binding = await prepareEvolutionWebhookBinding(channel, "https://portal.example.invalid/api/webhooks/whatsapp");
  await completeEvolutionWebhookBinding(binding);
  const activated = await certify("verified");
  assert.ok(activated.status === "activated");
  assert.deepEqual(activated.report.evidence.operationalChannels, [channelId]);

  await suspendCommercialOsExecution({ tenantId, suspensionId: "pause-for-review",
    expectedCertificateId: activated.certificateId, requestedBy: "altum-test", reason: "Conferir sessão" });
  await channelRef.update({ "evolutionSessionProof.verifiedAt": Timestamp.fromMillis(Date.now() - 16 * 60_000) });
  await assertBlocked("expired-probe", "whatsapp_connection_unverified", "pause-for-review");

  const stale = await channelRef.get();
  await channelRef.update({ "metadata.sessionId": "replacement-" + suffix });
  assert.equal(await persistWhatsAppChannelHealth(stale, { connectionStatus: "ready" }), false);
  assert.equal(await persistWhatsAppChannelHealth(await channelRef.get(), { connectionStatus: "ready" }), true);
  await assertBlocked("replacement-without-callback", "whatsapp_connection_unverified", "pause-for-review");

  const replacement = whatsappChannelFromSnapshot(await channelRef.get());
  assert.ok(replacement);
  await completeEvolutionWebhookBinding(await prepareEvolutionWebhookBinding(replacement,
    "https://portal.example.invalid/api/webhooks/whatsapp"));
  assert.equal(await persistWhatsAppChannelHealth(await channelRef.get(),
    { connectionStatus: "degraded", routingReady: true }), true);
  await assertBlocked("provider-down", "channel_not_operational", "pause-for-review");
  assert.equal((await channelRef.get()).get("evolutionSessionProof"), undefined);

  assert.equal(await persistWhatsAppChannelHealth(await channelRef.get(), { connectionStatus: "ready" }), true);
  assert.equal((await certify("recovered-session", "pause-for-review")).status, "activated");
});

test("tenant suspension parks unsent work and preserves receipts across recertification of the same plan", async () => {
  const previous = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    const { tenantId } = await readyTenant("suspension", "propose");
    const channelId = `channel-suspension-${suffix}`;
    const owner = { kind: "agent" as const, id: "sales-agent" };
    const phone = "5531999999999";
    const options = { runtime: { executionGate: true, modelAvailable: true } };
    const certify = { tenantId, expectedPlanRevision: 1, requestedBy: "altum-test" };
    const headRef = commercialOsActivationRefs(adminDb, tenantId).headRef;
    await certifyAndEnableCommercialOs({ ...certify, activationId: "before-pause" }, options);
    const previousCertificate = (await headRef.get()).data()?.certificateId as string;
    const oldJobId = `${tenantId}-probe`;
    const oldJob = await adminDb.collection("commercial_os_proposal_delivery_jobs_v1").doc(oldJobId).set({
      commercialProposalDeliveryJobSchema: 1, tenantId, jobId: oldJobId, caseId: `${tenantId}-proposal-work`,
      proposalId: "draft-proposal", approvalId: "ready-before-pause", status: "pending", attempts: 0,
      createdAt: FieldValue.serverTimestamp() });
    await adminDb.collection("tenant_users").doc(`${tenantId}_reviewer`).set({ tenantId,
      userId: "reviewer", role: "client_agent", status: "active" });
    async function createWork(label: string) {
      const caseId = `${tenantId}-${label}`, messageId = `message-${caseId}`;
      await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp", channelId, contactPhone: phone });
      await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
        sender: "client", text: "Preciso de ajuda" });
      await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `source-${caseId}`,
        kind: "customer_message", referenceId: messageId, queueWork: true });
      await transferCommercialCase({ tenantId, caseId, transferId: `owner-${label}`, expectedVersion: 1,
        to: owner, reason: "Equipe responsável" });
      return { tenantId, caseId, actionId: "reply" };
    }
    async function draft(label: string) {
      const target = await createWork(label);
      const proposal = await proposeCommercialAction({ ...target, expectedVersion: 2, kind: "send_text",
        targetId: phone, text: "Vou conferir para você.", requestedBy: owner, roleId: "sales" });
      return { target, certificateId: proposal.action.activationCertificateId };
    }
    const approve = (target: Awaited<ReturnType<typeof createWork>>) => reviewCommercialAction({ ...target,
      decisionId: "review", reviewerId: "reviewer", decision: "approved", reason: "Resposta conferida" });
    const inFlight = await draft("in-flight"), unsent = await draft("unsent"), pending = await draft("unreviewed");
    const queuedOnly = await createWork("queued-only");
    assert.equal(unsent.certificateId, previousCertificate);
    await approve(inFlight.target);
    await approve(unsent.target);
    const lease = await claimCommercialCaseWork(queuedOnly);
    await claimCommercialAction(inFlight.target);

    const suspension = { tenantId, requestedBy: "altum-test", suspensionId: "pause-1",
      expectedCertificateId: previousCertificate, reason: "Revisar operação" };
    const repeated = await Promise.all([suspendCommercialOsExecution(suspension), suspendCommercialOsExecution(suspension)]);
    assert.deepEqual(repeated.map((item) => item.status).sort(), ["duplicate", "suspended"]);
    await assert.rejects(() => suspendCommercialOsExecution({ ...suspension, reason: "Outro motivo" }),
      /commercial_os_suspension_id_conflict/);
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), false);
    const settings = (await adminDb.collection("tenant_settings").doc(tenantId).get()).data();
    assert.equal(settings?.ai?.enabled, false);
    await assert.rejects(() => claimCommercialAction(unsent.target), /commercial_os_not_exclusive_executor/);
    await assert.rejects(() => claimCommercialCaseWork(unsent.target), /commercial_os_not_exclusive_executor/);
    await assert.rejects(() => approve(pending.target), /commercial_os_not_exclusive_executor/);

    const inbox = await getCommercialOperationInbox({ tenantId });
    for (const target of [unsent.target, pending.target, queuedOnly]) {
      assert.ok(inbox.items.some((row) => row.kind === "case_work" && row.caseId === target.caseId &&
        row.href === `/cliente/painel/inbox?chatId=${target.caseId}`));
    }
    assert.equal(inbox.counts.approvals, 0);
    assert.equal((await finishCommercialCaseWork({ ...queuedOnly, ...lease, outcome: "completed", reason: "idle" }))
      .status, "needs_attention");
    const receipt = { ...inFlight.target, provider: "meta", providerReference: `wamid-${suffix}`, channelId,
      phoneNumberId: channelId };
    assert.equal((await recordCommercialActionReceipt({ ...receipt, receiptId: "accepted", status: "accepted" }))
      .actionStatus, "accepted");
    assert.equal((await recordCommercialActionReceipt({ ...receipt, receiptId: "delivered", status: "delivered" }))
      .actionStatus, "delivered");

    await assert.rejects(() => certifyAndEnableCommercialOs({ ...certify, activationId: "resume" }, options),
      /stale_commercial_os_suspension/);
    await certifyAndEnableCommercialOs({ ...certify, activationId: "resume", expectedSuspensionId: "pause-1" }, options);
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), true);
    await assert.rejects(() => commercialOsOutboundJobCertificate(tenantId, oldJob.writeTime, adminDb), /stale_action_activation/);
    assert.deepEqual(await runProposalDeliveryJob({ jobId: oldJobId }, { execute: async () => assert.fail("stale job sent") }),
      { status: "needs_attention", errorCode: "stale_action_activation" });
    const active = (await headRef.get()).data();
    const newJob = await adminDb.collection("commercial_os_proposal_delivery_jobs_v1").doc(`${tenantId}-new-probe`).set({
      tenantId, createdAt: new Date(), status: "fixture" });
    assert.equal(await commercialOsOutboundJobCertificate(tenantId, newJob.writeTime, adminDb), active?.certificateId);
    await assert.rejects(() => approve(pending.target), /stale_action_activation/);
    await assert.rejects(() => claimCommercialAction(unsent.target), /stale_action_activation/);
    await assert.rejects(() => claimCommercialCaseWork(unsent.target), /commercial_os_not_exclusive_executor/);
    const fresh = await draft("new");
    assert.notEqual(fresh.certificateId, previousCertificate);
    await approve(fresh.target);
    assert.equal((await claimCommercialAction(fresh.target)).status, "dispatching");
    const replay = await suspendCommercialOsExecution(suspension);
    assert.equal(replay.status, "duplicate");
    assert.equal(replay.currentStatus, "active");
    await assert.rejects(() => suspendCommercialOsExecution({ ...suspension, suspensionId: "stale-pause" }),
      /stale_commercial_os_certificate/);
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId), true);
  } finally {
    if (previous === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous;
  }
});

test("pause and resume endpoints require a manager of the same company and honor current authorization", {
  skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST,
}, async () => {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST!;
  assert.match(authHost, /^(127\.0\.0\.1|localhost):\d+$/);
  const { tenantId } = await readyTenant("route");
  const { tenantId: otherTenantId } = await readyTenant("other-route");
  const options = { runtime: { executionGate: true, modelAvailable: true } };
  await Promise.all([tenantId, otherTenantId].map((id) => certifyAndEnableCommercialOs({ tenantId: id,
    activationId: "live", expectedPlanRevision: 1, requestedBy: "altum-test" }, options)));
  async function login(label: string, capabilities: string[]) {
    const uid = `${tenantId}-${label}`, email = `${uid}@qa.invalid`, password = "QA-Suspension-Only-2026!";
    await adminAuth.createUser({ uid, email, password });
    await adminDb.collection("users").doc(uid).set({ tenantId, name: "Usuário QA", role: "client_agent", status: "active" });
    await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid,
      status: "active", role: "client_agent", capabilities });
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa-only`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken as string;
  }
  const manager = await login("manager", ["manage_ai"]), seller = await login("seller", ["respond_inbox"]);
  const context = (id = tenantId) => ({ params: Promise.resolve({ tenantId: id }) });
  const url = `http://127.0.0.1/api/tenant/${tenantId}/commercial-operations/suspension`;
  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  const read = await getSuspension(new Request(url, { headers: headers(manager) }), context());
  assert.equal(read.status, 200);
  const { certificateId } = await read.json();
  assert.equal(typeof certificateId, "string");
  const request = (token: string, expectedCertificateId = certificateId) => new Request(url, {
    method: "POST", headers: token ? headers(token) : undefined,
    body: JSON.stringify({ expectedCertificateId, suspensionId: "pause-route", reason: "Equipe assumindo" }),
  });
  assert.equal((await postSuspension(request(""), context())).status, 401);
  assert.equal((await postSuspension(request(seller), context())).status, 403);
  assert.equal((await postSuspension(request(manager), context(otherTenantId))).status, 403);
  assert.equal((await postSuspension(request(manager, "old-certificate"), context())).status, 409);
  assert.equal((await postSuspension(request(manager), context())).status, 200);
  assert.equal((await getSuspension(new Request(url, { headers: headers(manager) }), context())).status, 200);
  const status = (await commercialOsActivationRefs(adminDb, tenantId).headRef.get()).data()?.status;
  assert.equal(status, "suspended");
  assert.equal((await commercialOsActivationRefs(adminDb, otherTenantId).headRef.get()).data()?.status, "active");

  const resume = (token: string, overrides: Record<string, unknown> = {}) => new Request(
    url.replace("suspension", "resumption"), { method: "POST", headers: token ? headers(token) : undefined,
      body: JSON.stringify({ activationId: "resume-route", expectedSuspensionId: "pause-route",
        expectedPlanRevision: 1, ...overrides }) });
  assert.equal((await postResumption(resume(""), context())).status, 401);
  assert.equal((await postResumption(resume(seller), context())).status, 403);
  assert.equal((await postResumption(resume(manager), context(otherTenantId))).status, 403);
  const entitlement = adminDb.collection("tenant_entitlements").doc(tenantId);
  await entitlement.set({ mode: "custom", modules: { inbox: true, ai: false } });
  try {
    const denied = await postResumption(resume(manager), context());
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, "tenant_module_denied");
  } finally {
    await entitlement.delete();
  }
  assert.equal((await postResumption(resume(manager, { expectedSuspensionId: "" }), context())).status, 400);
  assert.equal((await postResumption(resume(manager, { expectedSuspensionId: "old" }), context())).status, 409);
  assert.equal((await postResumption(resume(manager, { expectedPlanRevision: 2 }), context())).status, 409);

  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  const previousKey = process.env.OPENAI_API_KEY;
  const tenantSettings = adminDb.collection("tenant_settings").doc(tenantId);
  const { headRef, recordRef } = commercialOsActivationRefs(adminDb, tenantId);
  try {
    process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "0";
    process.env.OPENAI_API_KEY = "";
    const blocked = await postResumption(resume(manager), context());
    assert.equal(blocked.status, 422);
    assert.equal((await blocked.json()).blockers.length, 2);
    assert.equal((await headRef.get()).get("status"), "suspended");
    assert.equal((await recordRef("resume-route").get()).exists, false);

    process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
    process.env.OPENAI_API_KEY = "test-readiness-only";
    await tenantSettings.update({ "ai.enabled": true });
    assert.equal((await postResumption(resume(manager), context())).status, 409);
    await tenantSettings.update({ "ai.enabled": false });

    const accepted = await postResumption(resume(manager), context());
    assert.equal(accepted.status, 200);
    const active = await accepted.json();
    assert.equal(active.status, "active");
    assert.notEqual(active.certificateId, certificateId);
    assert.equal((await recordRef("resume-route").get()).get("requestedBy"), `${tenantId}-manager`);
    assert.equal(await hasCertifiedCommercialOsExecution(tenantId, adminDb, active.certificateId), true);
    assert.deepEqual(await (await postResumption(resume(manager), context())).json(), active);
    await suspendCommercialOsExecution({ tenantId, suspensionId: "pause-route-again",
      expectedCertificateId: active.certificateId, requestedBy: `${tenantId}-manager`, reason: "Nova pausa" });
    assert.equal((await postResumption(resume(manager), context())).status, 409);
    assert.equal((await headRef.get()).get("suspensionId"), "pause-route-again");
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("manual flags cannot forge a certificate and ambiguous catalogs block activation", async () => {
  const { tenantId } = await readyTenant("blocked");
  await adminDb.collection("ecommerce_connections").doc(`second-${suffix}`).set({ tenantId,
    provider: "shopify", status: "active" });
  const blocked = await certifyAndEnableCommercialOs({ tenantId, activationId: "blocked-go-live",
    expectedPlanRevision: 1, requestedBy: "altum-test" }, {
    runtime: { executionGate: true, modelAvailable: true },
  });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.report.blockers.some((item) => item.code === "catalog_connection_ambiguous"), true);
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false }, commercialOs: {
    executionEnabled: true, executor: "commercial_os", activation: { status: "active",
      certificateId: "forged", planVersionId: "v1", planRevision: 1 } } }, { merge: true });
  const previous = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try { assert.equal(await hasCertifiedCommercialOsExecution(tenantId), false); }
  finally {
    if (previous === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous;
  }
});
