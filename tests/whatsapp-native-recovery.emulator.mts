import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString("hex") });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { reconcileExternalWhatsAppMessages: reconcile } = await import("../lib/server/messaging/whatsapp-external-reconciliation.ts");
const { getWhatsAppChannelById } = await import("../app/lib/server/whatsapp-channel.ts");
const { completeEvolutionWebhookBinding, prepareEvolutionWebhookBinding } =
  await import("../lib/server/messaging/evolution-webhook-binding.ts");
async function registerCallback(channelId: string) {
  const channel = await getWhatsAppChannelById(channelId);
  assert.ok(channel);
  const binding = await prepareEvolutionWebhookBinding(channel, "http://127.0.0.1:3199/api/webhooks/whatsapp");
  await completeEvolutionWebhookBinding(binding);
  return `Bearer ${binding.token}`;
}
const tenantId = `qa_native_recovery_${Date.now()}`, channelId = `${tenantId}_channel`, chatId = `${tenantId}_chat`, phone = "5511000000011";
const instance = `${tenantId}_instance`;
const original = globalThis.fetch;
test.after(async () => { globalThis.fetch = original; await adminDb.terminate(); });
await adminDb.collection("tenant_channels").doc(channelId).set({ tenantId, type: "whatsapp", provider: "evolution", status: "active", accessToken: "fictitious", metadata: { gatewayEndpoint: "https://native-recovery.invalid", sessionId: instance } });
await adminDb.collection("chats").doc(chatId).set({ tenantId, channelId, channel: "whatsapp", contactPhone: phone, contactName: "Fictício", createdAt: new Date(), lastMessageTime: new Date() });
await adminDb.collection("messages").doc(`${chatId}_pc`).set({ tenantId, chatId, channelId, metaMessageId: "pc-audio", sender: "agent", type: "audio", createdAt: new Date() });
function row(id: string, other = false) { return { key: { id, fromMe: true, remoteJid: "123456@lid", remoteJidAlt: `${other ? "5511000000099" : phone}@s.whatsapp.net` },
  messageTimestamp: Math.floor((Date.now() - 5_000) / 1000), message: { audioMessage: { seconds: 4, mimetype: "audio/ogg; codecs=opus", ptt: true } } }; }
test("mobile LID audio is recovered into the existing conversation exactly once, with no sending or AI", async () => {
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("https://native-recovery.invalid/")) return original(url, init);
    calls++; assert.equal(String(url), `https://native-recovery.invalid/chat/findMessages/${instance}`);
    assert.equal(init?.method, "POST");
    return Response.json({ messages: { records: [row("mobile-audio"), row("pc-audio"), row("foreign-audio", true)] } });
  };
  const result = await reconcile(tenantId, chatId); assert.equal(result.imported, 1);
  const saved = await adminDb.collection("messages").where("chatId", "==", chatId).get();
  assert.equal(saved.size, 2); const audio = saved.docs.find(doc => doc.data().metaMessageId === "mobile-audio")!.data();
  assert.equal(audio.sender, "agent"); assert.equal(audio.mediaDuration, 4); assert.equal(audio.source, "whatsapp_external");
  assert.equal(audio.mediaRecovery.key.remoteJid, "123456@lid");
  assert.equal((await adminDb.collection("ai_jobs").where("tenantId", "==", tenantId).get()).size, 0);
  assert.equal((await reconcile(tenantId, chatId)).status, "throttled"); assert.equal(calls, 2);
  await adminDb.collection("chat_external_sync").doc(`${tenantId}_${chatId}`).update({ nextAttemptAt: new Date(0) });
  assert.equal((await reconcile(tenantId, chatId)).imported, 0);
  assert.equal((await adminDb.collection("messages").where("chatId", "==", chatId).get()).size, 2);
});
test("refresh recovers customer history for review, preserving the current turn and webhook idempotency", async () => {
  process.env.COMMERCIAL_OS_SHADOW_ENABLED = "1";
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, commercialOs: { shadowEnabled: true }, ai: { enabled: false } });
  await adminDb.collection("chat_external_sync").doc(`${tenantId}_${chatId}`).update({ nextAttemptAt: new Date(0) });
  const chat = adminDb.collection("chats").doc(chatId);
  const now = Date.now();
  await chat.update({ lastMessageTime: new Date(now - 120_000), lastAgentMessageAt: new Date(now - 120_000) });
  const providerRows = [
    { ...row("customer-audio"), key: { ...row("customer-audio").key, fromMe: false }, messageTimestamp: Math.floor((now - 10_000) / 1000) },
    { key: { id: "older-customer-text", fromMe: false, remoteJid: `${phone}@s.whatsapp.net` },
      messageTimestamp: Math.floor((now - 360_000) / 1000), message: { conversation: "Tenho outra pergunta antiga." } },
    { ...row("foreign-customer-audio", true), key: { ...row("foreign-customer-audio", true).key, fromMe: false } },
  ];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("https://native-recovery.invalid/")) return original(url, init);
    const query = JSON.parse(String(init?.body));
    assert.equal(query.where.key?.fromMe, undefined);
    return Response.json({ messages: { records: query.where.key ? [providerRows[1]] : providerRows } });
  };
  const result = await reconcile(tenantId, chatId);
  assert.equal(result.imported, 2);
  const recovered = (await adminDb.collection("messages").where("chatId", "==", chatId).get()).docs.filter(doc => doc.get("sender") === "client");
  assert.equal(recovered.length, 2);
  const recent = recovered.find(doc => doc.get("inboundMetaMessageId") === "customer-audio")!;
  const older = recovered.find(doc => doc.get("inboundMetaMessageId") === "older-customer-text")!;
  assert.deepEqual(result.importedMessages?.map(message => message.id), [older.id, recent.id]);
  assert.equal(recent.get("type"), "audio");
  assert.equal(recent.get("mediaRecovery.key.fromMe"), false);
  assert.equal(older.get("recoveredForHistory"), true);
  assert.equal((await chat.get()).get("lastMessage"), recent.get("text"));
  const { whatsappWebhookEventRef } = await import("../lib/server/messaging/whatsapp-webhook-claim.ts");
  for (const message of recovered) {
    const receipt = await whatsappWebhookEventRef(tenantId, channelId, message.get("inboundEventKey")).get();
    assert.equal(receipt.get("messageDocId"), message.id);
    assert.match(receipt.get("status"), /^processed/);
  }
  const { POST } = await import("../app/api/webhooks/whatsapp/route.ts");
  const authorization = await registerCallback(channelId);
  const lateWebhook = await POST(new Request("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
    headers: { "x-altum-whatsapp-channel-id": channelId, Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ event: "messages.upsert", instance, data: providerRows[0] }),
  }));
  assert.equal((await lateWebhook.json()).status, "ignored_duplicate_message");
  const { runCommercialObservationRepairPass } = await import("../lib/server/commercial-os/observation-job.ts");
  const { createHash } = await import("node:crypto");
  const caseId = createHash("sha256").update(JSON.stringify([tenantId, chatId])).digest("hex");
  const caseRef = adminDb.collection("commercial_cases_v1").doc(caseId);
  await runCommercialObservationRepairPass({ limit: 20 });
  const [history, current] = await Promise.all([caseRef.collection("historical_events").get(), caseRef.collection("events").get()]);
  assert.deepEqual(history.docs.map(doc => doc.get("referenceId")), [older.id]);
  assert.deepEqual(current.docs.map(doc => doc.get("referenceId")), [recent.id]);
  assert.equal(current.docs[0].get("requiresHumanReview"), true);
  assert.equal((await adminDb.collection("ai_jobs").where("tenantId", "==", tenantId).get()).size, 0);
  await adminDb.collection("chat_external_sync").doc(`${tenantId}_${chatId}`).update({ nextAttemptAt: new Date(0) });
  assert.equal((await reconcile(tenantId, chatId)).imported, 0);
});

test("a foreign tenant or a removed channel cannot be recovered through another account", async () => {
  assert.equal((await reconcile("foreign", chatId)).status, "not_applicable");
  await adminDb.collection("chats").doc(chatId).update({ channelId: "removed" });
  assert.equal((await reconcile(tenantId, chatId)).status, "not_applicable");
});
test("deleting a conversation also moves its synchronization state into the trash", async () => {
  const { deleteTenantChat } = await import("../lib/server/tenant-data-deletion.ts");
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, dataRetention: { trashDays: 30 } });
  assert.equal((await deleteTenantChat({ tenantId, chatId })).deleted, true);
  assert.equal((await adminDb.collection("chat_external_sync").doc(`${tenantId}_${chatId}`).get()).exists, false);
});

test("outgoing history cannot recreate or write to a conversation removed during the provider request", async () => {
  for (const replace of [false, true]) {
    const id = `${chatId}_race_${replace}`;
    const ref = adminDb.collection("chats").doc(id);
    const data = { tenantId, channelId, channel: "whatsapp", contactPhone: phone, lastMessageTime: new Date() };
    await ref.create(data);
    let changed: Promise<void> | undefined;
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith("https://native-recovery.invalid/")) return original(url, init);
      changed ??= (async () => {
        await ref.delete();
        if (replace) await ref.create(data);
      })();
      await changed;
      return Response.json({ messages: { records: [row(`outgoing-race-${replace}`)] } });
    };
    await assert.rejects(() => reconcile(tenantId, id), /Conversa alterada durante sincronizacao/);
    assert.equal((await ref.get()).exists, replace);
    assert.equal((await adminDb.collection("messages").where("chatId", "==", id).get()).size, 0);
  }
});

test("long channel identifiers keep distinct webhooks and recovered messages while recognizing a stored legacy receipt", async () => {
  const { normalizeCanonicalInboundEvent } = await import("../lib/server/messaging/inbound-event.ts");
  const { POST } = await import("../app/api/webhooks/whatsapp/route.ts");
  const longTenant = `qa_long_${"tenant_".repeat(9)}${Date.now()}`;
  const channel = `${longTenant}_channel`, gateway = "https://long-claim.qa.invalid";
  const numberId = `evolution_${"1234567890".repeat(15)}`;
  const threadId = `${longTenant}_conversation`;
  const seconds = Math.floor(Date.now() / 1000);
  await adminDb.collection("tenant_channels").doc(channel).set({ tenantId: longTenant, type: "whatsapp", provider: "evolution",
    status: "active", accessToken: "fixture-only", phoneNumberId: numberId, metadata: { gatewayEndpoint: gateway, sessionId: channel } });
  await adminDb.collection("tenant_settings").doc(longTenant).set({ tenantId: longTenant, ai: { enabled: false } });
  await adminDb.collection("chats").doc(threadId).set({ tenantId: longTenant, channelId: channel, channel: "whatsapp",
    channelPhoneNumberId: numberId, contactPhone: phone, contactPhotoSource: "whatsapp_profile_cached", status: "open",
    createdAt: new Date(), lastMessageTime: new Date((seconds + 5) * 1000), lastInboundOccurredAtMs: (seconds + 5) * 1000,
    lastMessage: "solicitação atual" });

  const canonical = (id: string) => {
    const result = normalizeCanonicalInboundEvent({ tenantId: longTenant, channel: "whatsapp", channelId: channel,
      provider: "evolution", senderExternalId: phone, recipientExternalId: numberId, providerEventId: id, text: id, occurredAt: seconds * 1000 });
    assert(result.accepted);
    return result.event;
  };
  const legacy = canonical("previously-processed"), live = canonical("new-live-message"), history = canonical("new-history-message");
  const legacyKey = (eventKey: string) => `${longTenant}_${numberId}_${eventKey}`.slice(0, 220);
  assert.equal(legacyKey(live.eventKey), legacyKey(legacy.eventKey));
  const priorReceipt = adminDb.collection("whatsapp_webhook_events").doc(legacyKey(legacy.eventKey));
  await priorReceipt.create({ tenantId: longTenant, phoneNumberId: numberId, metaMessageId: legacy.eventKey,
    status: "processed", messageDocId: legacy.messageDocumentId });
  await adminDb.collection("messages").doc(legacy.messageDocumentId).create({ tenantId: longTenant, chatId: threadId,
    channelId: channel, sender: "client", inboundMetaMessageId: legacy.providerEventId, createdAt: new Date() });

  const providerRow = (id: string) => ({ key: { id, fromMe: false, remoteJid: `${phone}@s.whatsapp.net` },
    message: { conversation: id }, messageTimestamp: seconds });
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(`${gateway}/`)) return original(url, init);
    return Response.json(String(url).includes("/findMessages/") ? { messages: { records: [providerRow("new-history-message")] } } : {});
  };
  const authorization = await registerCallback(channel);
  const webhook = (id: string) => POST(new Request("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
    headers: { "x-altum-whatsapp-channel-id": channel, Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ event: "messages.upsert", instance: channel, data: providerRow(id) }),
  }));

  assert.equal((await (await webhook("previously-processed")).json()).status, "ignored_duplicate_message");
  const newlyDelivered = await (await webhook("new-live-message")).json();
  assert.equal(newlyDelivered.status, "ok");
  assert.equal(newlyDelivered.outOfOrder, true);
  assert.equal((await reconcile(longTenant, threadId)).imported, 1);
  assert.equal((await (await webhook("new-history-message")).json()).status, "ignored_duplicate_message");
  assert.equal((await (await webhook("new-live-message")).json()).status, "ignored_duplicate_message");
  assert.equal((await priorReceipt.get()).get("messageDocId"), legacy.messageDocumentId);
  const messages = await adminDb.getAll(...[legacy, live, history].map(event => adminDb.collection("messages").doc(event.messageDocumentId)));
  assert(messages.every(message => message.exists && message.get("chatId") === threadId));
  assert.equal((await adminDb.collection("messages").where("chatId", "==", threadId).get()).size, 3);
  assert.equal((await adminDb.collection("chats").doc(threadId).get()).get("lastMessage"), "solicitação atual");
});
