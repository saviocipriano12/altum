import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_SHADOW_ENABLED: "1",
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString("hex") });

const { adminDb, adminAuth } = await import("../app/lib/server/firebase-admin.ts");
const { getWhatsAppChannelById } = await import("../app/lib/server/whatsapp-channel.ts");
const { GET } = await import("../app/api/tenant/[tenantId]/chats/route.ts");
const { POST } = await import("../app/api/webhooks/whatsapp/route.ts");
const { completeEvolutionWebhookBinding, prepareEvolutionWebhookBinding } =
  await import("../lib/server/messaging/evolution-webhook-binding.ts");
const { whatsappChatIdentityId } = await import("../lib/server/whatsapp-chat-identity.ts");
const { tenantTrashSnapshotId } = await import("../lib/server/tenant-trash-identity.ts");
const { commercialObservationJobRef, observeCommittedInboundMessage } = await import("../lib/server/commercial-os/observation-job.ts");

const tenantId = `qa_first_contact_${Date.now()}`;
const channelId = `${tenantId}_qr`, otherChannelId = `${tenantId}_other`, gateway = "https://first-contact.invalid";
const phone = "5511000020101", deleted = "5511000020102", legacy = "5511000020103", ambiguous = "5511000020104", outbound = "5511000020105";
const chatId = whatsappChatIdentityId({ tenantId, channelId, phone });
const original = globalThis.fetch;
const tokens: Record<string, string> = {};

async function authenticatedInbox(role: string) {
  return GET(new Request(`http://127.0.0.1:3199/api/tenant/${tenantId}/chats?view=compact&sync=recent`, {
    headers: { Authorization: `Bearer ${tokens[role]}` },
  }), { params: Promise.resolve({ tenantId }) });
}

const channelData = { tenantId, type: "whatsapp", provider: "evolution", status: "active", accessToken: "fictitious",
  metadata: { gatewayEndpoint: gateway, sessionId: channelId } };

test.before(async () => {
  await adminDb.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ commercialOs: { shadowEnabled: true }, ai: { enabled: false } });
  await adminDb.collection("tenant_channels").doc(channelId).set(channelData);
  for (const role of ["client_owner", "client_agent"]) {
    const uid = `${tenantId}_${role}`, email = `${uid}@first-contact.invalid`, password = "local-fictitious-only";
    await adminAuth.createUser({ uid, email, password });
    await adminDb.collection("users").doc(uid).set({ role, status: "active", email });
    await adminDb.collection("tenant_users").doc(`${tenantId}_${uid}`).set({ tenantId, userId: uid, role, status: "active",
      capabilities: ["view_inbox", "respond_inbox"], capabilitiesConfigured: true });
    const auth = await original("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fictitious", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(auth.status, 200);
    tokens[role] = (await auth.json()).idToken;
  }
});

test.after(async () => { globalThis.fetch = original; await adminDb.terminate(); });

function row(id: string, from: string, secondsAgo = 10, key: Record<string, unknown> = {}) {
  return { key: { id, fromMe: false, remoteJid: `${from}@s.whatsapp.net`, ...key },
    pushName: "Contato fictício", messageTimestamp: Math.floor(Date.now() / 1_000) - secondsAgo, message: { conversation: id } };
}

test("team-wide refresh restores a missed first contact exactly once and preserves split channel ownership and trash", async () => {
  await adminDb.collection("chats").doc(`${tenantId}_different_channel`).set({ tenantId, channelId: otherChannelId, channel: "whatsapp", contactPhone: phone });
  const deletedId = whatsappChatIdentityId({ tenantId, channelId, phone: deleted });
  await adminDb.collection("chat_identities").doc(deletedId).set({ tenantId, channelId, contactPhone: deleted, chatId: deletedId });
  const oldChatId = `${tenantId}_deleted_legacy`;
  const trash = adminDb.collection("tenant_trash").doc(oldChatId);
  await trash.set({ tenantId, entity: "chat", entityId: oldChatId, createdAt: new Date(), status: "active" });
  await trash.collection("documents").doc(tenantTrashSnapshotId({ collection: "chats", id: oldChatId })).set({ data: { tenantId, channel: "whatsapp", contactPhone: legacy } });

  const first = row("primeira", phone, 20);
  const second = row("segunda", phone, 10, { remoteJid: "123456@lid", remoteJidAlt: `${phone}@s.whatsapp.net` });
  let queries = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(`${gateway}/`)) return original(url, init);
    assert.equal(String(url), `${gateway}/chat/findMessages/${channelId}`);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.where.key, undefined);
    assert.equal(body.offset, 100);
    queries++;
    return Response.json({ messages: { records: [second, first, row("excluída", deleted), row("lixeira", legacy),
      row("ambígua", ambiguous, 10, { remoteJid: "65432@lid", senderPn: `${ambiguous}@s.whatsapp.net`, remoteJidAlt: `${outbound}@s.whatsapp.net` }),
      row("enviada", outbound, 10, { fromMe: true })] } });
  };
  assert.equal((await authenticatedInbox("client_agent")).status, 200);
  assert.equal(queries, 0);
  const response = await authenticatedInbox("client_owner");
  assert.equal(response.status, 200);
  assert.match(JSON.stringify(await response.json()), new RegExp(chatId));
  const chat = await adminDb.collection("chats").doc(chatId).get();
  assert.equal(chat.get("lastMessage"), "segunda");
  assert.equal(chat.get("assignedTo"), null);
  const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).get();
  assert.deepEqual(messages.docs.map(message => message.get("text")).sort(), ["primeira", "segunda"]);
  const source = messages.docs.find(message => message.get("text") === "primeira")!;
  assert.equal(chat.get("historyRecoverySourceId"), source.id);
  const job = commercialObservationJobRef({ tenantId, messageId: source.id });
  assert.equal((await job.get()).get("requireHumanReview"), true);
  assert.notEqual(await observeCommittedInboundMessage(job), "disabled");
  assert.equal((await job.get()).get("status"), "resolved");
  assert.equal((await adminDb.collection("leads").where("tenantId", "==", tenantId).get()).size, 0);
  assert.equal((await adminDb.collection("ai_jobs").where("tenantId", "==", tenantId).get()).size, 0);

  const channel = await getWhatsAppChannelById(channelId);
  assert.ok(channel);
  const callbackUrl = "http://127.0.0.1:3199/api/webhooks/whatsapp";
  const binding = await prepareEvolutionWebhookBinding(channel, callbackUrl);
  await completeEvolutionWebhookBinding(binding);
  const late = await POST(new Request(callbackUrl, { method: "POST",
    headers: { "x-altum-whatsapp-channel-id": channelId, Authorization: `Bearer ${binding.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ event: "messages.upsert", instance: channelId, data: first }),
  }));
  assert.equal(late.status, 200);
  assert.equal((await late.json()).status, "ignored_duplicate_message");
  assert.equal((await authenticatedInbox("client_owner")).status, 200);
  assert.equal(queries, 1);
});

test("ambiguous Evolution ownership blocks channel history before the provider request", async () => {
  await adminDb.collection("tenant_channels").doc(otherChannelId).set({ ...channelData, tenantId: `${tenantId}_foreign` });
  const state = adminDb.collection("integration_sync_state").doc(`${tenantId}_evolution_inbox`);
  await state.update({ nextAttemptAt: new Date(0) });
  globalThis.fetch = async (url, init) => {
    assert(!String(url).startsWith(`${gateway}/`));
    return original(url, init);
  };
  const response = await authenticatedInbox("client_owner");
  assert.equal(response.status, 200);
  assert.equal((await state.get()).get("lastStatus"), "partial_error");
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).get()).size, 2);
});

test("history restores two first contacts on a long channel without reviving its deleted legacy conversation", async () => {
  const longChannel = `long_${tenantId}_${"channel".repeat(23)}`, longGateway = "https://first-contact-long.invalid";
  const firstPhone = "5511000020131", secondPhone = "5511000020132", erasedPhone = "5511000020133";
  const oldKey = (phone: string) => `whatsapp_${tenantId}_${longChannel}_${phone}`.slice(0, 220);
  const erasedChat = oldKey(erasedPhone);
  assert.equal(erasedChat, oldKey(firstPhone));
  assert.equal(erasedChat, oldKey(secondPhone));
  await adminDb.collection("chat_identities").doc(erasedChat).create({ tenantId, channelId: longChannel, channel: "whatsapp",
    contactPhone: erasedPhone, chatId: erasedChat });
  await adminDb.collection("tenant_channels").doc(longChannel).create({ ...channelData,
    metadata: { gatewayEndpoint: longGateway, sessionId: `qa-long-${tenantId}` } });
  const lease = adminDb.collection("integration_sync_state").doc(`${tenantId}_evolution_inbox`);
  await lease.set({ tenantId, nextAttemptAt: new Date(0) }, { merge: true });

  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(`${longGateway}/`)) {
      return Response.json({ messages: { records: [row("primeiro contato A", firstPhone, 20),
        row("primeiro contato B", secondPhone, 10), row("contato excluído", erasedPhone, 5)] } });
    }
    if (String(url).startsWith(`${gateway}/`)) return Response.json({ messages: { records: [] } });
    return original(url, init);
  };

  assert.equal((await authenticatedInbox("client_owner")).status, 200);
  const chats = await adminDb.collection("chats").where("tenantId", "==", tenantId).where("channelId", "==", longChannel).get();
  assert.deepEqual(chats.docs.map(chat => chat.get("contactPhone")).sort(), [firstPhone, secondPhone]);
  const messages = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("channelId", "==", longChannel).get();
  const recovered = Object.fromEntries(messages.docs.map(message => [message.get("text"), message.get("chatId")]));
  assert.equal(recovered["primeiro contato A"], chats.docs.find(chat => chat.get("contactPhone") === firstPhone)?.id);
  assert.equal(recovered["primeiro contato B"], chats.docs.find(chat => chat.get("contactPhone") === secondPhone)?.id);
  assert.equal(Object.keys(recovered).length, 2);
  assert.equal((await adminDb.collection("chats").doc(erasedChat).get()).exists, false);
});
