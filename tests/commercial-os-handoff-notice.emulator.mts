import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adminDb } from "@/app/lib/server/firebase-admin";
import type { WhatsAppChannelConfig } from "@/app/lib/server/whatsapp-channel";
import { parseEvolutionWebhook } from "@/lib/server/messaging/evolution-webhook";
import { persistWhatsappStatusEvents, whatsappDeliveryStateRef } from "@/lib/server/whatsapp-delivery-status";
import { persistChatMessageAcknowledgement } from "@/lib/server/chat-message-acknowledgement";
import { persistCampaignDeliveryAcknowledgement } from "@/lib/server/campaign-delivery-acknowledgement";
import { getCommercialCaseContext } from "@/lib/server/commercial-os/case-context";
import { recordRoutedCommercialEvent } from "@/lib/server/commercial-os/case-routing";
import { transferCommercialCase } from "@/lib/server/commercial-os/case-store";
import { getCommercialOperationInbox } from "@/lib/server/commercial-os/operation-inbox";
import { buildCommercialHandoffPacket } from "@/lib/server/commercial-os/handoff-packet";
import { configureHandoffDestination, handoffDestinationRef } from "@/lib/server/commercial-os/handoff-destination";
import { captureCommercialHandoffEcho, getCommercialHandoffNoticeStatus, handoffNoticeCollection,
  runCommercialHandoffNoticePass } from "@/lib/server/commercial-os/handoff-notice";
import { createOperatingPlanVersion, activateOperatingPlanVersion, operatingPlanRefs } from "@/lib/server/commercial-os/operating-plan";
import { commercialOsActivationRefs, suspendCommercialOsExecution } from "@/lib/server/commercial-os/activation-readiness";
import { seedCommercialOsExecutionCertificate } from "./helpers/commercial-os-certification.mts";

const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const cases: Array<{ tenantId: string; chatId: string; messageId: string; userId: string; channelId: string }> = [];
const sellerPhone = "5531999990101", customerPhone = "5531999990202";
const question = "Vocês têm a camisa do Galo modelo retrô no tamanho G?";
const previous = { gate: process.env.COMMERCIAL_OS_EXECUTION_ENABLED, url: process.env.ALTUM_PUBLIC_URL };

after(async () => {
  if (previous.gate === undefined) delete process.env.COMMERCIAL_OS_EXECUTION_ENABLED;
  else process.env.COMMERCIAL_OS_EXECUTION_ENABLED = previous.gate;
  if (previous.url === undefined) delete process.env.ALTUM_PUBLIC_URL;
  else process.env.ALTUM_PUBLIC_URL = previous.url;
  for (const { tenantId, chatId, messageId, userId, channelId } of cases) {
    for (const name of ["commercial_cases_v1", "commercial_conversation_routes_v1", "commercial_source_claims_v1",
      handoffNoticeCollection, "whatsapp_delivery_events", "chat_state"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", tenantId).get();
      await Promise.all(rows.docs.map(({ ref }) => adminDb.recursiveDelete(ref)));
    }
    await Promise.all([
      handoffDestinationRef(tenantId).delete(), adminDb.recursiveDelete(operatingPlanRefs(adminDb, tenantId).headRef),
      adminDb.recursiveDelete(commercialOsActivationRefs(adminDb, tenantId).headRef),
      adminDb.collection("tenant_settings").doc(tenantId).delete(), adminDb.collection("chats").doc(chatId).delete(),
      adminDb.collection("messages").doc(messageId).delete(), adminDb.collection("users").doc(userId).delete(),
      adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).delete(), adminDb.collection("tenant_channels").doc(channelId).delete(),
    ]);
  }
  if (enabled) await adminDb.terminate();
});

async function fixture(name: string) {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST!, /^(127\.0\.0\.1|localhost):\d+$/);
  assert.match(process.env.FIREBASE_PROJECT_ID || "", /^demo-/);
  const suffix = randomUUID().slice(0, 9), tenantId = `handoff-${name}-${suffix}`, chatId = `chat-${suffix}`;
  const messageId = `message-${suffix}`, userId = `vendedor-${suffix}`, channelId = `qr-${suffix}`;
  cases.push({ tenantId, chatId, messageId, userId, channelId });
  process.env.COMMERCIAL_OS_EXECUTION_ENABLED = "1";
  process.env.ALTUM_PUBLIC_URL = "https://app.example.invalid";
  const channel: WhatsAppChannelConfig = { id: channelId, tenantId, source: "tenant_channel", provider: "evolution",
    channelScope: "shared", phoneNumber: "5531999990303", phoneNumberId: `number-${suffix}`, accessToken: "test" };
  const manager = `manager-${suffix}`, agent = { kind: "agent" as const, id: "sales" }, human = { kind: "human" as const, id: userId };
  await Promise.all([
    adminDb.collection("tenant_channels").doc(channelId).set({ ...channel, type: "whatsapp", status: "active", connectionStatus: "ready" }),
    adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).set({ tenantId, userId, status: "active", role: "client_agent" }),
    adminDb.collection("users").doc(userId).set({ tenantId, status: "active", name: "Vendedor QA" }),
    adminDb.collection("chats").doc(chatId).set({ tenantId, channel: "whatsapp", channelId, status: "open",
      contactPhone: customerPhone, contactName: "Cliente QA", assignedTo: null }),
    adminDb.collection("messages").doc(messageId).set({ tenantId, chatId, sender: "client", text: question }),
  ]);
  const destination = { userId, channelId, phone: sellerPhone };
  await assert.rejects(() => configureHandoffDestination({ tenantId, actorId: manager, revision: 0,
    destination: { ...destination, channelId: "other-company-channel" } }), /handoff_channel_unavailable/);
  await configureHandoffDestination({ tenantId, actorId: manager, revision: 0, destination });
  await createOperatingPlanVersion({ tenantId, versionId: "plan-1", name: "Loja", businessType: "retail",
    roles: [{ roleId: "sales", assignees: [agent], actions: { send_text: "execute", send_media: "deny" } },
      { roleId: "handoff", assignees: [human], actions: { send_text: "deny", send_media: "deny" } }],
    entryAssignment: { roleId: "sales", assignee: agent } });
  await activateOperatingPlanVersion({ tenantId, versionId: "plan-1", expectedRevision: 0, activationId: "plan-1" });
  await seedCommercialOsExecutionCertificate(tenantId);
  const triggerSourceId = `message:${messageId}`, scope = { tenantId, caseId: chatId, transferId: `transfer-${suffix}` };
  await recordRoutedCommercialEvent({ tenantId, chatId, sourceId: triggerSourceId, referenceId: messageId, kind: "customer_message" });
  await transferCommercialCase({ tenantId, caseId: chatId, transferId: "initial", expectedVersion: 1, to: agent, reason: "Atribuição inicial" });
  const context = await getCommercialCaseContext(scope), reason = "A loja precisa conferir a disponibilidade com um vendedor.";
  const packet = buildCommercialHandoffPacket({ context, triggerSourceId, transferId: scope.transferId, to: human, reason });
  const transfer = { ...scope, expectedVersion: context.version, to: human, reason, handoffPacket: packet,
    expectedPlan: { versionId: "plan-1", revision: 1 } };
  return { tenantId, channel, chatId, userId, manager, scope, transfer, destination,
    status: () => getCommercialHandoffNoticeStatus(scope),
    resolveChannel: async () => channel };
}

const options = { skip: !enabled };

test("the transfer queues one internal alert with the exact question, and early authenticated receipts prove delivery", options, async () => {
  const kit = await fixture("delivered");
  assert.equal((await transferCommercialCase(kit.transfer)).status, "transferred");
  assert.equal((await transferCommercialCase(kit.transfer)).status, "duplicate");
  assert.equal(await kit.status(), "pending");
  let sent = 0;
  const deps = { resolveChannel: kit.resolveChannel, send: async (_channel: WhatsAppChannelConfig, message: { to: string; text: string }) => {
    sent++;
    assert.equal(message.to, sellerPhone);
    assert.ok(message.text.includes(`“${question}”`));
    assert.ok(message.text.includes("Cliente QA"));
    const url = new URL(message.text.split("Abrir conversa: ")[1]);
    assert.equal(url.searchParams.get("tenantId"), kit.tenantId);
    assert.equal(url.searchParams.get("chatId"), kit.chatId);
    const externalId = "provider-delivered";
    await persistWhatsappStatusEvents({ tenantId: kit.tenantId, phoneNumberId: kit.channel.phoneNumberId,
      events: [{ messageId: externalId, status: "delivered", timestampMs: Date.now(), recipientId: sellerPhone, errorCode: "", errorMessage: "" }] });
    const echo = parseEvolutionWebhook({ event: "messages.upsert", data: { key: { id: externalId, fromMe: true,
      remoteJid: `${sellerPhone}@s.whatsapp.net` }, message: { conversation: message.text } } });
    assert.equal(echo?.kind, "message");
    if (echo?.kind !== "message") throw new Error("expected echo");
    assert.equal(await captureCommercialHandoffEcho(kit.channel, { ...echo, from: customerPhone }), false);
    assert.equal(await captureCommercialHandoffEcho(kit.channel, echo), true);
    return { provider: "evolution" as const, externalMessageId: externalId, payload: {} };
  } };
  await Promise.all([runCommercialHandoffNoticePass(10, deps), runCommercialHandoffNoticePass(10, deps)]);
  assert.equal(sent, 1);
  assert.equal(await kit.status(), "delivered");
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", kit.tenantId).get()).size, 1);
  assert.equal((await adminDb.collection("chats").doc(kit.chatId).get()).get("assignedTo"), kit.userId);
});

test("a removed question is omitted when dispatching the seller notice", options, async () => {
  const kit = await fixture("removed");
  const reason = "Pedido registrado: " + question;
  await transferCommercialCase({ ...kit.transfer, reason, handoffPacket: { ...kit.transfer.handoffPacket, reason } });
  const messageId = kit.transfer.handoffPacket.latestCustomerRequest?.messageId;
  assert.ok(messageId);
  await adminDb.collection("messages").doc(messageId).update({ contentUnavailable: true });
  let sent = 0;
  await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel, send: async (_channel, message) => {
    sent++;
    assert.equal(message.to, sellerPhone);
    assert.ok(!message.text.includes(question));
    assert.match(message.text, /Confira o pedido do cliente na conversa/);
    assert.match(message.text, /Abrir conversa: https:/);
    return { provider: "evolution", externalMessageId: "provider-redacted", payload: {} };
  } });
  assert.equal(sent, 1);
  assert.equal(await kit.status(), "accepted");
});

test("a transfer of the conversation channel cancels the pending seller notice", options, async () => {
  const kit = await fixture("channel-scope");
  const origin = adminDb.collection("tenant_channels").doc(kit.channel.id + "-origin");
  try {
    await origin.set({ tenantId: kit.tenantId, type: "whatsapp", provider: "evolution", status: "active",
      channelScope: "personal", ownerUserId: kit.userId });
    await adminDb.collection("chats").doc(kit.chatId).update({ channelId: origin.id });
    await transferCommercialCase(kit.transfer);
    assert.equal(await kit.status(), "pending");
    await origin.update({ ownerUserId: "another-user" });
    await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel,
      send: async () => assert.fail("the original channel no longer belongs to the seller") });
    assert.equal(await kit.status(), "cancelled");
  } finally {
    await origin.delete();
  }
});

test("a provider timeout is visible to the team and neither a retry nor a recipient change resends the alert", options, async () => {
  const kit = await fixture("timeout");
  await transferCommercialCase(kit.transfer);
  const first = await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel,
    send: async () => { throw new Error("provider_timeout"); } });
  assert.equal(first.attempts, 1);
  assert.equal(await kit.status(), "uncertain");
  const queue = await getCommercialOperationInbox({ tenantId: kit.tenantId });
  assert.equal(queue.items.find((item) => item.kind === "handoff_notice")?.chatId, kit.chatId);
  await configureHandoffDestination({ tenantId: kit.tenantId, revision: 1, actorId: kit.manager,
    destination: { ...kit.destination, phone: "5531999990102" } });
  const repeat = await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel, send: async () => assert.fail("duplicate notice") });
  assert.equal(repeat.attempts, 0);
});

test("an accepted send stays unconfirmed without the correct recipient, and a late receipt resolves it", options, async () => {
  const kit = await fixture("receipt");
  await transferCommercialCase(kit.transfer);
  const externalId = "receipt-status", now = Date.now() + 1_000;
  await runCommercialHandoffNoticePass(10, { now: () => now, resolveChannel: kit.resolveChannel,
    send: async () => ({ provider: "evolution", externalMessageId: externalId, payload: {} }) });
  assert.equal(await kit.status(), "accepted");
  const receiptRef = whatsappDeliveryStateRef(kit.tenantId, kit.channel.phoneNumberId, externalId);
  assert.equal(typeof (await receiptRef.get()).get("commercialHandoffNoticeId"), "string");
  const status = async (recipientId: string, when: number, recipientJid?: string) => persistWhatsappStatusEvents({
    tenantId: kit.tenantId, phoneNumberId: kit.channel.phoneNumberId, events: [{ messageId: externalId, status: "delivered",
      timestampMs: when, recipientId, recipientJid, errorCode: "", errorMessage: "" }],
  });
  await status(customerPhone, now + 10);
  await status(sellerPhone, now + 11, `${sellerPhone}@lid`);
  assert.equal(await kit.status(), "accepted");
  await runCommercialHandoffNoticePass(10, { now: () => now + 16 * 60_000,
    resolveChannel: kit.resolveChannel, send: async () => assert.fail("receipt check must not resend") });
  assert.equal(await kit.status(), "unconfirmed");
  await status(sellerPhone, now + 20, `${sellerPhone}@s.whatsapp.net`);
  assert.equal(await kit.status(), "delivered");
});

test("bound Evolution history verifies a late LID receipt only for the original instance and seller", options, async () => {
  const kit = await fixture("lid");
  await transferCommercialCase(kit.transfer);
  const externalId = "evolution-lid-seller", lid = "708198765432123", now = Date.now() + 1000;
  const channel = { ...kit.channel, gatewayEndpoint: "http://127.0.0.1:3219", sessionId: "seller-original" };
  const resolveChannel = async () => channel;
  let sends = 0, lookups = 0;
  const first = await runCommercialHandoffNoticePass(10, { now: () => now, resolveChannel, send: async () => {
    sends++;
    return { provider: "evolution", externalMessageId: externalId, payload: {} };
  } });
  assert.equal(first.attempts, 1);
  const worker = (at: number, sessionId = channel.sessionId) => runCommercialHandoffNoticePass(10, {
    now: () => at, resolveChannel: async () => ({ ...channel, sessionId }),
    send: async () => assert.fail("receipt repair cannot send"),
  });
  const receiptState = await whatsappDeliveryStateRef(kit.tenantId, channel.phoneNumberId, externalId).get();
  const noticeRef = adminDb.collection(handoffNoticeCollection).doc(receiptState.get("commercialHandoffNoticeId"));
  await noticeRef.update({ dispatchAtMs: now - 16 * 60_000, dueAtMs: now });
  const late = now + 100;
  await worker(late);
  assert.equal(await kit.status(), "unconfirmed");

  const parsed = parseEvolutionWebhook({ event: "messages.update", data: { status: "DELIVERY_ACK", key: {
    id: externalId, remoteJid: `${lid}@lid`, fromMe: true,
  } } });
  assert.equal(parsed?.kind, "delivery");
  if (parsed?.kind !== "delivery") assert.fail("fixture did not produce a receipt");
  const receipt = { ...parsed, timestampMs: late };
  await persistWhatsappStatusEvents({ tenantId: kit.tenantId, phoneNumberId: "another-number", events: [receipt] });
  await worker(late);
  assert.equal(await kit.status(), "unconfirmed");
  await persistWhatsappStatusEvents({ tenantId: kit.tenantId, phoneNumberId: channel.phoneNumberId, events: [
    { ...receipt, recipientJid: `${customerPhone}@s.whatsapp.net`, recipientId: customerPhone, timestampMs: late - 1 }, receipt,
  ] });

  let alternate = customerPhone;
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "http://127.0.0.1:3219/chat/findMessages/seller-original") return fetchOriginal(url, init);
    lookups++;
    assert.equal(init?.redirect, "error");
    assert.deepEqual(JSON.parse(String(init?.body)).where.key, { id: externalId, fromMe: true });
    return Response.json({ messages: { total: 1, records: [{ key: { id: externalId, fromMe: true,
      remoteJid: `${lid}@lid`, remoteJidAlt: `${alternate}@s.whatsapp.net` } }] } });
  };
  try {
    // The webhook uses the real clock. Keep the first read within its retry window.
    const retryStart = Date.now() + 800;
    await worker(retryStart, "new-instance");
    assert.equal(lookups, 0);
    assert.equal(await kit.status(), "unconfirmed");
    await persistWhatsappStatusEvents({ tenantId: kit.tenantId, phoneNumberId: channel.phoneNumberId,
      events: [{ ...receipt, status: "read", timestampMs: late + 2000 }] });
    await worker(retryStart + 1500);
    assert.equal(lookups, 1);
    assert.equal(await kit.status(), "unconfirmed");
    alternate = sellerPhone;
    await worker((await noticeRef.get()).get("dueAtMs"));
    assert.equal(lookups, 2);
    assert.equal(await kit.status(), "delivered");
    const delivered = await noticeRef.get();
    assert.equal(delivered.get("recipientVerification"), "evolution_lid");
    assert.match(delivered.get("receiptEvidenceId"), /^receipt_[a-f0-9]{64}$/);
    assert.equal(sends, 1);
    assert.equal((await adminDb.collection("messages").where("tenantId", "==", kit.tenantId).get()).size, 1);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});

test("a seller notice owns its receipt even when a customer message and campaign reuse the external ID", options, async () => {
  const kit = await fixture("collision");
  await transferCommercialCase(kit.transfer);
  const externalId = "reused-notice-id", phoneNumberId = kit.channel.phoneNumberId;
  await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel,
    send: async () => ({ provider: "evolution", externalMessageId: externalId, payload: {} }) });
  const message = adminDb.collection("messages").doc(`collision-${kit.chatId}`);
  const campaign = adminDb.collection("outbound_campaign_deliveries").doc(`collision-${kit.chatId}`);
  const participant = { tenantId: kit.tenantId, chatId: kit.chatId, channelId: kit.channel.id,
    channelPhoneNumberId: phoneNumberId, metaMessageId: externalId, status: "sent" };
  try {
    await Promise.all([message.set({ ...participant, sender: "agent" }), campaign.set({ ...participant, campaignId: "qa" })]);
    const result = await persistWhatsappStatusEvents({ tenantId: kit.tenantId, phoneNumberId,
      events: [{ messageId: externalId, status: "delivered", timestampMs: Date.now(), recipientId: sellerPhone,
        recipientJid: `${sellerPhone}@s.whatsapp.net`, errorCode: "", errorMessage: "" }] });
    assert.equal(result.matchedMessages, 0);
    assert.equal(await kit.status(), "delivered");
    assert.equal((await message.get()).get("status"), "sent");
    assert.equal((await campaign.get()).get("status"), "sent");
    await assert.rejects(() => persistChatMessageAcknowledgement(message, { ...participant, sender: "agent" }), /aviso interno/);
    await assert.rejects(() => persistCampaignDeliveryAcknowledgement(campaign, { ...participant, campaignId: "qa" }), /aviso interno/);
  } finally {
    await Promise.all([message.delete(), campaign.delete()]);
  }
});

test("suspending the company before dispatch cancels the pending alert and preserves human ownership", options, async () => {
  const kit = await fixture("pause");
  await transferCommercialCase(kit.transfer);
  const head = (await commercialOsActivationRefs(adminDb, kit.tenantId).headRef.get()).data();
  await suspendCommercialOsExecution({ tenantId: kit.tenantId, requestedBy: kit.manager, suspensionId: "pause",
    expectedCertificateId: head?.certificateId, reason: "Suspensão da operação para revisão" });
  await runCommercialHandoffNoticePass(10, { resolveChannel: kit.resolveChannel, send: async () => assert.fail("paused notice") });
  assert.equal(await kit.status(), "cancelled");
  assert.equal((await adminDb.collection("chats").doc(kit.chatId).get()).get("assignedTo"), kit.userId);
});
