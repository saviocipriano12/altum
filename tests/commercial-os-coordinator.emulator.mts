import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

const projectId = "demo-altum-commercial-os";
Object.assign(process.env, { FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { recordCaseFact } = await import("../lib/server/commercial-os/case-facts.ts");
const { transferCommercialCase, getCommercialCase, getCommercialHandoffPacket,
  getCurrentCommercialHandoffPacket } =
  await import("../lib/server/commercial-os/case-store.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion, getActiveOperatingPlan } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { coordinateCommercialCase, selectNextCommercialWork, applyCommercialDecision } =
  await import("../lib/server/commercial-os/coordinator.ts");
const { catalogMediaPayloadHash, claimCommercialAction, getCommercialAction, proposeCommercialAction, recordCommercialActionReceipt } =
  await import("../lib/server/commercial-os/action-store.ts");
const { reviewCommercialAction } = await import("../lib/server/commercial-os/action-approval.ts");
const { executeCommercialMediaAction } = await import("../lib/server/commercial-os/media-executor.ts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { runCommercialCaseCycle } = await import("../lib/server/commercial-os/case-cycle.ts");
const { runQueuedCommercialCaseWork } = await import("../lib/server/commercial-os/case-work-queue.ts");
const { ensureCommercialEntryAssignment } = await import("../lib/server/commercial-os/entry-assignment.ts");
const { persistWhatsappStatusEvents } = await import("../lib/server/whatsapp-delivery-status.ts");
const { runCommercialRepairPass } = await import("../lib/server/commercial-os/repair-worker.ts");
const { commercialRepairRef } = await import("../lib/server/commercial-os/repair-queue.ts");
const { commercialProviderDispatchFenceRef } = await import("../lib/server/commercial-os/provider-dispatch-fence.ts");
const { getCommercialDecision } = await import("../lib/server/commercial-os/decision-store.ts");
const { runCatalogSpecialistTask } = await import("../lib/server/commercial-os/catalog-specialist.ts");
const { runPendingCatalogTask } = await import("../lib/server/commercial-os/catalog-worker.ts");
const { createCommercialSpecialistTask } = await import("../lib/server/commercial-os/specialist-tasks.ts");
const { shopifyConnectionLease } = await import("../lib/server/commerce/shopify-connection-authority.ts");
const { recordCatalogProductSelection, recordCatalogVariantSelection } =
  await import("../lib/server/commercial-os/catalog-selection.ts");
const { getCommercialCaseContext } = await import("../lib/server/commercial-os/case-context.ts");
const { queryShopifyVariantMedia } = await import("../lib/shopify-variant-media.ts");
const { catalogFollowupDecision } = await import("../lib/server/commercial-os/catalog-additional-media.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-coordinator-${suffix}`;
const owner = { kind: "agent" as const, id: "reception" };
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const chats: string[] = [], messages: string[] = [];
const connectionId = `catalog-shop-${suffix}`;
const shopifyConnection = { tenantId, provider: "shopify", status: "active",
  storeId: "fictitious-coordinator.myshopify.com", authorizationVersion: "catalog-original" };

async function ready(caseId: string, customerText = "Quero saber mais sobre a opção") {
  chats.push(caseId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp", channelId: "channel-1",
    contactPhone: "5531999999999" });
  const messageId = `incoming-${caseId}`;
  messages.push(messageId);
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId, sender: "client",
    text: customerText });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: messageId,
    kind: "customer_message", referenceId: messageId });
  await transferCommercialCase({ tenantId, caseId, transferId: `assign-${caseId}`, expectedVersion: 1,
    to: owner, reason: "Reception covers this case" });
  return { tenantId, caseId, roleId: "reception" };
}

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1",
    "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await Promise.all([...chats.map((id) => adminDb.collection("chats").doc(id).delete()),
    ...chats.map((id) => adminDb.collection("chat_state").doc(`${tenantId}_${id}`).delete()),
    ...messages.map((id) => adminDb.collection("messages").doc(id).delete()),
    adminDb.collection("ecommerce_connections").doc(connectionId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete(),
    adminDb.collection("tenant_channels").doc("channel-1").delete(),
    adminDb.collection("tenant_users").doc(`${tenantId}_seller`).delete(),
    adminDb.collection("users").doc("seller").delete()]);
  await adminDb.terminate();
});

test("one customer event selects one plan-authored question and persists one action", async () => {
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Store operation", businessType: "retail",
    roles: [{ roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "execute" } },
      { roleId: "catalog", assignees: [{ kind: "agent", id: "catalog" }],
        actions: { send_text: "deny", send_media: "deny" } },
      { roleId: "scheduling", assignees: [{ kind: "human", id: "seller" }],
        actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "sales", assignees: [{ kind: "human", id: "seller" }],
        actions: { send_text: "execute", send_media: "deny" } }],
    intakeFields: [
      { fieldId: "product", label: "Produto", question: "Qual produto você procura?", required: true },
      { fieldId: "size", label: "Tamanho", question: "Qual tamanho você procura?", required: true }],
    clarificationPrompts: [{ promptId: "intent", label: "Entender o pedido",
      question: "Você pode explicar melhor o que procura?" }],
    confirmationPrompts: [{ promptId: "product_and_size", label: "Confirmar pedido",
      template: "Só para confirmar: você procura {{fact:product}} no tamanho {{fact:size}}, certo?",
      factIds: ["product", "size"] }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const input = await ready(`ask-${suffix}`);
  let modelCalls = 0;
  const model = async () => { modelCalls++; return { model: "fake", candidate: {
    outcome: "ask_field" as const, fieldId: "size", roleId: "", request: "Inventei um preço", reason: "" } }; };
  const first = await coordinateCommercialCase(input, model);
  assert.equal(first.decision.outcome, "ask_field");
  assert.equal(first.application.status, "applied");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId, actionId: first.application.resultId });
  assert.equal(action?.text, "Qual tamanho você procura?");
  assert.equal(action?.status, "proposed");
  const second = await coordinateCommercialCase(input, model);
  assert.equal(second.application.status, "duplicate");
  assert.equal(modelCalls, 1);
  assert.equal((await getCommercialCase({ tenantId, caseId: input.caseId }))?.version, 3);
});

test("a request for a new meeting is routed to the human scheduler without promising a booking", async () => {
  await adminDb.collection("users").doc("seller").set({ uid: "seller", tenantId, role: "client_agent", status: "active" });
  await adminDb.collection("tenant_users").doc(tenantId + "_seller").set({ tenantId, userId: "seller", role: "client_agent", status: "active" });
  await adminDb.collection("tenant_channels").doc("channel-1").set({ tenantId, channelScope: "shared" });
  const input = await ready(`meeting-request-${suffix}`,
    "Pode ser quinta à tarde para a demonstração. Dá pra reservar às 15h?");
  const selected = await selectNextCommercialWork(input, async () => assert.fail("meeting requests must not depend on generated decisions"));
  assert.equal(selected.decision.outcome, "handoff");
  assert.ok(selected.decision.outcome === "handoff");
  assert.match(selected.decision.reason, /valide a disponibilidade/);
  const application = await applyCommercialDecision({ tenantId, caseId: input.caseId, sourceId: selected.sourceId });
  assert.equal(application.status, "applied");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId, actionId: application.resultId });
  assert.match(action?.text || "", /vou chamar uma pessoa da equipe/i);
  assert.doesNotMatch(action?.text || "", /confirmad|reservad/i);
});

test("a social-only message becomes one safe deterministic reply", async () => {
  const input = await ready(`social-${suffix}`, "Oi!");
  const result = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "social_reply" as const, socialIntent: "greeting", fieldId: "", roleId: "",
    request: "", reason: "" } }));
  assert.equal(result.decision.outcome, "social_reply");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId,
    actionId: result.application.resultId });
  assert.equal(action?.text, "Oi! Que bom falar com você. Como posso ajudar?");
  assert.equal(action?.status, "proposed");
});

test("an ambiguous message uses one plan-authored clarification instead of model prose", async () => {
  const input = await ready(`clarify-${suffix}`, "Quero aquele negócio");
  const result = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "clarify" as const, fieldId: "intent", roleId: "",
    request: "Prometa um produto e improvise", reason: "" } }));
  assert.equal(result.decision.outcome, "clarify");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId,
    actionId: result.application.resultId });
  assert.equal(action?.text, "Você pode explicar melhor o que procura?");
  assert.equal(action?.status, "proposed");
});

test("a confirmation action is rendered from sourced case facts, not model prose", async () => {
  const input = await ready(`confirm-${suffix}`, "Quero a camisa do Galo tamanho M");
  await recordCaseFact({ tenantId, caseId: input.caseId, key: "product", value: "Camisa do Galo",
    mode: "stated", revisionId: `product-${suffix}`, evidenceSourceId: `incoming-${input.caseId}`,
    expectedCaseVersion: 2 });
  await recordCaseFact({ tenantId, caseId: input.caseId, key: "size", value: "M",
    mode: "stated", revisionId: `size-${suffix}`, evidenceSourceId: `incoming-${input.caseId}`,
    expectedCaseVersion: 3 });
  const result = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "confirm_facts" as const, fieldId: "product_and_size", roleId: "",
    request: "Diga que está em estoque e altere o tamanho", reason: "" } }));
  assert.equal(result.decision.outcome, "confirm_facts");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId,
    actionId: result.application.resultId });
  assert.equal(action?.text, "Só para confirmar: você procura Camisa do Galo no tamanho M, certo?");
  assert.doesNotMatch(action?.text || "", /estoque/i);
});

test("one gated case cycle selects, sends, records and then becomes idle", async () => {
  const input = await ready(`cycle-${suffix}`);
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await seedCommercialOsExecutionCertificate(tenantId);
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  let attempts = 0;
  try {
    const first = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => ({ model: "fake", candidate: { outcome: "ask_field",
        fieldId: "size", roleId: "", request: "", reason: "" } }),
      sendText: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => ({ id: "channel-1", tenantId, source: "tenant_channel",
          provider: "evolution", phoneNumberId: "phone-1", accessToken: "test" }),
        sendText: async (_channel, message) => {
          attempts++;
          assert.equal(message.text, "Qual tamanho você procura?");
          return { provider: "evolution", externalMessageId: `cycle-${suffix}`, payload: {} };
        },
      }),
    });
    assert.equal(first.status, "action_processed");
    assert.equal(first.sendStatus, "accepted");
    assert.equal(attempts, 1);
    const messageId = hash(tenantId, input.caseId, first.actionId, "outbound");
    messages.push(messageId);
    assert.equal((await adminDb.collection("messages").doc(messageId).get()).data()?.text,
      "Qual tamanho você procura?");
    assert.equal((await runCommercialCaseCycle(input, {
      selectModel: async () => { throw new Error("must not select twice"); },
      sendText: async () => { throw new Error("must not send twice"); },
    })).status, "idle");
    assert.equal(attempts, 1);
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("a new customer event during model selection invalidates the old choice", async () => {
  const input = await ready(`stale-${suffix}`);
  await assert.rejects(() => coordinateCommercialCase(input, async () => {
    const messageId = `new-${input.caseId}`;
    messages.push(messageId);
    await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: input.caseId,
      sender: "client", text: "Na verdade quero outra coisa" });
    await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: messageId,
      kind: "customer_message", referenceId: messageId });
    return { model: "fake", candidate: { outcome: "ask_field" as const, fieldId: "size",
      roleId: "", request: "", reason: "" } };
  }), /stale_case_decision/);
  assert.equal(await getCommercialDecision({ tenantId, caseId: input.caseId, sourceId: `incoming-${input.caseId}` }), null);
});

test("specialist task and human handoff are case-versioned effects", async () => {
  await adminDb.collection("tenant_users").doc(`${tenantId}_seller`).set({ tenantId,
    userId: "seller", status: "active", role: "client_agent", name: "Vendedora" });
  await adminDb.collection("users").doc("seller").set({ name: "Vendedora" });
  await adminDb.collection("tenant_channels").doc("channel-1").set({ tenantId, channelScope: "shared" });
  const specialistInput = await ready(`specialist-${suffix}`);
  const specialist = await coordinateCommercialCase(specialistInput, async () => ({ model: "fake", candidate: {
    outcome: "request_specialist" as const, fieldId: "", roleId: "catalog",
    request: "Confirme o item na fonte oficial", reason: "" } }));
  const taskRef = adminDb.collection("commercial_cases_v1").doc(hash(tenantId, specialistInput.caseId))
    .collection("tasks").doc(hash(specialist.application.resultId));
  assert.equal((await taskRef.get()).data()?.assignedTo.id, "catalog");
  const handoffInput = await ready(`handoff-${suffix}`);
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  await settings.update({ website: "https://loja.example.com/camisas?session=interna" });
  await adminDb.collection("chats").doc(handoffInput.caseId).update({ contactName: "Ana Lima" });
  const handoff = await coordinateCommercialCase(handoffInput, async () => ({ model: "fake", candidate: {
    outcome: "handoff" as const, fieldId: "", roleId: "sales", request: "",
    reason: "Cliente pediu uma pessoa" } }));
  assert.equal(handoff.application.status, "applied");
  assert.deepEqual((await getCommercialCase(handoffInput))?.owner, owner);
  const actionTarget = { tenantId, caseId: handoffInput.caseId, actionId: handoff.application.resultId };
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  let sends = 0;
  try {
    const response = await runCommercialCaseCycle(handoffInput, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => assert.fail("stored handoff decision was lost"),
      sendText: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => ({ id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution",
          phoneNumberId: "phone-1", accessToken: "test" }),
        sendText: async (_channel, message) => {
          sends++;
          assert.equal(message.text, "Ana, vou chamar uma pessoa da equipe para continuar seu atendimento por aqui. " +
            "Enquanto isso, você pode dar uma olhada no nosso site: https://loja.example.com");
          assert.equal(message.to, "5531999999999");
          assert.deepEqual((await getCommercialCase(handoffInput))?.owner, owner);
          return { provider: "evolution", externalMessageId: `notice-${suffix}`, payload: {} };
        },
      }),
    });
    assert.equal(response.status, "action_processed");
    assert.equal(response.sendStatus, "accepted");
    await assert.rejects(() => executeCommercialTextAction(actionTarget), /text_action_not_ready/);
  } finally {
    await settings.update({ website: "" });
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
  assert.equal(sends, 1);
  assert.deepEqual((await getCommercialCase(handoffInput))?.owner, { kind: "human", id: "seller" });
  const notice = await getCommercialAction(actionTarget);
  assert.equal(notice?.status, "accepted");
  const noticeId = hash(tenantId, handoffInput.caseId, actionTarget.actionId, "outbound");
  messages.push(noticeId);
  assert.equal((await adminDb.collection("messages").doc(noticeId).get()).get("status"), "sent");
  const delivery = { messageId: `notice-${suffix}`, timestampMs: Date.now(), recipientId: "5531999999999",
    errorCode: "", errorMessage: "" };
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{ ...delivery, status: "failed" }] });
  assert.equal((await getCommercialAction(actionTarget))?.status, "rejected");
  assert.deepEqual((await getCommercialCase(handoffInput))?.owner, { kind: "human", id: "seller" });
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1",
    events: [{ ...delivery, status: "delivered", timestampMs: delivery.timestampMs + 1 }] });
  assert.equal((await getCommercialAction(actionTarget))?.status, "delivered");
  const transferId = `handoff-${actionTarget.actionId}`;
  const handoffChat = (await adminDb.collection("chats").doc(handoffInput.caseId).get()).data();
  assert.equal(handoffChat?.assignedTo, "seller");
  assert.equal(handoffChat?.ownerName, "Vendedora");
  assert.equal((await adminDb.collection("chat_state").doc(`${tenantId}_${handoffInput.caseId}`).get())
    .data()?.humanOwnerUserId, "seller");
  const packet = await getCommercialHandoffPacket({ tenantId, caseId: handoffInput.caseId,
    transferId }, adminDb);
  assert.equal(packet?.latestCustomerRequest?.text, "Quero saber mais sobre a opção");
  assert.equal(packet?.latestCustomerRequest?.sourceId, `incoming-${handoffInput.caseId}`);
  assert.equal(packet?.reasonIsInterpretation, true);
  assert.deepEqual(packet?.to, { kind: "human", id: "seller" });
  assert.equal(packet?.recentMessages.length, 2);
  assert.equal((await getCurrentCommercialHandoffPacket({ tenantId,
    caseId: handoffInput.caseId }, adminDb))?.transferId, transferId);
  assert.equal((await applyCommercialDecision({ tenantId, caseId: handoffInput.caseId,
    sourceId: `incoming-${handoffInput.caseId}` })).status, "duplicate");
  const inaccessible = await ready(`handoff-personal-${suffix}`);
  await adminDb.collection("tenant_channels").doc("channel-1").update({
    channelScope: "personal", ownerUserId: "another-seller" });
  await assert.rejects(() => coordinateCommercialCase(inaccessible, async () => ({ model: "fake", candidate: {
    outcome: "handoff" as const, fieldId: "", roleId: "sales", request: "",
    reason: "Cliente pediu uma pessoa" } })), /handoff_channel_access_denied/);
  assert.deepEqual((await getCommercialCase({ tenantId, caseId: inaccessible.caseId }))?.owner, owner);
  assert.equal((await adminDb.collection("chats").doc(inaccessible.caseId).get()).data()?.assignedTo, undefined);
  await adminDb.collection("tenant_channels").doc("channel-1").update({ channelScope: "shared" });
  assert.equal((await coordinateCommercialCase(inaccessible, async () => {
    throw new Error("selected decision must be reused");
  })).application.status, "applied");
  await transferCommercialCase({ tenantId, caseId: handoffInput.caseId, transferId: "return-to-agent",
    expectedVersion: (await getCommercialCase({ tenantId, caseId: handoffInput.caseId }))!.version,
    to: owner, reason: "Retomar atendimento" });
  assert.equal(await getCurrentCommercialHandoffPacket({ tenantId,
    caseId: handoffInput.caseId }, adminDb), null);
  assert.equal((await adminDb.collection("chats").doc(handoffInput.caseId).get()).data()?.assignedTo, null);
  assert.equal((await adminDb.collection("chat_state").doc(`${tenantId}_${handoffInput.caseId}`).get())
    .data()?.humanOwnerUserId, null);
});

test("a new customer message invalidates the handoff packet before ownership changes", async () => {
  const input = await ready(`handoff-stale-${suffix}`);
  const selected = await selectNextCommercialWork(input, async () => ({ model: "fake", candidate: {
    outcome: "handoff" as const, fieldId: "", roleId: "sales", request: "",
    reason: "Cliente pediu uma pessoa" } }));
  const newerMessageId = `newer-${input.caseId}`;
  messages.push(newerMessageId);
  await adminDb.collection("messages").doc(newerMessageId).set({ tenantId, chatId: input.caseId,
    sender: "client", text: "Na verdade, quero outra coisa" });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: newerMessageId,
    kind: "customer_message", referenceId: newerMessageId });
  await assert.rejects(() => applyCommercialDecision({ tenantId, caseId: input.caseId,
    sourceId: selected.sourceId }), /stale_case_version/);
  assert.deepEqual((await getCommercialCase({ tenantId, caseId: input.caseId }))?.owner, owner);
  assert.equal(await getCommercialHandoffPacket({ tenantId, caseId: input.caseId,
    transferId: `decision-${hash(selected.sourceId)}` }, adminDb), null);
});

test("handoff receipt commits its recovery before assignment and the worker transfers once without resending", async () => {
  const input = await ready(`handoff-recovery-${suffix}`, "Quero falar com alguém sobre a camisa do Galo");
  const selected = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "handoff" as const, fieldId: "", roleId: "sales", request: "", reason: "Cliente pediu atendimento humano" } }));
  const target = { tenantId, caseId: input.caseId, actionId: selected.application.resultId };
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    await claimCommercialAction(target);
    await recordCommercialActionReceipt({ ...target, receiptId: "test-timeout", status: "uncertain",
      provider: "evolution", providerReference: "test-no-external-id", channelId: "channel-1", phoneNumberId: "phone-1" });
    assert.deepEqual((await getCommercialCase(input))?.owner, owner);
    const repair = commercialRepairRef({ ...target, kind: "deferred_handoff" });
    assert.equal((await repair.get()).get("status"), "pending");
    await runCommercialRepairPass({ tenantId });
    assert.equal((await repair.get()).get("status"), "resolved");
    assert.equal((await getCommercialAction(target))?.status, "uncertain");
    assert.deepEqual((await getCommercialCase(input))?.owner, { kind: "human", id: "seller" });
    const transfer = await getCurrentCommercialHandoffPacket(input);
    assert.equal(transfer?.latestCustomerRequest?.text, "Quero falar com alguém sobre a camisa do Galo");
    assert.equal((await adminDb.collection("messages").doc(hash(tenantId, input.caseId, target.actionId, "outbound")).get()).exists,
      false);
    const transferredVersion = (await getCommercialCase(input))!.version;
    await runCommercialRepairPass({ tenantId });
    assert.equal((await getCommercialCase(input))?.version, transferredVersion);
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("an unavailable channel leaves the customer notice failed and still assigns the team", async () => {
  const input = await ready(`handoff-no-channel-${suffix}`);
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    const result = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => ({ model: "fake", candidate: { outcome: "handoff", fieldId: "", roleId: "sales",
        request: "", reason: "Solicitação comercial sem resposta disponível" } }),
      sendText: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => null, sendText: async () => assert.fail("unverified channel cannot send"),
      }),
    });
    assert.equal(result.status, "action_processed");
    assert.equal(result.sendStatus, "failed_preflight");
    assert.equal((await getCommercialAction({ ...input, actionId: result.actionId }))?.status, "failed");
    assert.deepEqual((await getCommercialCase(input))?.owner, { kind: "human", id: "seller" });
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("a stopped worker is recovered after the dispatch fence expires without another provider attempt", async () => {
  const input = await ready(`handoff-expired-worker-${suffix}`);
  const selected = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "handoff" as const, fieldId: "", roleId: "sales", request: "", reason: "Cliente pediu um vendedor" } }));
  const target = { tenantId, caseId: input.caseId, actionId: selected.application.resultId };
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    await claimCommercialAction(target);
    const recovery = commercialRepairRef({ ...target, kind: "deferred_handoff" });
    assert.equal((await recovery.get()).get("status"), "pending");
    await runCommercialRepairPass({ tenantId });
    assert.equal((await getCommercialAction(target))?.status, "dispatching");
    assert.deepEqual((await getCommercialCase(input))?.owner, owner);
    await commercialProviderDispatchFenceRef({ tenantId, chatId: input.caseId }).update({ expiresAtMs: Date.now() - 1 });
    await runCommercialRepairPass({ tenantId });
    assert.equal((await recovery.get()).get("status"), "resolved");
    assert.equal((await getCommercialAction(target))?.status, "uncertain");
    assert.deepEqual((await getCommercialCase(input))?.owner, { kind: "human", id: "seller" });
    await assert.rejects(() => executeCommercialTextAction(target), /text_action_not_ready/);
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("a specialist result becomes the next decision source without reusing the old customer decision", async () => {
  const input = await ready(`catalog-return-${suffix}`);
  const first = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "request_specialist" as const, fieldId: "", roleId: "catalog",
    request: "Consultar camisa do Galo", reason: "" } }));
  assert.equal((await getCommercialCase({ tenantId, caseId: input.caseId }))?.workflow?.state,
    "awaiting_specialist");
  await adminDb.collection("ecommerce_connections").doc(connectionId).set(shopifyConnection);
  const lookup = await runCatalogSpecialistTask({ tenantId, caseId: input.caseId,
    taskId: first.application.resultId, connectionId, searchQuery: "Atlético Mineiro" }, adminDb,
  async () => ({ source: "shopify_live", connectionId, checkedAt: new Date().toISOString(),
    currency: "BRL", productsComplete: true, products: [] }));
  assert.equal(lookup.status, "completed");
  assert.equal((await getCommercialCase({ tenantId, caseId: input.caseId }))?.workflow?.state, "triage");
  const next = await coordinateCommercialCase(input, async ({ context }) => {
    assert.equal(context.events.at(-1)?.kind, "specialist_result");
    assert.equal(context.events.at(-1)?.specialistResult?.searchState, "no_results");
    return { model: "fake", candidate: { outcome: "ask_field" as const, fieldId: "size",
      roleId: "", request: "", reason: "" } };
  });
  assert.equal(next.application.status, "applied");
  assert.notEqual(next.application.resultId, first.application.resultId);
  const action = await getCommercialAction({ tenantId, caseId: input.caseId, actionId: next.application.resultId });
  assert.equal(action?.text, "Qual tamanho você procura?");
  const newMessageId = `changed-request-${input.caseId}`;
  messages.push(newMessageId);
  await adminDb.collection("messages").doc(newMessageId).set({ tenantId, chatId: input.caseId,
    sender: "client", text: "Na verdade quero camisa do Flamengo" });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: newMessageId,
    kind: "customer_message", referenceId: newMessageId });
  const changed = await coordinateCommercialCase(input, async ({ context }) => {
    assert.equal(context.events.at(-1)?.sourceId, newMessageId);
    return { model: "fake", candidate: { outcome: "wait" as const, fieldId: "", roleId: "",
      request: "", reason: "A consulta anterior não cobre o novo pedido" } };
  });
  assert.equal(changed.decision.sourceId, newMessageId);
  assert.equal((await getCommercialCase({ tenantId, caseId: input.caseId }))?.workflow?.state, "blocked");
});

test("catalog result creates one bounded choice message, never a product photo", async () => {
  const input = await ready(`catalog-options-${suffix}`);
  const first = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "request_specialist" as const, fieldId: "", roleId: "catalog",
    request: "Consultar camisa do Galo", reason: "" } }));
  await adminDb.collection("ecommerce_connections").doc(connectionId).set(shopifyConnection);
  await runCatalogSpecialistTask({ tenantId, caseId: input.caseId, taskId: first.application.resultId,
    connectionId, searchQuery: "Atlético Mineiro" }, adminDb, async () => ({ source: "shopify_live",
    connectionId, checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
    products: [{ id: "gid://shopify/Product/1", name: "Camisa Atlético Mineiro", status: "ACTIVE",
      description: "", imageUrl: "https://example.com/product.jpg",
      onlineStoreUrl: "https://example.com/products/atletico", variantsComplete: true, variants: [] }] }));
  const next = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "present_catalog_candidates" as const, fieldId: "", roleId: "", request: "", reason: "" } }));
  assert.equal(next.decision.outcome, "present_catalog_candidates");
  const action = await getCommercialAction({ tenantId, caseId: input.caseId, actionId: next.application.resultId });
  assert.equal(action?.kind, "send_text");
  assert.match(action?.text || "", /1\. Camisa Atlético Mineiro/);
  assert.doesNotMatch(action?.text || "", /product\.jpg|foto|estoque/);
  assert.equal((await coordinateCommercialCase(input, async () => { throw new Error("duplicate model call"); }))
    .application.status, "duplicate");
});

test("a size named in the first request survives confirmation, live stock, photo and checkout", async () => {
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  const productId = "gid://shopify/Product/40";
  await adminDb.collection("ecommerce_connections").doc(connectionId).set(shopifyConnection);
  await seedCommercialOsExecutionCertificate(tenantId);
  const resolveChannel = async () => ({ id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution" as const,
    phoneNumberId: "phone-1", accessToken: "test" });
  try {
    for (const scenario of ["available", "sold-out", "absent-size", "absent-no-stock", "multiple-colors"] as const) {
      const input = await ready(`stated-size-${scenario}-${suffix}`, "Quero a camisa do Galo no tamanho G.");
      const messageId = (key: string) => `${key}-${input.caseId}`;
      const customerText = async (key: string, text: string) => {
        const id = messageId(key);
        messages.push(id);
        await adminDb.collection("messages").doc(id).set({ tenantId, chatId: input.caseId, sender: "client", text });
        await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: id, kind: "customer_message", referenceId: id });
      };
      const variant = (id: number, size: string, color: string, stock: number) => ({
        id: `gid://shopify/ProductVariant/${id}`, title: `${size} / ${color}`, sku: "", price: "219.90",
        options: [{ name: "Tamanho", value: size }, { name: "Cor", value: color }], availableForSale: stock > 0,
        inventoryQuantity: stock, sellableOnlineQuantity: stock, inventoryPolicy: "DENY" as const,
        availability: stock ? "in_stock" as const : "out_of_stock" as const,
      });
      const sizeAbsent = scenario === "absent-size" || scenario === "absent-no-stock";
      const alternativeStock = scenario === "absent-no-stock" ? 0 : 1;
      const selectedVariant = variant(41, "G", "Preta", scenario === "sold-out" ? 0 : 2);
      let requestedPhotoVariantId = selectedVariant.id;
      let refreshedMediumStock = alternativeStock;
      let refreshedMediumPrice = "219.90";
      const exactCatalog = () => ({ source: "shopify_live" as const, connectionId, checkedAt: new Date().toISOString(),
        currency: "BRL", productsComplete: true, products: [{ id: productId, name: "Camisa Atlético Mineiro",
          status: "ACTIVE", description: "", imageUrl: null, onlineStoreUrl: "https://loja.example.com/products/atletico",
          variantsComplete: true, variants: [...(sizeAbsent ? [] : [selectedVariant]),
            { ...variant(42, "M", "Preta", refreshedMediumStock), price: refreshedMediumPrice },
            variant(43, "GG", "Preta", alternativeStock),
            ...(scenario === "multiple-colors" ? [variant(44, "G", "Branca", 3)] : [])] }] });
      const texts: string[] = [], photos: string[] = [];
      const options: NonNullable<Parameters<typeof runCommercialCaseCycle>[1]> = {
        extractMemory: async () => ({ status: "skipped", count: 0 }),
        selectModel: async ({ context }) => {
          assert.equal(context.events.findLast((event) => event.kind === "customer_message")?.message?.text,
            "Quero a camisa do Galo no tamanho G.");
          return { model: "fake", candidate: { outcome: "request_specialist", roleId: "catalog",
            request: "Consultar a camisa do Galo", fieldId: "", reason: "" } };
        },
        runCatalogTask: (task) => runPendingCatalogTask(task, {
          interpret: async () => "Camisa Atlético Mineiro",
          lookup: async ({ query }) => {
            assert.equal(query, "Camisa Atlético Mineiro");
            return exactCatalog();
          },
          lookupAlternatives: async (target) => {
            assert.deepEqual(target, { tenantId, connectionId, productId });
            return exactCatalog();
          },
          lookupVariantMedia: async (target) => {
            assert.deepEqual(target, { tenantId, connectionId, productId, variantId: requestedPhotoVariantId });
            return { source: "shopify_variant_media", connectionId, productId, variantId: requestedPhotoVariantId,
              checkedAt: new Date().toISOString(), variantFound: true, mediaComplete: true,
              images: [{ mediaId: `gid://shopify/MediaImage/${requestedPhotoVariantId.split("/").at(-1)}`,
                url: requestedPhotoVariantId === selectedVariant.id ? "https://example.com/g-preta.jpg" : "https://example.com/m-preta.jpg" }] };
          },
          lookupPurchase: async (target) => {
            assert.deepEqual(target, { tenantId, connectionId, productId });
            return exactCatalog();
          },
        }),
        sendText: async (target) => {
          const result = await executeCommercialTextAction(target, { resolveChannel, sendText: async (_channel, { text }) => {
            texts.push(text);
            return { provider: "evolution", externalMessageId: messageId(`sent-${texts.length}`), payload: {} };
          } });
          if (result.status === "accepted") messages.push(hash(tenantId, input.caseId, target.actionId, "outbound"));
          return result;
        },
        sendMedia: async (target) => {
          const result = await executeCommercialMediaAction(target, { resolveChannel, sendMedia: async (_channel, media) => {
            photos.push(media.mediaUrl || "");
            return { provider: "evolution", externalMessageId: messageId(`photo-${photos.length}`), payload: {} };
          } });
          if (result.status === "accepted") messages.push(result.messageId);
          return result;
        },
      };
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      assert.equal((await getCommercialCaseContext(input)).catalogVariantSelections.length, 0);
      if (sizeAbsent) {
        await customerText("choose-product", "1");
        const reply = await runCommercialCaseCycle(input, options);
        assert.equal(reply.status, "action_processed");
        assert.match(texts[1], /tamanho G não aparece para esse modelo/);
        assert.equal((await getCommercialCaseContext(input)).catalogVariantSelections.length, 0);
        if (scenario === "absent-no-stock") {
          assert.match(texts[1], /não encontrei outra variante comprável/);
          assert.deepEqual((await getCommercialCase(input))?.owner, { kind: "human", id: "seller" });
          continue;
        }
        assert.match(texts[1], /M \/ Preta.*em estoque/);
        assert.match(texts[1], /GG \/ Preta.*em estoque/);
        await customerText("choose-other-size", "A preta no tamanho M");
        assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
        const alternative = (await getCommercialCaseContext(input)).catalogVariantSelections.at(-1);
        assert.equal(alternative?.variantId, "gid://shopify/ProductVariant/42");
        assert.match(texts[2], /M \/ Preta está em estoque/);
        continue;
      }
      let stockReplyIndex = 1;
      if (scenario === "multiple-colors") {
        assert.doesNotMatch(texts[0], /responder sim/i);
        await customerText("choose-product", "1");
        assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
        assert.match(texts[1], /G \/ Preta\n2\. G \/ Branca/);
        assert.match(texts[1], /ou dizer a cor/);
        assert.doesNotMatch(texts[1], /M \/ Preta/);
        assert.equal((await getCommercialCaseContext(input)).catalogVariantSelections.length, 0);
        await customerText("confirm-color", "Quero a preta, por favor!");
        stockReplyIndex = 2;
      } else {
        assert.match(texts[0], /Camisa Atlético Mineiro na versão G \/ Preta.*responder sim/i);
        assert.match(texts[0], scenario === "sold-out" ? /sem estoque/ : /em estoque/);
        await customerText("confirm-size", "Sim");
      }
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      const confirmed = (await getCommercialCaseContext(input)).catalogVariantSelections.at(-1);
      assert.equal(confirmed?.variantId, selectedVariant.id);
      assert.equal(scenario === "multiple-colors" ? confirmed?.optionReplyConfirmed : confirmed?.requestedSizeConfirmed, true);
      if (scenario === "sold-out") {
        assert.match(texts[1], /G \/ Preta está sem estoque/);
        assert.match(texts[1], /M \/ Preta.*em estoque/);
        assert.doesNotMatch(texts[1], /https?:/);
        await customerText("alternative-size-and-color", "A preta no tamanho M");
        assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
        const alternative = (await getCommercialCaseContext(input)).catalogVariantSelections.at(-1);
        assert.equal(alternative?.variantId, "gid://shopify/ProductVariant/42");
        assert.match(texts[2], /M \/ Preta está em estoque/);
        continue;
      }
      assert.match(texts[stockReplyIndex], /G \/ Preta está em estoque.*R\$\s*219,90/);
      await customerText("request-photo", "Pode me mandar uma foto?");
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      assert.deepEqual(photos, ["https://example.com/g-preta.jpg"]);
      await customerText("request-link", "Manda o link");
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      assert.match(texts[stockReplyIndex + 1], /products\/atletico\?variant=41/);

      refreshedMediumStock = scenario === "multiple-colors" ? 0 : 3;
      refreshedMediumPrice = "249.90";
      await customerText("ask-another-size", "E essa camisa tem no tamanho M?");
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      assert.equal((await getCommercialCaseContext(input)).catalogVariantSelections.at(-1)?.variantId, selectedVariant.id);
      const sizeReply = texts[stockReplyIndex + 2];
      if (!refreshedMediumStock) {
        assert.match(sizeReply, /O tamanho M está sem estoque neste modelo/);
        assert.match(sizeReply, /GG \/ Preta.*em estoque/);
        assert.doesNotMatch(sizeReply, /M \/ Preta —/);
        continue;
      }
      assert.match(sizeReply, /Camisa Atlético Mineiro no tamanho M/);
      assert.match(sizeReply, /M \/ Preta — BRL 249\.90 \(em estoque\)/);
      assert.doesNotMatch(sizeReply, /GG \/ Preta|Flamengo/);
      await customerText("choose-new-size", "1");
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      requestedPhotoVariantId = "gid://shopify/ProductVariant/42";
      assert.equal((await getCommercialCaseContext(input)).catalogVariantSelections.at(-1)?.variantId, requestedPhotoVariantId);
      await customerText("new-size-photo", "Pode me mandar uma foto?");
      assert.equal((await runCommercialCaseCycle(input, options)).status, "action_processed");
      assert.deepEqual(photos, ["https://example.com/g-preta.jpg", "https://example.com/m-preta.jpg"]);
    }
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("a numeric reply selects only the product from the exact accepted offer", async () => {
  const input = await ready(`catalog-choice-${suffix}`);
  const task = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "request_specialist" as const, fieldId: "", roleId: "catalog",
    request: "Consultar camisas", reason: "" } }));
  await adminDb.collection("ecommerce_connections").doc(connectionId).set(shopifyConnection);
  await runCatalogSpecialistTask({ tenantId, caseId: input.caseId, taskId: task.application.resultId,
    connectionId, searchQuery: "camisa" }, adminDb, async () => ({ source: "shopify_live", connectionId,
    checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
    products: ["Atlético", "Flamengo"].map((name, index) => ({ id: `gid://shopify/Product/${index + 1}`,
      name: `Camisa ${name}`, status: "ACTIVE", description: "", imageUrl: "https://example.com/photo.jpg",
      onlineStoreUrl: null, variantsComplete: true, variants: ["P", "G"].map((size, variantIndex) => ({
        id: `gid://shopify/ProductVariant/${(index + 1) * 10 + variantIndex}`, title: size,
        sku: "", price: "199.90", options: [{ name: "Tamanho", value: size }], availableForSale: true,
        inventoryQuantity: 2, sellableOnlineQuantity: 2, inventoryPolicy: "DENY", availability: "in_stock" as const })) })) }));
  const offer = await coordinateCommercialCase(input, async () => ({ model: "fake", candidate: {
    outcome: "present_catalog_candidates" as const, fieldId: "", roleId: "", request: "", reason: "" } }));
  const offerSourceId = offer.decision.sourceId;
  const actionId = offer.application.resultId;
  const caseRef = adminDb.collection("commercial_cases_v1").doc(hash(tenantId, input.caseId));
  await caseRef.collection("actions").doc(hash(actionId)).update({ status: "accepted" });
  const outboundMessageId = hash(tenantId, input.caseId, actionId, "outbound");
  messages.push(outboundMessageId);
  const offerText = (await getCommercialAction({ tenantId, caseId: input.caseId, actionId }))?.text;
  await adminDb.collection("messages").doc(outboundMessageId).set({ tenantId, chatId: input.caseId,
    sender: "agent", aiGenerated: true, text: offerText, commercialActionId: actionId });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: `message:${outboundMessageId}`,
    kind: "assistant_message", referenceId: outboundMessageId });
  const replyId = `choice-${input.caseId}`;
  messages.push(replyId);
  await adminDb.collection("messages").doc(replyId).set({ tenantId, chatId: input.caseId,
    sender: "client", text: "2" });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: replyId,
    kind: "customer_message", referenceId: replyId });
  const continued = await coordinateCommercialCase(input, async ({ context }) => {
    assert.equal(context.catalogSelections.at(-1)?.productId, "gid://shopify/Product/2");
    return { model: "fake", candidate: { outcome: "present_catalog_variants" as const, fieldId: "", roleId: "",
      request: "", reason: "" } };
  });
  assert.equal(continued.decision.outcome, "present_catalog_variants");
  const variantAction = await getCommercialAction({ tenantId, caseId: input.caseId,
    actionId: continued.application.resultId });
  assert.match(variantAction?.text || "", /1\. P\n2\. G/);
  await caseRef.collection("actions").doc(hash(continued.application.resultId)).update({ status: "accepted" });
  const variantOutboundId = hash(tenantId, input.caseId, continued.application.resultId, "outbound");
  messages.push(variantOutboundId);
  await adminDb.collection("messages").doc(variantOutboundId).set({ tenantId, chatId: input.caseId,
    sender: "agent", aiGenerated: true, text: variantAction?.text,
    commercialActionId: continued.application.resultId });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: `message:${variantOutboundId}`,
    kind: "assistant_message", referenceId: variantOutboundId });
  const variantReplyId = `variant-choice-${input.caseId}`;
  messages.push(variantReplyId);
  await adminDb.collection("messages").doc(variantReplyId).set({ tenantId, chatId: input.caseId,
    sender: "client", text: "1" });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: variantReplyId,
    kind: "customer_message", referenceId: variantReplyId });
  const mediaTask = await coordinateCommercialCase(input, async ({ context }) => {
    assert.equal(context.catalogVariantSelections.at(-1)?.productId, "gid://shopify/Product/2");
    assert.equal(context.catalogVariantSelections.at(-1)?.variantId, "gid://shopify/ProductVariant/20");
    assert.equal(context.catalogVariantSelections.at(-1)?.status, "variant_selected_media_unverified");
    return { model: "fake", candidate: { outcome: "request_specialist" as const, fieldId: "", roleId: "catalog",
      request: "Consultar a foto da variante selecionada", reason: "" } };
  });
  const media = await runPendingCatalogTask({ tenantId, caseId: input.caseId,
    taskId: mediaTask.application.resultId }, { db: adminDb,
    lookupVariantMedia: async ({ connectionId: selected, productId, variantId }) => {
      assert.equal(selected, connectionId);
      assert.equal(productId, "gid://shopify/Product/2");
      assert.equal(variantId, "gid://shopify/ProductVariant/20");
      return { source: "shopify_variant_media", connectionId: selected, productId, variantId,
        checkedAt: new Date().toISOString(), variantFound: true, mediaComplete: true,
        images: [{ mediaId: "gid://shopify/MediaImage/99", url: "https://example.com/variant-20.jpg" }] };
    },
    interpret: async () => { throw new Error("media task must not reinterpret the product reply"); },
  });
  assert.equal(media.evidence.source, "shopify_variant_media");
  if (media.evidence.source === "shopify_variant_media") {
    assert.equal(media.evidence.mediaState, "images");
  }
  const mediaContext = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
  assert.equal(mediaContext.events.at(-1)?.specialistResult?.source, "shopify_variant_media");
  const mediaVersion = (await getCommercialCase({ tenantId, caseId: input.caseId }))?.version;
  assert.equal(typeof mediaVersion, "number");
  const imageDecision = await coordinateCommercialCase(input, async ({ context }) => {
    assert.equal(context.events.at(-1)?.specialistResult?.source, "shopify_variant_media");
    return { model: "fake", candidate: { outcome: "present_catalog_media" as const,
      fieldId: "", roleId: "", request: "", reason: "" } };
  });
  assert.equal(imageDecision.decision.outcome, "present_catalog_media");
  assert.equal(imageDecision.application.status, "applied");
  const imageActionId = imageDecision.application.resultId;
  const imageIntent = await getCommercialAction({ tenantId, caseId: input.caseId, actionId: imageActionId });
  assert.equal(imageIntent?.caseVersion, (mediaVersion as number) + 1);
  assert.equal(imageIntent?.kind, "send_media");
  const firstProof = imageIntent?.catalogMediaProof;
  assert.ok(firstProof?.source === "shopify_variant_media");
  assert.equal(firstProof.variantId, "gid://shopify/ProductVariant/20");
  assert.equal((await coordinateCommercialCase(input, async () => { throw new Error("must not reselect"); }))
    .application.status, "duplicate");
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  let attempts = 0, request: unknown;
  const sentPhotoUrls: string[] = [];
  const gateway = createServer(async (req, res) => {
    attempts++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    request = { path: req.url, method: req.method, token: req.headers.apikey, payload };
    sentPhotoUrls.push(payload.media);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      key: { id: attempts === 1 ? "wamid-variant-20" : `wamid-variant-20-photo-${attempts}` },
    }));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  try {
    const dispatched = await executeCommercialMediaAction({ tenantId, caseId: input.caseId,
      actionId: imageActionId }, { resolveChannel: async () => ({ id: "channel-1", tenantId,
        source: "tenant_channel", provider: "evolution", phoneNumberId: "phone-1", accessToken: "test",
        gatewayEndpoint: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, sessionId: "qa-catalog" }) });
    assert.equal(dispatched.status, "accepted");
    assert.equal(attempts, 1);
    assert.deepEqual(request, { path: "/message/sendMedia/qa-catalog", method: "POST", token: "test",
      payload: { number: "5531999999999", mediatype: "image", media: "https://example.com/variant-20.jpg", caption: "" } });
    if (dispatched.status === "accepted") {
      messages.push(dispatched.messageId);
      const projected = (await adminDb.collection("messages").doc(dispatched.messageId).get()).data();
      assert.equal(projected?.type, "image");
      assert.equal(projected?.mediaUrl, "https://example.com/variant-20.jpg");
      assert.equal(projected?.catalogVariantId, "gid://shopify/ProductVariant/20");
      await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
        messageId: "wamid-variant-20", status: "delivered", timestampMs: Date.now(),
        recipientId: "5531999999999", errorCode: "", errorMessage: "",
      }] });
      assert.equal((await getCommercialAction({ tenantId, caseId: input.caseId,
        actionId: imageActionId }))?.status, "delivered");
    }
    await assert.rejects(() => executeCommercialMediaAction({ tenantId, caseId: input.caseId,
      actionId: imageActionId }, { sendMedia: async () => {
      attempts++;
      return { provider: "evolution", externalMessageId: "duplicate", payload: {} };
    } }), /media_action_not_ready/);
    assert.equal(attempts, 1);

    const exactLiveProduct = async ({ connectionId: store, productId }: { connectionId: string; productId: string }) => {
      assert.equal(store, connectionId);
      assert.equal(productId, "gid://shopify/Product/2");
      return { source: "shopify_live" as const, connectionId: store,
        checkedAt: new Date().toISOString(), currency: "BRL", productsComplete: true,
        products: [{ id: productId, name: "Camisa Flamengo", status: "ACTIVE", description: "",
          imageUrl: null, onlineStoreUrl: "https://loja.example.com/camisa", variantsComplete: true,
          variants: [0, 1].map((index) => ({ id: `gid://shopify/ProductVariant/${20 + index}`, title: index ? "G" : "P",
            sku: "", price: "199.90", options: [{ name: "Tamanho", value: index ? "G" : "P" }],
            availableForSale: Boolean(index), inventoryQuantity: index, sellableOnlineQuantity: index,
            inventoryPolicy: "DENY" as const, availability: index ? "in_stock" as const : "out_of_stock" as const,
          })) }] };
    };
    const addCustomerText = async (key: string, text: string) => {
      const messageId = `${key}-${input.caseId}`;
      messages.push(messageId);
      await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: input.caseId, sender: "client", text });
      await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: messageId,
        kind: "customer_message", referenceId: messageId });
    };
    const resolveChannel = async () => ({ id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution" as const,
        phoneNumberId: "phone-1", accessToken: "test",
        gatewayEndpoint: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, sessionId: "qa-catalog" });

    await addCustomerText("price-inquiry", "Quanto custa essa camisa?");
    // Use a price question with a pronoun referring to the photo, as it would appear in WhatsApp.
    const priceWork = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => assert.fail("The verified photo and live price identify this turn"),
      runCatalogTask: (task) => runPendingCatalogTask(task, { lookupAlternatives: async (lookup) => {
        const catalog = await exactLiveProduct(lookup);
        const selectedVariant = catalog.products[0].variants[0];
        Object.assign(selectedVariant, { availability: "in_stock", availableForSale: true,
          sellableOnlineQuantity: 1, price: "219.90" });
        return catalog;
      } }),
      sendText: (target) => executeCommercialTextAction(target, { resolveChannel, sendText: async (_channel, message) => {
        assert.match(message.text, /Camisa Flamengo — P está em estoque agora\. O preço cadastrado é R\$\s*219,90/);
        return { provider: "evolution", externalMessageId: `price-${suffix}`, payload: {} };
      } }),
    });
    assert.ok(priceWork.status === "action_processed");
    assert.equal(priceWork.sendStatus, "accepted");
    messages.push(hash(tenantId, input.caseId, priceWork.actionId, "outbound"));

    const pricedContext = await getCommercialCaseContext(input);
    const pricedPlan = await getActiveOperatingPlan({ tenantId });
    assert.ok(pricedPlan);
    const changeOfSubject = { version: pricedContext.version + 1, kind: "customer_message" as const,
      sourceId: "new-catalog-subject", referenceId: "new-catalog-subject", message: {
        messageId: "new-catalog-subject", text: "E a camisa do Galo?", type: "text", mediaName: null, deliveryStatus: null,
        evidenceLevel: "legacy_message_record" as const,
      } };
    const ambiguousPhotoRequest = { ...changeOfSubject, version: changeOfSubject.version + 1,
      sourceId: "ambiguous-photo-request", referenceId: "ambiguous-photo-request",
      message: { ...changeOfSubject.message, messageId: "ambiguous-photo-request", text: "Tem mais fotos?" } };
    const afterSwitch = await catalogFollowupDecision({ ...pricedContext, version: ambiguousPhotoRequest.version,
      events: [...pricedContext.events, changeOfSubject, ambiguousPhotoRequest] }, ambiguousPhotoRequest, pricedPlan.plan, input.roleId);
    assert.equal(afterSwitch?.outcome, "clarify");
    assert.ok(afterSwitch?.outcome === "clarify" && afterSwitch.text === "De qual produto você quer ver mais fotos?");

    const pickupRequest = { ...changeOfSubject, sourceId: "pickup-request", referenceId: "pickup-request",
      message: { ...changeOfSubject.message, messageId: "pickup-request", text: "Posso retirar essa camisa na loja?" } };
    const pickup = await catalogFollowupDecision({ ...pricedContext, version: pickupRequest.version,
      events: [...pricedContext.events, pickupRequest] }, pickupRequest, pricedPlan.plan, input.roleId);
    assert.ok(pickup?.outcome === "handoff");
    assert.equal(pickup.humanId, "seller");
    assert.match(pickup.reason, /Camisa Flamengo \(P\).*Confirme a disponibilidade/);

    const pickupAfterSwitch = { ...pickupRequest, version: changeOfSubject.version + 1 };
    const unrelatedPickup = await catalogFollowupDecision({ ...pricedContext, version: pickupAfterSwitch.version,
      events: [...pricedContext.events, changeOfSubject, pickupAfterSwitch] }, pickupAfterSwitch, pricedPlan.plan, input.roleId);
    assert.ok(unrelatedPickup?.outcome === "clarify");
    assert.match(unrelatedPickup.text, /De qual produto/);

    const previousPickup = { ...pickupRequest, message: { ...pickupRequest.message, text: "Qual foi a retirada que combinamos?" } };
    assert.equal(await catalogFollowupDecision({ ...pricedContext, version: previousPickup.version,
      events: [...pricedContext.events, previousPickup] }, previousPickup, pricedPlan.plan, input.roleId), null);

    const photoUrl = (id: number) => id === 99 ? "https://example.com/variant-20.jpg" : `https://example.com/variant-20-${id}.jpg`;
    const requestMore = async (step: number, text: string, photoIds: number[]) => {
      await addCustomerText(`more-photo-${step}`, text);
      const lookup = await coordinateCommercialCase(input, async () => assert.fail("Known photo skips product inference"));
      assert.equal(lookup.decision.outcome, "request_specialist");
      if (lookup.decision.outcome !== "request_specialist") return;
      assert.equal(lookup.decision.taskKind, "catalog_more_variant_media");
      assert.equal(lookup.decision.selectionSourceId, variantReplyId);
      await runPendingCatalogTask({ ...input, taskId: lookup.application.resultId }, {
        lookupVariantMedia: async ({ connectionId: store, productId, variantId }) => {
          assert.equal(store, connectionId);
          assert.equal(productId, "gid://shopify/Product/2");
          assert.equal(variantId, "gid://shopify/ProductVariant/20");
          return queryShopifyVariantMedia({ connectionId: store, productId, variantId }, async () => ({
            productVariant: { id: variantId, media: { pageInfo: { hasNextPage: false }, nodes: [] },
              product: { id: productId, options: [{ name: "Tamanho" }], media: {
                pageInfo: { hasNextPage: false },
                nodes: photoIds.map((id) => ({ id: `gid://shopify/MediaImage/${id}`, image: { url: photoUrl(id) } })),
              } } },
          }));
        },
        interpret: async () => assert.fail("A follow-up must not start a fresh product search"),
      });
      return coordinateCommercialCase(input, async () => assert.fail("Choose only unused photos from the lookup"));
    };
    const gallery = [99, 100, 101, 102, 103];
    const nextPhoto = await requestMore(1, "Tem mais fotos?", gallery);
    assert.ok(nextPhoto?.decision.outcome === "present_catalog_media");
    assert.equal(nextPhoto.decision.mediaId, "gid://shopify/MediaImage/100");
    assert.deepEqual(nextPhoto.decision.remainingMediaIds, gallery.slice(2).map((id) => `gid://shopify/MediaImage/${id}`));
    const sendPhoto: typeof executeCommercialMediaAction = async (target) => {
      const response = await executeCommercialMediaAction(target, { resolveChannel });
      if (response.status === "accepted") messages.push(response.messageId);
      return response;
    };
    const runPhotoCycle = (target: Parameters<typeof runCommercialCaseCycle>[0]) => runCommercialCaseCycle(target, {
      selectModel: async () => assert.fail("The existing photo evidence determines which images to send"),
      sendMedia: sendPhoto,
    });
    const sentNext = await runPhotoCycle(input);
    assert.ok(sentNext.status === "action_processed");
    assert.equal(sentNext.sendStatus, "accepted");
    assert.deepEqual(sentPhotoUrls, gallery.slice(0, 4).map(photoUrl));
    assert.equal((await runQueuedCommercialCaseWork(input, { runCycle: runPhotoCycle })).caseStatus, "action_processed");
    assert.deepEqual(sentPhotoUrls, gallery.map(photoUrl));
    await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
      messageId: "wamid-variant-20-photo-2", status: "delivered", timestampMs: Date.now(),
      recipientId: "5531999999999", errorCode: "", errorMessage: "",
    }] });
    assert.equal((await getCommercialAction({ ...input, actionId: nextPhoto.application.resultId }))?.status, "delivered");
    const sentHistory = await getCommercialCaseContext(input);
    const priorLookup = sentHistory.events.find((event) => event.sourceId === nextPhoto.decision.sourceId);
    const currentPlan = await getActiveOperatingPlan({ tenantId });
    assert.ok(priorLookup && currentPlan);
    const exhausted = await catalogFollowupDecision(sentHistory, priorLookup, currentPlan.plan, input.roleId);
    assert.equal(exhausted?.outcome, "present_catalog_media_exhausted");
    assert.equal(attempts, 5);

    const restarted = await requestMore(3, "Pode mandar as outras fotos?", [104, 105]);
    assert.ok(restarted?.decision.outcome === "present_catalog_media");
    const acceptedOnRestart = { ...input, actionId: restarted.application.resultId };
    await claimCommercialAction(acceptedOnRestart);
    await recordCommercialActionReceipt({ ...acceptedOnRestart, receiptId: "provider-accepted", status: "accepted",
      provider: "evolution", providerReference: "confirmed-before-restart", channelId: "channel-1", phoneNumberId: "phone-1" });
    const pendingMessageId = hash(tenantId, input.caseId, acceptedOnRestart.actionId, "outbound");
    messages.push(pendingMessageId);
    assert.equal((await adminDb.collection("messages").doc(pendingMessageId).get()).exists, false);
    assert.equal((await runQueuedCommercialCaseWork(input, { runCycle: runPhotoCycle })).caseStatus, "action_processed");
    assert.equal((await adminDb.collection("messages").doc(pendingMessageId).get()).get("mediaUrl"), photoUrl(104));
    assert.deepEqual(sentPhotoUrls, [...gallery, 105].map(photoUrl));

    const timeout = await requestMore(4, "Tem mais fotos?", [106, 107]);
    assert.ok(timeout?.decision.outcome === "present_catalog_media");
    const attemptsAfterTimeout: string[] = [];
    const runUncertainCycle = (target: Parameters<typeof runCommercialCaseCycle>[0]) => runCommercialCaseCycle(target, {
      selectModel: async () => assert.fail("The existing photo task decides what to send"),
      sendMedia: async (target) => {
        const sent = await executeCommercialMediaAction(target, { resolveChannel, sendMedia: async (_channel, media) => {
          attemptsAfterTimeout.push(media.mediaUrl || "");
          if (media.mediaUrl === photoUrl(107)) throw new Error("simulated network timeout");
          return { provider: "evolution", externalMessageId: "photo-before-timeout", payload: {} };
        } });
        if (sent.status === "accepted") messages.push(sent.messageId);
        return sent;
      },
    });
    const uncertain = await runUncertainCycle(input);
    assert.ok(uncertain.status === "action_processed");
    assert.equal(uncertain.sendStatus, "uncertain");
    assert.equal((await runQueuedCommercialCaseWork(input, { runCycle: runUncertainCycle })).status, "needs_attention");
    assert.deepEqual(attemptsAfterTimeout, [106, 107].map(photoUrl));
    await commercialProviderDispatchFenceRef({ tenantId, chatId: input.caseId }).update({ expiresAtMs: Date.now() - 1 });

    const buyMessageId = `buy-sold-out-${input.caseId}`;
    messages.push(buyMessageId);
    const largeGallery = Array.from({ length: 17 }, (_, index) => 107 + index);
    const interrupted = await requestMore(5, "Tem mais fotos?", largeGallery);
    assert.ok(interrupted?.decision.outcome === "present_catalog_media");
    assert.equal(interrupted.decision.mediaId, "gid://shopify/MediaImage/108");
    assert.deepEqual(interrupted.decision.remainingMediaIds,
      largeGallery.slice(2, 11).map((id) => `gid://shopify/MediaImage/${id}`));
    const interruption = await runCommercialCaseCycle(input, {
      sendMedia: async (target) => {
        const sent = await executeCommercialMediaAction(target, { resolveChannel, sendMedia: async (_channel, media) => {
          assert.equal(media.mediaUrl, photoUrl(108));
          await adminDb.collection("messages").doc(buyMessageId).set({ tenantId, chatId: input.caseId,
            sender: "client", text: "Quero comprar, manda o link" });
          await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: buyMessageId,
            kind: "customer_message", referenceId: buyMessageId, queueWork: true });
          return { provider: "evolution", externalMessageId: "photo-before-buy", payload: {} };
        } });
        if (sent.status === "accepted") messages.push(sent.messageId);
        return sent;
      },
    });
    assert.ok(interruption.status === "action_processed");
    assert.equal(interruption.actionId, interrupted.application.resultId);
    assert.equal((await getCommercialCaseContext(input)).events.at(-1)?.lateProjection, true);
    let purchaseChecks = 0, alternativeChecks = 0, outbound = 0;
    const cycle = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => assert.fail("The confirmed variant and causal purchase request determine this turn"),
      runCatalogTask: (task) => runPendingCatalogTask(task, {
        lookupPurchase: (lookup) => { purchaseChecks++; return exactLiveProduct(lookup); },
        lookupAlternatives: (lookup) => { alternativeChecks++; return exactLiveProduct(lookup); },
      }),
      sendText: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => ({ id: "channel-1", tenantId, source: "tenant_channel",
          provider: "evolution", phoneNumberId: "phone-1", accessToken: "test" }),
        sendText: async (_channel, message) => {
          outbound++;
          assert.match(message.text, /^A opção Camisa Flamengo — P está sem estoque\./);
          assert.match(message.text, /1\. G — BRL 199\.90 \(em estoque\)/);
          assert.doesNotMatch(message.text, /Quer que eu procure|https?:/);
          return { provider: "evolution", externalMessageId: `stock-${suffix}`, payload: {} };
        },
      }),
    });
    assert.ok(cycle.status === "action_processed");
    assert.equal(cycle.sendStatus, "accepted");
    messages.push(hash(tenantId, input.caseId, cycle.actionId, "outbound"));
    assert.deepEqual([purchaseChecks, alternativeChecks, outbound], [1, 1, 1]);
    assert.equal((await runCommercialCaseCycle(input)).status, "idle");

    const sizeMessageId = `size-asked-${input.caseId}`;
    messages.push(sizeMessageId);
    await adminDb.collection("messages").doc(sizeMessageId).set({ tenantId, chatId: input.caseId,
      sender: "client", text: "Tem tamanho G?" });
    await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: sizeMessageId,
      kind: "customer_message", referenceId: sizeMessageId });
    const sizeCycle = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => assert.fail("The size uniquely matches the previously offered Shopify variant"),
      runCatalogTask: (task) => runPendingCatalogTask(task, {
        lookupAlternatives: (lookup) => { alternativeChecks++; return exactLiveProduct(lookup); },
      }),
      sendText: (target) => executeCommercialTextAction(target, {
        resolveChannel: async () => ({ id: "channel-1", tenantId, source: "tenant_channel",
          provider: "evolution", phoneNumberId: "phone-1", accessToken: "test" }),
        sendText: async (_channel, message) => {
          outbound++;
          assert.match(message.text, /Camisa Flamengo — G está em estoque agora/);
          return { provider: "evolution", externalMessageId: `size-${suffix}`, payload: {} };
        },
      }),
    });
    assert.ok(sizeCycle.status === "action_processed");
    assert.equal(sizeCycle.sendStatus, "accepted");
    messages.push(hash(tenantId, input.caseId, sizeCycle.actionId, "outbound"));
    assert.deepEqual([purchaseChecks, alternativeChecks, outbound], [1, 2, 2]);

    await addCustomerText("more-after-size-change", "Tem mais fotos?");
    const continuedGallery = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => assert.fail("The latest verified variant keeps the same product gallery"),
      runCatalogTask: (task) => runPendingCatalogTask(task, {
        lookupVariantMedia: async ({ connectionId: store, productId, variantId }) => {
          assert.equal(store, connectionId);
          assert.equal(productId, "gid://shopify/Product/2");
          assert.equal(variantId, "gid://shopify/ProductVariant/21");
          return queryShopifyVariantMedia({ connectionId: store, productId, variantId }, async () => ({
            productVariant: { id: variantId, media: { pageInfo: { hasNextPage: false }, nodes: [] },
              product: { id: productId, options: [{ name: "Tamanho" }], media: {
                pageInfo: { hasNextPage: false },
                nodes: [99, 107, 200].map((id) => ({ id: `gid://shopify/MediaImage/${id}`, image: { url: photoUrl(id) } })),
              } } },
          }));
        },
      }),
      sendMedia: sendPhoto,
    });
    assert.ok(continuedGallery.status === "action_processed");
    assert.equal(continuedGallery.sendStatus, "accepted");
    assert.deepEqual(sentPhotoUrls, [...gallery, 105, 200].map(photoUrl));
    const newPhoto = await getCommercialAction({ ...input, actionId: continuedGallery.actionId });
    assert.equal(newPhoto?.catalogMediaProof?.source, "shopify_variant_media");
    assert.ok(newPhoto.catalogMediaProof?.source === "shopify_variant_media");
    assert.equal(newPhoto.catalogMediaProof.variantId, "gid://shopify/ProductVariant/21");
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
  const variantSelections = (await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb))
    .catalogVariantSelections;
  assert.equal(variantSelections.length, 2);
  assert.equal(variantSelections.at(-1)?.variantId, "gid://shopify/ProductVariant/21");
  assert.equal((await recordCatalogVariantSelection({ tenantId, caseId: input.caseId,
    offerSourceId: continued.decision.sourceId, customerSourceId: variantReplyId }, adminDb)).status, "duplicate");
  const repeated = await recordCatalogProductSelection({ tenantId, caseId: input.caseId,
    offerSourceId, customerSourceId: replyId }, adminDb);
  assert.equal(repeated.status, "duplicate");
  assert.equal(repeated.selection.status, "product_selected_variant_unconfirmed");
  const context = await getCommercialCaseContext({ tenantId, caseId: input.caseId }, adminDb);
  assert.equal(context.catalogSelections[0].productId, "gid://shopify/Product/2");
  const laterReplyId = `later-choice-${input.caseId}`;
  messages.push(laterReplyId);
  await adminDb.collection("messages").doc(laterReplyId).set({ tenantId, chatId: input.caseId,
    sender: "client", text: "1" });
  await recordRoutedCommercialEvent({ tenantId, chatId: input.caseId, sourceId: laterReplyId,
    kind: "customer_message", referenceId: laterReplyId });
  await assert.rejects(() => recordCatalogProductSelection({ tenantId, caseId: input.caseId,
    offerSourceId, customerSourceId: laterReplyId }, adminDb), /catalog_choice_intervening_message/);
  await assert.rejects(() => recordCatalogProductSelection({ tenantId, caseId: input.caseId,
    offerSourceId: `incoming-${input.caseId}`, customerSourceId: replyId }, adminDb), /catalog_choice_offer_unavailable/);
});

test("a Shopify connection change during a media lookup discards its result", async () => {
  const input = await ready(`lookup-race-${suffix}`);
  const caseRef = adminDb.collection("commercial_cases_v1").doc(hash(tenantId, input.caseId));
  const sourceId = `incoming-${input.caseId}`;
  const productId = "gid://shopify/Product/2", variantId = "gid://shopify/ProductVariant/20";
  const taskId = `media-lookup-${input.caseId}`;
  const connection = adminDb.collection("ecommerce_connections").doc(connectionId);
  await connection.set(shopifyConnection);
  const state = await getCommercialCase(input), active = await getActiveOperatingPlan({ tenantId });
  assert.ok(state && active);
  await caseRef.collection("catalog_variant_selections").doc(hash(sourceId)).set({
    tenantId, caseId: input.caseId, customerSourceId: sourceId, connectionId, productId, variantId,
    status: "variant_selected_media_unverified", caseVersion: state.version,
  });
  await createCommercialSpecialistTask({ ...input, taskId, sourceId, roleId: "catalog",
    taskKind: "catalog_variant_photo", selectionSourceId: sourceId, request: "Consultar a imagem da variante",
    requestedBy: owner, expectedVersion: state.version, planVersionId: active.plan.versionId, planRevision: active.revision });
  try {
    const result = await runPendingCatalogTask({ ...input, taskId }, {
      lookupVariantMedia: async (lookup) => {
        assert.equal(lookup.variantId, variantId);
        await connection.update({ storeId: "replacement-coordinator.myshopify.com" });
        return { source: "shopify_variant_media", connectionId, productId, variantId,
          checkedAt: new Date().toISOString(), variantFound: true, mediaComplete: true,
          images: [{ mediaId: "gid://shopify/MediaImage/99", url: "https://example.com/old-store.jpg" }] };
      },
    });
    assert.equal((await connection.get()).get("storeId"), "replacement-coordinator.myshopify.com");
    assert.deepEqual(result.evidence, { source: "catalog_blocked", status: "needs_attention", reasonCode: "lookup_unavailable" });
    assert.equal((await caseRef.collection("actions").get()).size, 0);
  } finally {
    await connection.set(shopifyConnection);
  }
});

for (const changed of ["variant", "shop connection"] as const) {
  test(`catalog ${changed} changed during channel resolution blocks the reserved image`, async () => {
    const input = await ready(`image-race-${changed.replace(" ", "-")}-${suffix}`);
    const caseRef = adminDb.collection("commercial_cases_v1").doc(hash(tenantId, input.caseId));
    const connection = adminDb.collection("ecommerce_connections").doc(connectionId);
    await connection.set(shopifyConnection);
    const expectedVersion = (await caseRef.get()).get("version") as number;
    const proof = { source: "shopify_variant_media" as const, taskId: "media-verify", selectionSourceId: "variant-select",
      connectionId, connectionLease: shopifyConnectionLease(connectionId, shopifyConnection),
      productId: "gid://shopify/Product/2", variantId: "gid://shopify/ProductVariant/20",
      mediaId: "gid://shopify/MediaImage/99", mediaUrl: "https://example.com/variant-20.jpg", checkedAt: new Date().toISOString() };
    const selected = caseRef.collection("catalog_variant_selections").doc(hash(proof.selectionSourceId));
    await Promise.all([
      selected.set({ tenantId, caseId: input.caseId, customerSourceId: proof.selectionSourceId, connectionId,
        productId: proof.productId, variantId: proof.variantId }),
      caseRef.collection("tasks").doc(hash(proof.taskId)).set({ tenantId, caseId: input.caseId, status: "completed",
        taskId: proof.taskId, sourceId: proof.selectionSourceId, result: { ...proof, variantFound: true, mediaComplete: true,
          mediaState: "images", images: [{ mediaId: proof.mediaId, url: proof.mediaUrl }] } }),
    ]);
    const target = { tenantId, caseId: input.caseId, actionId: "image" };
    const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
    try {
      await proposeCommercialAction({ ...target, expectedVersion, kind: "send_media", targetId: "5531999999999", requestedBy: owner,
        roleId: "reception", payloadHash: catalogMediaPayloadHash(proof), catalogMediaProof: proof });
      let checks = 0, sends = 0;
      const result = await executeCommercialMediaAction(target, {
        resolveChannel: async () => {
          if (++checks === 2) {
            if (changed === "variant") await selected.update({ variantId: "gid://shopify/ProductVariant/21" });
            else await connection.update({ authorizationVersion: "catalog-reconnected" });
          }
          return { id: "channel-1", tenantId, source: "tenant_channel", provider: "evolution", phoneNumberId: "phone-1", accessToken: "test" };
        },
        sendMedia: async () => { sends++; throw new Error("wrong variant reached the provider"); },
      });
      assert.equal(checks, 2);
      assert.equal(result.status, "failed_preflight");
      assert.equal(sends, 0);
      assert.equal((await getCommercialAction(target))?.status, "failed");
    } finally {
      await connection.set(shopifyConnection);
      if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
      else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
    }
  });
}

test("a changed company plan revokes a selected but unapplied decision", async () => {
  const input = await ready(`plan-change-${suffix}`);
  const selected = await selectNextCommercialWork(input, async () => ({ model: "fake", candidate: {
    outcome: "ask_field" as const, fieldId: "size", roleId: "", request: "", reason: "" } }));
  await createOperatingPlanVersion({ tenantId, versionId: "v2", name: "Changed coverage", businessType: "retail",
    roles: [{ roleId: "reception", assignees: [owner], actions: { send_text: "deny", send_media: "deny" } }],
    intakeFields: [{ fieldId: "size", label: "Tamanho", question: "Qual tamanho você procura?", required: true }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v2", expectedRevision: 1, activationId: "change" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await assert.rejects(() => applyCommercialDecision({ tenantId, caseId: input.caseId, sourceId: selected.sourceId }),
    /stale_decision_plan/);
  assert.equal((await getCommercialDecision({ tenantId, caseId: input.caseId, sourceId: selected.sourceId }))?.status, "stale");
  assert.equal((await getCommercialCase({ tenantId, caseId: input.caseId }))?.version, 2);
});

test("the company plan assigns a new case to its declared AI or human entry owner", async () => {
  const human = { kind: "human" as const, id: "seller" };
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await assert.rejects(() => createOperatingPlanVersion({ tenantId, versionId: "invalid-entry",
    name: "Wrong entry", businessType: "retail", roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
    ], entryAssignment: { roleId: "reception", assignee: human } }), /invalid_entry_assignment/);
  await createOperatingPlanVersion({ tenantId, versionId: "v3", name: "Explicit entry",
    businessType: "retail", roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "execute" } },
      { roleId: "sales", assignees: [human], actions: { send_text: "execute", send_media: "deny" } },
    ], entryAssignment: { roleId: "reception", assignee: owner } });
  await activateOperatingPlanVersion({ tenantId, versionId: "v3", expectedRevision: 2, activationId: "entry" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const caseId = `unowned-${suffix}`, messageId = `unowned-inbound-${suffix}`;
  chats.push(caseId); messages.push(messageId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp", channelId: "channel-1",
    contactPhone: "5531999999999" });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId,
    sender: "client", text: "Quero atendimento" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId,
    sourceId: `message:${messageId}`, kind: "customer_message", referenceId: messageId });
  assert.equal((await getCommercialCase({ tenantId, caseId }))?.owner, null);
  const assigned = await ensureCommercialEntryAssignment({ tenantId, caseId, roleId: "reception" });
  assert.equal(assigned.status, "assigned");
  assert.deepEqual(assigned.owner, owner);
  assert.equal((await ensureCommercialEntryAssignment({ tenantId, caseId,
    roleId: "reception" })).status, "already_assigned");
  assert.equal((await getCommercialCase({ tenantId, caseId }))?.version, 2);
  await createOperatingPlanVersion({ tenantId, versionId: "v4", name: "Human entry",
    businessType: "retail", roles: [
      { roleId: "reception", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "sales", assignees: [human], actions: { send_text: "execute", send_media: "deny" } },
    ], entryAssignment: { roleId: "sales", assignee: human } });
  await activateOperatingPlanVersion({ tenantId, versionId: "v4", expectedRevision: 3, activationId: "human-entry" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const humanCase = `human-unowned-${suffix}`, humanMessage = `human-inbound-${suffix}`;
  chats.push(humanCase); messages.push(humanMessage);
  await adminDb.collection("chats").doc(humanCase).set({ tenantId, channel: "whatsapp", channelId: "channel-1",
    contactPhone: "5531999999999" });
  await adminDb.collection("messages").doc(humanMessage).set({ tenantId, chatId: humanCase,
    sender: "client", text: "Quero uma pessoa" });
  await recordRoutedCommercialEvent({ tenantId, chatId: humanCase,
    sourceId: `message:${humanMessage}`, kind: "customer_message", referenceId: humanMessage });
  assert.equal((await ensureCommercialEntryAssignment({ tenantId, caseId: humanCase,
    roleId: "sales" })).owner?.kind, "human");
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  try {
    assert.equal((await runCommercialCaseCycle({ tenantId, caseId: humanCase, roleId: "sales" })).status,
      "awaiting_human");
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});

test("a supervised action waits for a person and the durable worker sends it exactly once after approval", async () => {
  await createOperatingPlanVersion({ tenantId, versionId: "v5", name: "Supervised reception",
    businessType: "retail", roles: [
      { roleId: "reception", assignees: [owner],
        actions: { send_text: "propose", send_media: "deny" } },
      { roleId: "sales", assignees: [{ kind: "human", id: "seller" }],
        actions: { send_text: "execute", send_media: "deny" } },
    ], entryAssignment: { roleId: "reception", assignee: owner },
    intakeFields: [{ fieldId: "size", label: "Tamanho",
      question: "Qual tamanho você procura?", required: true }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v5", expectedRevision: 4,
    activationId: "supervised" });
  await seedCommercialOsExecutionCertificate(tenantId);
  await Promise.all([
    adminDb.collection("tenant_users").doc(`${tenantId}_seller`).set({ tenantId,
      userId: "seller", status: "active", role: "client_agent", name: "Vendedora" }),
    adminDb.collection("tenant_channels").doc("channel-1").set({ tenantId, channelScope: "shared" }),
  ]);
  const input = await ready(`supervised-cycle-${suffix}`);
  const previousGate = process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  let providerAttempts = 0;
  try {
    const waiting = await runCommercialCaseCycle(input, {
      extractMemory: async () => ({ status: "skipped", count: 0 }),
      selectModel: async () => ({ model: "fake", candidate: { outcome: "ask_field",
        fieldId: "size", roleId: "", request: "", reason: "" } }),
      sendText: async () => { throw new Error("must_not_send_before_approval"); },
    });
    assert.equal(waiting.status, "awaiting_approval");
    assert.ok(waiting.actionId);
    assert.equal(providerAttempts, 0);
    assert.equal((await getCommercialAction({ tenantId, caseId: input.caseId,
      actionId: waiting.actionId }))?.approvalStatus, undefined);

    await reviewCommercialAction({ tenantId, caseId: input.caseId, actionId: waiting.actionId,
      decisionId: `approve-${suffix}`, reviewerId: "seller", decision: "approved",
      reason: "Pergunta e destinatário conferidos" });
    const resumed = await runQueuedCommercialCaseWork({ tenantId, caseId: input.caseId }, {
      runCycle: (target) => runCommercialCaseCycle(target, {
        extractMemory: async () => ({ status: "skipped", count: 0 }),
        selectModel: async () => { throw new Error("approved_decision_must_be_reused"); },
        sendText: (targetAction) => executeCommercialTextAction(targetAction, {
          resolveChannel: async () => ({ id: "channel-1", tenantId, source: "tenant_channel",
            provider: "evolution", phoneNumberId: "phone-1", accessToken: "test" }),
          sendText: async (_channel, message) => {
            providerAttempts++;
            assert.equal(message.text, "Qual tamanho você procura?");
            return { provider: "evolution", externalMessageId: `approved-${suffix}`, payload: {} };
          },
        }),
      }),
    });
    assert.deepEqual(resumed, { status: "completed", caseStatus: "action_processed" });
    assert.equal(providerAttempts, 1);
    assert.equal((await getCommercialAction({ tenantId, caseId: input.caseId,
      actionId: waiting.actionId }))?.status, "accepted");
    await assert.rejects(() => runQueuedCommercialCaseWork({ tenantId, caseId: input.caseId }),
      /case_work_not_claimable/);
    assert.equal(providerAttempts, 1);
  } finally {
    if (previousGate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
    else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previousGate;
  }
});
