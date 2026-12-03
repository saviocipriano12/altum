import assert from "node:assert/strict";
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
const { commercialOsActivationRefs } = await import("../lib/server/commercial-os/activation-readiness.ts");
const { observePersistedInboundMessage, observePersistedOutboundMessage } = await import("../lib/server/commercial-os/shadow-ingest.ts");
const { getConversationCaseRoute, switchActiveCommercialCase } = await import("../lib/server/commercial-os/case-routing.ts");
const { getCommercialCase, transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { commercialCaseWorkRef } = await import("../lib/server/commercial-os/case-work-queue.ts");
const { proposeCommercialAction, claimCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-shadow-${suffix}`, chatId = `chat-shadow-${suffix}`, messageId = `message-shadow-${suffix}`;
const nextMessageId = `message-shadow-next-${suffix}`;
const reviewMessageId = `message-shadow-review-${suffix}`;
const outboundIds = ["human", "assistant", "automation"].map((kind) => `${kind}-shadow-${suffix}`);

after(async () => {
  const cases = await adminDb.collection("commercial_cases_v1").where("tenantId", "==", tenantId).get();
  for (const row of cases.docs) {
    await commercialCaseWorkRef({ tenantId, caseId: row.get("caseId") }).delete();
    await adminDb.recursiveDelete(row.ref);
  }
  const claims = await adminDb.collection("commercial_source_claims_v1").where("tenantId", "==", tenantId).get();
  for (const row of claims.docs) await row.ref.delete();
  const planHeads = await adminDb.collection("commercial_operating_plan_heads_v1").where("tenantId", "==", tenantId).get();
  for (const row of planHeads.docs) await adminDb.recursiveDelete(row.ref);
  await Promise.all([
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    adminDb.collection("chats").doc(chatId).delete(),
    adminDb.collection("messages").doc(messageId).delete(),
    adminDb.collection("messages").doc(nextMessageId).delete(),
    adminDb.collection("messages").doc(reviewMessageId).delete(),
    commercialOsActivationRefs(adminDb, tenantId).headRef.delete(),
    ...outboundIds.map((id) => adminDb.collection("messages").doc(id).delete()),
  ]);
  await adminDb.terminate();
});

test("shadow observation respects its gates and managed conversations still record messages for human review", async () => {
  const input = { tenantId, chatId, messageId };
  await Promise.all([
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: false },
      commercialOs: { shadowEnabled: true, executionEnabled: false, executor: "commercial_os" } }),
    adminDb.collection("chats").doc(chatId).set({ tenantId, channel: "whatsapp",
      channelId: "channel-1", contactPhone: "5531977777777" }),
    adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, sender: "client", text: "Need a shirt" }),
  ]);
  assert.equal(await observePersistedInboundMessage(input), "disabled");
  process.env.COMMERCIAL_OS_SHADOW_ENABLED = "1";
  assert.equal(await observePersistedInboundMessage(input), "created");
  assert.equal(await observePersistedInboundMessage(input), "duplicate");
  assert.equal((await getConversationCaseRoute({ tenantId, chatId }))?.activeCaseId, chatId);
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { shadowEnabled: false } }, { merge: true });
  assert.equal(await observePersistedInboundMessage(input), "disabled");
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { shadowEnabled: true } }, { merge: true });
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "agent-owner", expectedVersion: 1,
    to: { kind: "agent", id: "sales" }, reason: "Coverage assignment" });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Sales coverage", businessType: "retail",
    roles: [{ roleId: "sales", assignees: [{ kind: "agent", id: "sales" }],
      actions: { send_text: "execute", send_media: "execute" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "initial" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await proposeCommercialAction({ tenantId, caseId: chatId, actionId: "old-reply", expectedVersion: 2,
    kind: "send_text", targetId: "5531977777777", text: "Resposta pendente",
    requestedBy: { kind: "agent", id: "sales" }, roleId: "sales" });
  const nextCaseId = `case-second-purchase-${suffix}`;
  assert.equal((await switchActiveCommercialCase({ tenantId, chatId, switchId: "new-purchase", expectedRouteVersion: 1,
    toCaseId: nextCaseId, reason: "Customer started another purchase" })).status, "switched");
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { executionEnabled: true } }, { merge: true });
  await assert.rejects(() => claimCommercialAction({ tenantId, caseId: chatId, actionId: "old-reply" }), /stale_action_authority/);
  await assert.rejects(() => proposeCommercialAction({ tenantId, caseId: chatId, actionId: "late-reply", expectedVersion: 4,
    kind: "send_text", targetId: "5531977777777", text: "Resposta tardia",
    requestedBy: { kind: "agent", id: "sales" }, roleId: "sales" }), /inactive_case/);
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { executionEnabled: false } }, { merge: true });
  assert.equal((await switchActiveCommercialCase({ tenantId, chatId, switchId: "new-purchase", expectedRouteVersion: 1,
    toCaseId: nextCaseId, reason: "Customer started another purchase" })).status, "duplicate");
  await adminDb.collection("messages").doc(nextMessageId).set({ tenantId, chatId, sender: "client", text: "Now a different shirt" });
  assert.equal(await observePersistedInboundMessage({ tenantId, chatId, messageId: nextMessageId }), "created");
  assert.equal((await getCommercialCase({ tenantId, caseId: nextCaseId }))?.version, 2);
  assert.equal(await observePersistedInboundMessage(input), "duplicate");
  assert.equal((await getCommercialCase({ tenantId, caseId: chatId }))?.version, 4);
  assert.equal((await getConversationCaseRoute({ tenantId, chatId }))?.activeCaseId, nextCaseId);
  for (const [index, kind] of (["human_message", "assistant_message", "automation_message"] as const).entries()) {
    const outboundId = outboundIds[index];
    await adminDb.collection("messages").doc(outboundId).set({ tenantId, chatId, sender: "agent",
      text: `${kind} continued the purchase`, aiGenerated: kind === "assistant_message",
      automationGenerated: kind === "automation_message", deliveryStatus: "sent" });
    assert.equal(await observePersistedOutboundMessage({ tenantId, chatId, messageId: outboundId, kind }), "created");
    if (kind === "assistant_message") {
      await assert.rejects(() => observePersistedOutboundMessage({ tenantId, chatId, messageId: outboundId,
        kind: "human_message" }), /invalid_routed_message_scope/);
    }
  }
  const oldContext = await getCommercialCaseContext({ tenantId, caseId: chatId });
  const newContext = await getCommercialCaseContext({ tenantId, caseId: nextCaseId });
  assert.deepEqual(oldContext.events.map((event) => event.kind), ["customer_message", "owner_transferred"]);
  assert.deepEqual(newContext.events.map((event) => event.kind),
    ["customer_message", "human_message", "assistant_message", "automation_message"]);
  assert.equal(newContext.events[1]?.message?.text, "human_message continued the purchase");
  assert.equal(newContext.events[2]?.message?.deliveryStatus, "sent");
  assert.equal(newContext.events[2]?.message?.evidenceLevel, "legacy_message_record");
  assert.ok(newContext.events.every((event) => event.referenceId !== messageId));
  const competing = await Promise.allSettled(["third-a", "third-b"].map((name) => switchActiveCommercialCase({
    tenantId, chatId, switchId: name, expectedRouteVersion: 2, toCaseId: `${name}-${suffix}`,
    reason: "Concurrent new opportunity",
  })));
  assert.equal(competing.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(competing.filter((result) => result.status === "rejected" && /stale_route_version/.test(String(result.reason))).length, 1);
  assert.equal((await getConversationCaseRoute({ tenantId, chatId }))?.version, 3);
  assert.equal(await observePersistedInboundMessage({ tenantId, chatId, messageId: nextMessageId }), "duplicate");
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { shadowEnabled: false } }, { merge: true });
  assert.equal(await observePersistedInboundMessage(input), "duplicate");
  await adminDb.collection("messages").doc(reviewMessageId).set({ tenantId, chatId, sender: "client", text: "Pedido para a equipe" });
  assert.equal(await observePersistedInboundMessage({ tenantId, chatId, messageId: reviewMessageId }), "created");
  const currentRoute = await getConversationCaseRoute({ tenantId, chatId });
  assert.ok(currentRoute);
  const reviewContext = await getCommercialCaseContext({ tenantId, caseId: currentRoute.activeCaseId });
  assert.ok(reviewContext.events.some((event) => event.referenceId === reviewMessageId));
  const work = await commercialCaseWorkRef({ tenantId, caseId: currentRoute.activeCaseId }).get();
  assert.equal(work.get("requiresHumanReview"), true);
  await adminDb.collection("messages").doc(messageId).set({ tenantId: `other-${tenantId}` }, { merge: true });
  await assert.rejects(() => observePersistedInboundMessage(input), /invalid_routed_message_scope/);
  await adminDb.collection("messages").doc(messageId).set({ tenantId }, { merge: true });
  await adminDb.collection("messages").doc(messageId).set({ sender: "agent" }, { merge: true });
  await assert.rejects(() => observePersistedInboundMessage(input), /invalid_routed_message_scope/);
  await assert.rejects(() => getCommercialCaseContext({ tenantId, caseId: chatId }), /case_event_sender_changed/);
  delete process.env.COMMERCIAL_OS_SHADOW_ENABLED;
});
