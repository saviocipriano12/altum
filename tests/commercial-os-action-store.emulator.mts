import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId, GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  COMMERCIAL_OS_EXECUTION_ENABLED: "1",
});

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordCommercialEvent, transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { proposeCommercialAction, claimCommercialAction, recordCommercialActionReceipt } = await import("../lib/server/commercial-os/action-store.ts");
const { reviewCommercialAction } = await import("../lib/server/commercial-os/action-approval.ts");
const { commercialProviderMessageBindingRef } = await import("../lib/server/commercial-os/provider-message-binding.ts");
const { commercialProviderDispatchFenceRef } = await import("../lib/server/commercial-os/provider-dispatch-fence.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion, getActiveOperatingPlan } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-action-${suffix}`;
const owner = { kind: "agent" as const, id: "sales-agent" };
const payloadHash = createHash("sha256").update("send exact product image 42").digest("hex");
const payloadText = "Vou confirmar o produto e enviar os detalhes.";
const documentHash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const phone = "5531999999999";
const createdChatIds: string[] = [], createdMessageIds: string[] = [];

async function seedChat(caseId: string) {
  const messageId = `message-${caseId}`;
  createdChatIds.push(caseId);
  createdMessageIds.push(messageId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp",
    channelId: "channel-1", contactPhone: phone });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text: "Preciso de ajuda" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `source-${caseId}`,
    kind: "customer_message", referenceId: messageId });
}

async function readyCase(caseId: string) {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Sales coverage", businessType: "retail",
    roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "execute", send_media: "execute" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "initial" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await seedChat(caseId);
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1, to: owner, reason: "Coverage plan assigned sales" });
}

after(async () => {
  const work = await adminDb.collection("commercial_os_case_work_v1").where("tenantId", "==", tenantId).get();
  for (const row of work.docs) await row.ref.delete();
  const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
  for (const row of cases.docs) await adminDb.recursiveDelete(row.ref);
  const claims = await adminDb.collection("commercial_source_claims_v1").where("tenantId", "==", tenantId).get();
  for (const row of claims.docs) await row.ref.delete();
  const planHeads = await adminDb.collection("commercial_operating_plan_heads_v1").where("tenantId", "==", tenantId).get();
  for (const row of planHeads.docs) await adminDb.recursiveDelete(row.ref);
  const routes = await adminDb.collection("commercial_conversation_routes_v1").where("tenantId", "==", tenantId).get();
  for (const row of routes.docs) await adminDb.recursiveDelete(row.ref);
  const bindings = await adminDb.collection("commercial_provider_message_bindings_v1").where("tenantId", "==", tenantId).get();
  for (const row of bindings.docs) await row.ref.delete();
  const fences = await adminDb.collection("commercial_provider_dispatch_fences_v1").where("tenantId", "==", tenantId).get();
  for (const row of fences.docs) await row.ref.delete();
  await Promise.all([...createdChatIds.map((chatId) => adminDb.collection("chats").doc(chatId).delete()),
    ...createdMessageIds.map((messageId) => adminDb.collection("messages").doc(messageId).delete()),
    adminDb.collection("tenant_users").doc(`${tenantId}_reviewer`).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete()]);
  await adminDb.terminate();
});

test("intent, claim and provider delivery are distinct durable states", async () => {
  const caseId = `delivery-${suffix}`;
  await readyCase(caseId);
  const request = { tenantId, caseId, actionId: "reply-1", expectedVersion: 2,
    kind: "send_text" as const, targetId: phone, text: payloadText, requestedBy: owner, roleId: "sales" };
  const [first, replay] = await Promise.all([proposeCommercialAction(request), proposeCommercialAction(request)]);
  assert.deepEqual([first.status, replay.status].sort(), ["duplicate", "proposed"]);
  assert.equal(first.action.status, "proposed");
  assert.equal((await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId)).get())
    .data()?.workflow?.state, "executing");
  await assert.rejects(() => recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "provider-a",
    status: "delivered", provider: "meta", providerReference: "wamid-1" }), /invalid_receipt_transition/);
  assert.equal((await claimCommercialAction({ tenantId, caseId, actionId: "reply-1" })).status, "dispatching");
  assert.equal((await commercialProviderDispatchFenceRef({ tenantId, chatId: caseId }).get()).data()?.status,
    "dispatching");
  assert.equal((await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId)).get())
    .data()?.workflow?.state, "awaiting_receipt");
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: "reply-1" }), /action_already_claimed/);
  const accepted = await recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "provider-a",
    status: "accepted", provider: "meta", providerReference: "wamid-1",
    channelId: "channel-1", phoneNumberId: "phone-1" });
  assert.equal(accepted.actionStatus, "accepted");
  assert.equal((await commercialProviderDispatchFenceRef({ tenantId, chatId: caseId }).get()).data()?.status,
    "accepted");
  assert.deepEqual((await commercialProviderMessageBindingRef({ tenantId, phoneNumberId: "phone-1",
    externalMessageId: "wamid-1" }).get()).data()?.requestedBy, owner);
  assert.equal((await recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "provider-a",
    status: "accepted", provider: "meta", providerReference: "wamid-1",
    channelId: "channel-1", phoneNumberId: "phone-1" })).status, "duplicate");
  assert.equal((await recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "delivery-a",
    status: "delivered", provider: "meta", providerReference: "wamid-1",
    channelId: "channel-1", phoneNumberId: "phone-1" })).actionStatus, "delivered");
  assert.equal((await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId)).get())
    .data()?.workflow?.state, "awaiting_customer");
  assert.equal((await recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "provider-a",
    status: "accepted", provider: "meta", providerReference: "wamid-1",
    channelId: "channel-1", phoneNumberId: "phone-1" })).status, "duplicate");
  assert.equal((await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId)).get())
    .data()?.workflow?.state, "awaiting_customer");
  await assert.rejects(() => recordCommercialActionReceipt({ tenantId, caseId, actionId: "reply-1", receiptId: "late-failure",
    status: "failed", provider: "meta", providerReference: "wamid-1" }), /invalid_receipt_transition/);
});

test("new customer message or human handoff revokes a pending agent dispatch", async () => {
  const caseId = `stale-${suffix}`;
  await readyCase(caseId);
  const request = { tenantId, caseId, actionId: "reply-1", expectedVersion: 2,
    kind: "send_text" as const, targetId: phone, text: payloadText, requestedBy: owner, roleId: "sales" };
  await proposeCommercialAction(request);
  await recordCommercialEvent({ tenantId, caseId, sourceId: "new-message", kind: "customer_message", referenceId: "message-new" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: "reply-1" }), /stale_action_authority/);
  await assert.rejects(() => proposeCommercialAction({ ...request, actionId: "reply-2" }), /stale_case_version/);
  await transferCommercialCase({ tenantId, caseId, transferId: "to-human", expectedVersion: 4,
    to: { kind: "human", id: "seller-1" }, reason: "Customer asked for a person" });
  await assert.rejects(() => proposeCommercialAction({ ...request, actionId: "reply-3", expectedVersion: 5 }), /not_case_owner/);
});

test("action and receipt keys cannot be reused with different content", async () => {
  const caseId = `conflict-${suffix}`;
  await readyCase(caseId);
  const request = { tenantId, caseId, actionId: "reply-1", expectedVersion: 2,
    kind: "send_text" as const, targetId: phone, text: payloadText, requestedBy: owner, roleId: "sales" };
  const proposed = await proposeCommercialAction(request);
  assert.equal(proposed.action.text, payloadText);
  assert.notEqual(proposed.action.payloadHash, payloadHash);
  await assert.rejects(() => proposeCommercialAction({ ...request, payloadHash }), /invalid_payload_hash/);
  await assert.rejects(() => proposeCommercialAction({ ...request, text: "Outro texto" }), /action_id_conflict/);
  await assert.rejects(() => proposeCommercialAction({ ...request, targetId: "wrong-contact" }), /action_id_conflict/);
  const actionRef = adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId))
    .collection("actions").doc(documentHash(request.actionId));
  await actionRef.update({ text: "Texto adulterado" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: request.actionId }),
    /action_payload_corrupted/);
  await actionRef.update({ text: payloadText });
  await claimCommercialAction({ tenantId, caseId, actionId: "reply-1" });
  const receipt = { tenantId, caseId, actionId: "reply-1", receiptId: "receipt-1", status: "uncertain" as const,
    provider: "meta", providerReference: "request-1" };
  await recordCommercialActionReceipt(receipt);
  await assert.rejects(() => recordCommercialActionReceipt({ ...receipt, status: "accepted" }), /receipt_id_conflict/);
  assert.equal((await recordCommercialActionReceipt({ ...receipt, receiptId: "receipt-2", status: "accepted" })).actionStatus, "accepted");
});

test("plan revision and action authority gate the actual dispatch", async () => {
  const caseId = `policy-${suffix}`;
  await readyCase(caseId);
  assert.equal((await getActiveOperatingPlan({ tenantId }))?.plan.versionId, "v1");
  const request = { tenantId, caseId, actionId: "policy-reply", expectedVersion: 2,
    kind: "send_text" as const, targetId: phone, text: payloadText, requestedBy: owner, roleId: "sales" };
  await proposeCommercialAction(request);
  await createOperatingPlanVersion({ tenantId, versionId: "v2", name: "Sales supervised", businessType: "retail",
    roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "propose", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v2", expectedRevision: 1, activationId: "supervision" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: request.actionId }), /stale_operating_plan/);
  await assert.rejects(() => proposeCommercialAction({ ...request, actionId: "blocked-photo", kind: "send_media",
    text: undefined, payloadHash, expectedVersion: 3 }), /action_not_authorized_by_plan/);
  await proposeCommercialAction({ ...request, actionId: "supervised-reply", expectedVersion: 3 });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: "supervised-reply" }),
    /action_requires_approval_or_new_plan/);
  await adminDb.collection("tenant_users").doc(`${tenantId}_reviewer`).set({ tenantId,
    userId: "reviewer", role: "client_agent", status: "active" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_manager`).set({ tenantId,
    userId: "manager", role: "client_admin", status: "active" });
  await assert.rejects(() => reviewCommercialAction({ tenantId, caseId, actionId: "supervised-reply",
    decisionId: "review-unauthorized", reviewerId: "missing", decision: "approved", reason: "Aprovado" }),
    /action_reviewer_unavailable/);
  const snapshot = await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId))
    .collection("actions").doc(documentHash("supervised-reply")).get();
  assert.ok(snapshot.updateTime);
  const expectedRevision = `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
  const review = { tenantId, caseId, actionId: "supervised-reply", expectedRevision, decision: "approved" as const,
    reason: "Conteúdo e destinatário conferidos" };
  const reviewers = [{ reviewerId: "reviewer", reviewerName: "Ana", decisionId: "review-1" },
    { reviewerId: "manager", reviewerName: "Luiza", decisionId: "review-manager" }];
  await assert.rejects(() => reviewCommercialAction({ ...review, ...reviewers[0], expectedRevision: "0:0" }),
    /stale_action_review/);
  const decisions = await Promise.all(reviewers.map(reviewer => reviewCommercialAction({ ...review, ...reviewer })));
  const winningIndex = decisions.findIndex(result => result.status !== "already_reviewed");
  assert.ok(winningIndex >= 0);
  assert.equal(decisions[winningIndex].decision, "approved");
  const other = decisions[1 - winningIndex];
  assert.equal(other.status, "already_reviewed");
  assert.equal(other.decision, "approved");
  assert.equal(other.reviewerName, reviewers[winningIndex].reviewerName);
  assert.equal((await reviewCommercialAction({ ...review, ...reviewers[winningIndex] })).status, "duplicate");
  assert.equal((await adminDb.collection("commercial_os_case_work_v1")
    .doc(documentHash(tenantId, caseId)).get()).data()?.status, "pending");
  assert.equal((await claimCommercialAction({ tenantId, caseId, actionId: "supervised-reply" })).status,
    "dispatching");
  await proposeCommercialAction({ ...request, actionId: "rejected-reply", expectedVersion: 4 });
  assert.equal((await reviewCommercialAction({ tenantId, caseId, actionId: "rejected-reply",
    decisionId: "review-2", reviewerId: "reviewer", decision: "rejected",
    reason: "A resposta não corresponde ao pedido" })).decision, "rejected");
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: "rejected-reply" }),
    /action_already_claimed/);
  assert.equal((await adminDb.collection("commercial_cases_v1").doc(documentHash(tenantId, caseId)).get())
    .data()?.workflow?.state, "blocked");
  await assert.rejects(() => activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 1,
    activationId: "stale-revert" }), /stale_plan_revision/);
  await assert.rejects(() => createOperatingPlanVersion({ tenantId, versionId: "v2", name: "Different",
    businessType: "retail", roles: [{ roleId: "sales", assignees: [owner],
      actions: { send_text: "execute", send_media: "execute" } }] }), /plan_version_conflict/);
});

test("team plan supports vacant roles, mixed teams and one person in two roles", async () => {
  const roles = [
    { roleId: "sales", assignees: [owner, { kind: "human" as const, id: "seller-1" }],
      actions: { send_text: "propose" as const, send_media: "deny" as const } },
    { roleId: "catalog", assignees: [owner],
      actions: { send_text: "execute" as const, send_media: "execute" as const } },
    { roleId: "followup", assignees: [],
      actions: { send_text: "execute" as const, send_media: "deny" as const } },
  ];
  await createOperatingPlanVersion({ tenantId, versionId: "v3", name: "Mixed coverage", businessType: "retail", roles });
  await activateOperatingPlanVersion({ tenantId, versionId: "v3", expectedRevision: 2, activationId: "mixed" });
  await seedCommercialOsExecutionCertificate(tenantId);
  assert.equal((await getActiveOperatingPlan({ tenantId }))?.plan.roles[2].assignees.length, 0);
  const caseId = `mixed-${suffix}`;
  await seedChat(caseId);
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Catalog agent is responsible" });
  const request = { tenantId, caseId, actionId: "catalog-photo", expectedVersion: 2,
    kind: "send_media" as const, targetId: phone, payloadHash, requestedBy: owner };
  await assert.rejects(() => proposeCommercialAction({ ...request, roleId: "sales" }), /action_not_authorized_by_plan/);
  await assert.rejects(() => proposeCommercialAction({ ...request, roleId: "followup" }), /action_not_authorized_by_plan/);
  assert.equal((await proposeCommercialAction({ ...request, roleId: "catalog" })).action.roleId, "catalog");
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: "catalog-photo" }),
    /media_action_requires_verified_asset/);
});

test("wrong recipient and changed chat destination cannot be dispatched", async () => {
  const caseId = `destination-${suffix}`;
  await seedChat(caseId);
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Catalog agent is responsible" });
  const request = { tenantId, caseId, actionId: "safe-reply", expectedVersion: 2,
    kind: "send_text" as const, targetId: phone, text: payloadText, requestedBy: owner, roleId: "catalog" };
  await assert.rejects(() => proposeCommercialAction({ ...request, targetId: "5531888888888" }),
    /unverified_action_destination/);
  await proposeCommercialAction(request);
  await adminDb.collection("chats").doc(caseId).update({ contactPhone: "5531777777777" });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId, actionId: request.actionId }),
    /stale_action_destination/);
});

test("dispatch requires global gate, tenant gate and legacy AI disabled", async () => {
  const caseId = `exclusive-${suffix}`;
  await seedChat(caseId);
  await transferCommercialCase({ tenantId, caseId, transferId: `owner-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Catalog agent is responsible" });
  await proposeCommercialAction({ tenantId, caseId, actionId: "exclusive-reply", expectedVersion: 2,
    kind: "send_text", targetId: phone, text: payloadText, requestedBy: owner, roleId: "catalog" });
  const claim = () => claimCommercialAction({ tenantId, caseId, actionId: "exclusive-reply" });
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "0";
  await assert.rejects(claim, /commercial_os_execution_disabled/);
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: true } }, { merge: true });
  await assert.rejects(claim, /commercial_os_not_exclusive_executor/);
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: false, executor: "commercial_os" } }, { merge: true });
  await assert.rejects(claim, /commercial_os_not_exclusive_executor/);
  await adminDb.collection("tenant_settings").doc(tenantId).set({
    commercialOs: { executionEnabled: true, executor: "commercial_os" } }, { merge: true });
  assert.equal((await claim()).status, "dispatching");
});
