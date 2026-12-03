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
const { commercialOsActivationRefs, suspendCommercialOsExecution } = await import("../lib/server/commercial-os/activation-readiness.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { proposeCommercialAction, getCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } =
  await import("../lib/server/commercial-os/operating-plan.ts");
const { executeCommercialTextAction, projectAcceptedCommercialTextAction } =
  await import("../lib/server/commercial-os/text-executor.ts");
const { commercialRepairRef } = await import("../lib/server/commercial-os/repair-queue.ts");
const { runCommercialRepairPass } = await import("../lib/server/commercial-os/repair-worker.ts");
const { getCommercialOperationInbox } = await import("../lib/server/commercial-os/operation-inbox.ts");
const { persistWhatsappStatusEvents } = await import("../lib/server/whatsapp-delivery-status.ts");
const { parseEvolutionWebhook } = await import("../lib/server/messaging/evolution-webhook.ts");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const tenantId = `tenant-executor-${suffix}`;
const channelId = `channel-text-${suffix}`;
const owner = { kind: "agent" as const, id: "seller" };
const phone = "5531999999999";
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const chats: string[] = [], messages: string[] = [];

async function ready(caseId: string, options: { official?: boolean; oldClientMessage?: boolean } = {}) {
  const messageId = `inbound-${caseId}`;
  chats.push(caseId); messages.push(messageId);
  await adminDb.collection("chats").doc(caseId).set({ tenantId, channel: "whatsapp", channelId,
    contactPhone: phone, lastClientMessageAt: new Date(Date.now() - (options.oldClientMessage ? 26 : 1) * 60 * 60 * 1000) });
  await adminDb.collection("messages").doc(messageId).set({ tenantId, chatId: caseId, sender: "client", text: "Oi" });
  await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `inbound:${caseId}`,
    kind: "customer_message", referenceId: messageId });
  await transferCommercialCase({ tenantId, caseId, transferId: `assign:${caseId}`, expectedVersion: 1,
    to: owner, reason: "Coverage" });
  await proposeCommercialAction({ tenantId, caseId, actionId: "reply", expectedVersion: 2, kind: "send_text",
    targetId: phone, text: "Olá, posso ajudar?", requestedBy: owner, roleId: "seller" });
  return { tenantId, caseId, actionId: "reply" };
}

const fakeChannel = (provider: "evolution" | "meta_whatsapp" = "evolution") => ({
  id: channelId, tenantId, source: "tenant_channel" as const, provider, phoneNumberId: "phone-1", accessToken: "test",
});

after(async () => {
  for (const collection of ["commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1",
    "commercial_conversation_routes_v1"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
  }
  await Promise.all([...chats.map((chatId) => adminDb.collection("chats").doc(chatId).delete()),
    ...messages.map((messageId) => adminDb.collection("messages").doc(messageId).delete()),
    adminDb.collection("tenant_channels").doc(channelId).delete(),
    adminDb.collection("tenant_settings").doc(tenantId).delete()]);
  await adminDb.recursiveDelete(adminDb.collection("commercial_os_repairs_v1").doc(tenantId));
  await adminDb.terminate();
});

test("accepted provider text appears once in the Inbox and remains attached to its case", async () => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ ai: { enabled: false },
    commercialOs: { executionEnabled: true, executor: "commercial_os" } });
  await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "Sales", businessType: "retail",
    roles: [{ roleId: "seller", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } }] });
  await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "start" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const action = await ready(`accepted-${suffix}`);
  let attempts = 0;
  const result = await executeCommercialTextAction(action, {
    resolveChannel: async () => fakeChannel(),
    sendText: async () => { attempts++; return { provider: "evolution", externalMessageId: "wamid-test-1", payload: {} }; },
  });
  assert.equal(result.status, "accepted");
  assert.equal(attempts, 1);
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  const messageId = hash(tenantId, action.caseId, action.actionId, "outbound");
  messages.push(messageId);
  const message = (await adminDb.collection("messages").doc(messageId).get()).data();
  assert.equal(message?.text, "Olá, posso ajudar?");
  assert.equal(message?.chatId, action.caseId);
  assert.equal(message?.metaMessageId, "wamid-test-1");
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "wrong-number", events: [{
    messageId: "wamid-test-1", status: "delivered", timestampMs: Date.now(), recipientId: phone,
    errorCode: "", errorMessage: "",
  }] });
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  const receipt = { messageId: "wamid-test-1", status: "delivered" as const, timestampMs: Date.now(),
    recipientId: phone, errorCode: "", errorMessage: "" };
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [receipt] });
  assert.equal((await getCommercialAction(action))?.status, "delivered");
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [receipt] });
  assert.equal((await getCommercialAction(action))?.status, "delivered");
  const newerAt = new Date(Date.now() + 60_000);
  await adminDb.collection("chats").doc(action.caseId).update({ lastMessage: "Mensagem posterior",
    lastMessageTime: newerAt, lastAgentMessageAt: newerAt });
  await projectAcceptedCommercialTextAction(action);
  const chat = (await adminDb.collection("chats").doc(action.caseId).get()).data();
  assert.equal(chat?.lastMessage, "Mensagem posterior");
  assert.equal(chat?.lastAgentMessageAt.toMillis(), newerAt.getTime());
  await assert.rejects(() => executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => { attempts++; return { provider: "evolution", externalMessageId: "unexpected", payload: {} }; } }),
  /text_action_not_ready/);
  assert.equal(attempts, 1);
  const events = await adminDb.collection("commercial_cases_v1").doc(hash(tenantId, action.caseId)).collection("events").get();
  assert.equal(events.docs.filter((row) => row.data().referenceId === messageId).length, 1);
});

test("unknown provider outcome does not retry or create a visible message", async () => {
  const action = await ready(`uncertain-${suffix}`);
  let attempts = 0;
  const result = await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => { attempts++; throw new Error("timeout after send"); } });
  assert.equal(result.status, "uncertain");
  assert.equal((await getCommercialAction(action))?.status, "uncertain");
  assert.equal((await adminDb.collection("messages").doc(hash(tenantId, action.caseId, action.actionId, "outbound")).get()).exists, false);
  await assert.rejects(() => executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => { attempts++; return { provider: "evolution", externalMessageId: "unexpected", payload: {} }; } }),
  /text_action_not_ready/);
  assert.equal(attempts, 1);
});

test("a late proven delivery supersedes a failure from the same WhatsApp message", async () => {
  const action = await ready(`rejected-${suffix}`);
  const sent = await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => ({ provider: "evolution", externalMessageId: "wamid-test-failed", payload: {} }) });
  assert.equal(sent.status, "accepted");
  messages.push(hash(tenantId, action.caseId, action.actionId, "outbound"));
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
    messageId: "wamid-test-failed", status: "failed", timestampMs: Date.now(), recipientId: phone,
    errorCode: "provider_rejected", errorMessage: "Could not deliver",
  }] });
  assert.equal((await getCommercialAction(action))?.status, "rejected");
  const messageRef = adminDb.collection("messages").doc(hash(tenantId, action.caseId, action.actionId, "outbound"));
  assert.equal((await messageRef.get()).get("deliveryStatus"), "failed");
  for (const status of ["read", "failed"] as const) {
    await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
      messageId: "wamid-test-failed", status, timestampMs: Date.now(), recipientId: phone, errorCode: "", errorMessage: "",
    }] });
    assert.equal((await getCommercialAction(action))?.status, "delivered");
    assert.equal((await messageRef.get()).get("deliveryStatus"), "read");
  }
});

test("delivery webhook arriving before provider acknowledgement is reconciled after projection", async () => {
  const action = await ready(`early-${suffix}`);
  const sent = await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => {
      await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
        messageId: "wamid-test-early", status: "delivered", timestampMs: Date.now(), recipientId: phone,
        errorCode: "", errorMessage: "",
      }] });
      return { provider: "evolution", externalMessageId: "wamid-test-early", payload: {} };
    } });
  assert.equal(sent.status, "accepted");
  const messageId = hash(tenantId, action.caseId, action.actionId, "outbound");
  messages.push(messageId);
  assert.equal((await getCommercialAction(action))?.status, "delivered");
  assert.equal((await adminDb.collection("messages").doc(messageId).get()).data()?.deliveryStatus, "delivered");
});

test("accepted send with failed Inbox projection creates a durable repair without resending", async () => {
  const action = await ready(`repair-${suffix}`);
  let attempts = 0;
  const result = await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(),
    sendText: async () => {
      attempts++;
      await adminDb.collection("chats").doc(action.caseId).delete();
      return { provider: "evolution", externalMessageId: "wamid-test-repair", payload: {} };
    } });
  assert.equal(result.status, "projection_pending");
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  const repairRef = commercialRepairRef({ ...action, kind: "text_projection" });
  assert.equal((await repairRef.get()).data()?.status, "pending");
  await adminDb.collection("chats").doc(action.caseId).set({ tenantId, channel: "whatsapp", channelId,
    contactPhone: phone, lastClientMessageAt: new Date(Date.now() - 60_000) });
  assert.deepEqual(await runCommercialRepairPass({ tenantId, limit: 10 }), { scanned: 1, repaired: 1, waiting: 0, failed: 0 });
  const messageId = hash(tenantId, action.caseId, action.actionId, "outbound");
  messages.push(messageId);
  assert.equal((await adminDb.collection("messages").doc(messageId).get()).data()?.metaMessageId, "wamid-test-repair");
  assert.equal((await repairRef.get()).data()?.status, "resolved");
  assert.deepEqual(await runCommercialRepairPass({ tenantId, limit: 10 }), { scanned: 1, repaired: 0, waiting: 1, failed: 0 });
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{
    messageId: "wamid-test-repair", status: "delivered", timestampMs: Date.now(), recipientId: phone,
    errorCode: "", errorMessage: "",
  }] });
  assert.deepEqual(await runCommercialRepairPass({ tenantId, limit: 10 }), { scanned: 0, repaired: 0, waiting: 0, failed: 0 });
  assert.equal(attempts, 1);
});

test("official WhatsApp window and exact channel are checked before claim", async () => {
  const outside = await ready(`outside-${suffix}`, { oldClientMessage: true });
  let attempts = 0;
  await assert.rejects(() => executeCommercialTextAction(outside, { resolveChannel: async () => fakeChannel("meta_whatsapp"),
    sendText: async () => { attempts++; return { provider: "meta_cloud", externalMessageId: "wrong", payload: {} }; } }),
  /whatsapp_service_window_closed/);
  assert.equal((await getCommercialAction(outside))?.status, "proposed");
  const wrong = await ready(`wrong-${suffix}`);
  await assert.rejects(() => executeCommercialTextAction(wrong, { resolveChannel: async () => ({ ...fakeChannel(), id: "channel-2" }),
    sendText: async () => { attempts++; return { provider: "evolution", externalMessageId: "wrong", payload: {} }; } }),
  /action_channel_changed/);
  assert.equal((await getCommercialAction(wrong))?.status, "proposed");
  assert.equal(attempts, 0);
});

test("channel changed after claim fails closed before provider contact", async () => {
  const action = await ready(`race-${suffix}`);
  let checks = 0, attempts = 0;
  const result = await executeCommercialTextAction(action, {
    resolveChannel: async () => {
      checks++;
      return checks === 2 ? { ...fakeChannel(), id: "channel-2" } : fakeChannel();
    },
    sendText: async () => { attempts++; return { provider: "evolution", externalMessageId: "wrong", payload: {} }; },
  });
  assert.equal(result.status, "failed_preflight");
  assert.equal((await getCommercialAction(action))?.status, "failed");
  assert.equal(attempts, 0);
});

test("a new request during the last channel lookup prevents sending the stale text", async () => {
  const action = await ready(`new-request-${suffix}`);
  const nextId = `new-inbound-${action.caseId}`;
  messages.push(nextId);
  let checks = 0, sends = 0;
  const result = await executeCommercialTextAction(action, {
    resolveChannel: async () => {
      if (++checks === 2) {
        await adminDb.collection("messages").doc(nextId).create({ tenantId, chatId: action.caseId, sender: "client", text: "Quero outra opção." });
        await recordRoutedCommercialEvent({ tenantId, chatId: action.caseId, sourceId: nextId,
          kind: "customer_message", referenceId: nextId });
      }
      return fakeChannel();
    },
    sendText: async () => { sends++; throw new Error("stale response reached the provider"); },
  });
  assert.equal(checks, 2);
  assert.equal(result.status, "failed_preflight");
  assert.equal(sends, 0);
  assert.equal((await getCommercialAction(action))?.status, "failed");
});

test("Evolution alternate recipient confirms both the action and the Inbox only after exact provider proof", async (t) => {
  const action = await ready(`evolution-lid-${suffix}`);
  const externalMessageId = `lid-message-${suffix}`;
  const lid = "432198765432101";
  const payload = { event: "messages.update", data: { keyId: externalMessageId, status: "DELIVERY_ACK",
    remoteJid: `${lid}@lid`, fromMe: true } };
  assert.equal(parseEvolutionWebhook({ ...payload, data: { ...payload.data, fromMe: false } }), null);
  const parsed = parseEvolutionWebhook(payload);
  assert.equal(parsed?.kind, "delivery");
  if (parsed?.kind !== "delivery") assert.fail("Expected a delivery event");
  assert.equal(parsed.recipientJid, `${lid}@lid`);
  await adminDb.collection("tenant_channels").doc(channelId).set({
    tenantId, type: "whatsapp", status: "active", provider: "evolution", phoneNumberId: "phone-1",
    accessToken: "fixture-only", metadata: { gatewayEndpoint: "http://127.0.0.1:3219", sessionId: "fixture" },
  });
  const messageId = hash(tenantId, action.caseId, action.actionId, "outbound");
  messages.push(messageId);
  const messageRef = adminDb.collection("messages").doc(messageId);
  const repairRef = commercialRepairRef({ ...action, kind: "whatsapp_receipt" });
  const event = { ...parsed, timestampMs: Date.now() };
  let sends = 0, checks = 0;
  const sent = await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(), sendText: async () => {
    sends++;
    await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [event] });
    return { provider: "evolution", externalMessageId, payload: {} };
  } });
  assert.equal(sent.status, "accepted");
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  assert.equal((await messageRef.get()).get("deliveryStatus"), "sent");
  assert.equal((await repairRef.get()).get("status"), "pending");

  let response: "wrong_phone" | "ambiguous" | "changed_receipt" | "verified" = "wrong_phone";
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== "http://127.0.0.1:3219/chat/findMessages/fixture") return originalFetch(url, init);
    checks++;
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    assert.deepEqual(JSON.parse(String(init?.body)), { where: { key: { id: externalMessageId, fromMe: true } }, page: 1, offset: 2 });
    if (response === "changed_receipt") await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1",
      events: [{ ...event, status: "read", timestampMs: event.timestampMs + 500 }] });
    const key = { id: externalMessageId, fromMe: true, remoteJid: `${lid}@lid`,
      remoteJidAlt: `${response === "wrong_phone" ? "5531999999998" : phone}@s.whatsapp.net` };
    return Response.json({ messages: { total: response === "ambiguous" ? 2 : 1, records: [{ key }] } });
  });
  assert.equal((await runCommercialRepairPass({ tenantId })).failed, 1);
  response = "ambiguous";
  for (let attempt = 0; attempt < 3; attempt++) assert.equal((await runCommercialRepairPass({ tenantId })).failed, 1);
  assert.equal((await repairRef.get()).get("status"), "needs_attention");
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [event] });
  assert.equal((await repairRef.get()).get("status"), "needs_attention");
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1",
    events: [{ ...event, status: "read", timestampMs: event.timestampMs + 1000 }] });
  assert.equal((await repairRef.get()).get("status"), "pending");
  response = "changed_receipt";
  assert.equal((await runCommercialRepairPass({ tenantId })).failed, 1);
  assert.equal((await messageRef.get()).get("deliveryStatus"), "sent");
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  response = "verified";
  const overlapping = await Promise.all([runCommercialRepairPass({ tenantId }), runCommercialRepairPass({ tenantId })]);
  assert.equal(overlapping.reduce((total, pass) => total + pass.repaired, 0), 1);
  assert.equal((await getCommercialAction(action))?.status, "delivered");
  assert.equal((await messageRef.get()).get("deliveryStatus"), "read");
  assert.equal((await repairRef.get()).get("status"), "resolved");
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [event] });
  assert.equal((await messageRef.get()).get("deliveryStatus"), "read");
  assert.equal((await repairRef.get()).get("status"), "resolved");
  assert.equal(sends, 1);
  assert.equal(checks, 6);
});

test("a missing WhatsApp receipt is escalated visibly and a late receipt closes the same item", async () => {
  const action = await ready(`receipt-not-arrived-${suffix}`);
  const externalMessageId = `receipt-not-arrived-external-${suffix}`;
  let sends = 0;
  await executeCommercialTextAction(action, { resolveChannel: async () => fakeChannel(), sendText: async () => {
    sends++;
    return { provider: "evolution", externalMessageId, payload: {} };
  } });
  const messageId = hash(tenantId, action.caseId, action.actionId, "outbound");
  messages.push(messageId);
  const repair = commercialRepairRef({ ...action, kind: "whatsapp_receipt" });
  const original = await repair.get();
  assert.equal(original.get("status"), "pending");
  assert.deepEqual(await runCommercialRepairPass({ tenantId }), { scanned: 1, repaired: 0, waiting: 1, failed: 0 });
  assert.equal((await repair.get()).get("status"), "pending");
  await runCommercialRepairPass({ tenantId, nowMs: original.get("pendingSince").toMillis() + 16 * 60_000 });
  assert.equal((await repair.get()).get("status"), "needs_attention");
  assert.equal((await getCommercialAction(action))?.status, "accepted");
  assert.equal((await adminDb.collection("messages").doc(messageId).get()).get("deliveryStatus"), "sent");
  const inbox = await getCommercialOperationInbox({ tenantId });
  const item = inbox.items.find(row => row.caseId === action.caseId && row.kind === "repair");
  assert.equal(item?.title, "Entrega no WhatsApp sem confirmação");
  assert.equal(item?.href, `/cliente/painel/inbox?chatId=${action.caseId}`);

  const event = { messageId: externalMessageId, timestampMs: Date.now(), recipientId: phone, errorCode: "", errorMessage: "" };
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{ ...event, status: "sent" }] });
  assert.equal((await repair.get()).get("status"), "needs_attention");
  assert.equal((await repair.get()).get("pendingSince").toMillis(), original.get("pendingSince").toMillis());
  await persistWhatsappStatusEvents({ tenantId, phoneNumberId: "phone-1", events: [{ ...event, status: "read" }] });
  assert.equal((await repair.get()).get("status"), "resolved");
  assert.equal((await getCommercialAction(action))?.status, "delivered");
  assert.equal((await adminDb.collection("messages").doc(messageId).get()).get("deliveryStatus"), "read");
  assert.equal((await getCommercialOperationInbox({ tenantId })).items.some(row => row.itemId === item?.itemId), false);
  assert.equal(sends, 1);
});

test("a suspension during the final channel check stops the provider call", async () => {
  const action = await ready(`suspension-before-send-${suffix}`);
  const activation = (await commercialOsActivationRefs(adminDb, tenantId).headRef.get()).data();
  let channelChecks = 0;
  const result = await executeCommercialTextAction(action, {
    resolveChannel: async () => {
      if (++channelChecks === 2) {
        await suspendCommercialOsExecution({ tenantId, suspensionId: "check-interrupted",
          expectedCertificateId: activation?.certificateId as string, requestedBy: "manager", reason: "Equipe atendendo" });
      }
      return fakeChannel();
    },
    sendText: async () => assert.fail("suspended action called the provider"),
  });
  assert.equal(channelChecks, 2);
  assert.equal(result.status, "failed_preflight");
  assert.equal((await getCommercialAction(action))?.status, "failed");
});
