import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { qaWaveBuffer } from "./fixtures/audio-wave.mts";

// This test requires scripts/serve-inbox-qa.mjs and the local Firebase emulators.
const projectId = "demo-altum-qa-lab";
Object.assign(process.env, {
  FIREBASE_PROJECT_ID: projectId, NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId, GCLOUD_PROJECT: projectId,
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", COMMERCIAL_OS_EXECUTION_ENABLED: "1",
  FIREBASE_STORAGE_EMULATOR_HOST: "127.0.0.1:9199", STORAGE_EMULATOR_HOST: "http://127.0.0.1:9199",
  FIREBASE_STORAGE_BUCKET: "demo-altum-qa-lab.appspot.com", NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: "demo-altum-qa-lab.appspot.com",
});

const { adminDb, adminStorage } = await import("../app/lib/server/firebase-admin.ts");
const { queueTenantChatText, queueTenantChatMediaBuffer, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");
const { seedCommercialOsExecutionCertificate } = await import("./helpers/commercial-os-certification.mts");
const { conversationCaseRouteRef, recordRoutedCommercialEvent } = await import("../lib/server/commercial-os/case-routing.ts");
const { commercialCaseWorkRef } = await import("../lib/server/commercial-os/case-work-queue.ts");
const { commercialObservationJobRef, runCommercialObservationRepairPass } = await import("../lib/server/commercial-os/observation-job.ts");
const { transferCommercialCase } = await import("../lib/server/commercial-os/case-store.ts");
const { createOperatingPlanVersion, activateOperatingPlanVersion } = await import("../lib/server/commercial-os/operating-plan.ts");
const { proposeCommercialAction, getCommercialAction } = await import("../lib/server/commercial-os/action-store.ts");
const { executeCommercialTextAction } = await import("../lib/server/commercial-os/text-executor.ts");
const { commercialRepairRef } = await import("../lib/server/commercial-os/repair-queue.ts");
const { runCommercialRepairPass } = await import("../lib/server/commercial-os/repair-worker.ts");
const { whatsappDeliveryStateRef } = await import("../lib/server/whatsapp-delivery-status.ts");

const tenantId = `qa_http_evolution_${randomUUID()}`;
const caseId = `${tenantId}_chat`;
const channelId = `${tenantId}_channel`;
const phoneNumberId = `${tenantId}_number`;
const providerReference = `${tenantId}_provider_message`;
const headerToken = "qa-only-evolution-token";
const target = { tenantId, caseId, actionId: "reply" };
const phone = "5531999999999";
const lid = "432198765432101@lid";
const owner = { kind: "agent" as const, id: "sales" };
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

test("an authenticated Evolution message reaches a detached conversation without opening a CRM record", async () => {
  const company = `${tenantId}_detached`, channelKey = `${company}_channel`, chatId = `${company}_chat`;
  const eventId = `${company}_message`, holder = `${company}_owner`;
  const channel = adminDb.collection("tenant_channels").doc(channelKey), chat = adminDb.collection("chats").doc(chatId);
  const settings = adminDb.collection("tenant_settings").doc(company);
  await Promise.all([
    channel.create({ tenantId: company, type: "whatsapp", provider: "evolution", status: "active", phoneNumberId: channelKey,
      accessToken: headerToken, metadata: { gatewayEndpoint: "http://127.0.0.1:3199", sessionId: "qa-fixture" } }),
    chat.create({ tenantId: company, channel: "whatsapp", channelId: channelKey, contactPhone: phone,
      leadId: null, opportunityUnlinked: true, assignedTo: holder, ownerId: holder, status: "open" }),
    settings.create({ tenantId: company, ai: { enabled: false, responsePaused: true } }),
  ]);
  try {
    const reply = await fetch("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
      headers: { "Content-Type": "application/json", "x-altum-whatsapp-channel-id": channelKey, Authorization: `Bearer ${headerToken}` },
      body: JSON.stringify({ event: "messages.upsert", instance: "qa-fixture", data: { key: { id: eventId, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
        messageTimestamp: Date.now(), message: { conversation: "Quero continuar com a equipe." } } }),
      signal: AbortSignal.timeout(120_000) });
    assert.equal(reply.status, 200, await reply.text());
    const rows = await adminDb.collection("messages").where("tenantId", "==", company).where("chatId", "==", chatId).get();
    assert.equal(rows.size, 1);
    assert.equal(rows.docs[0].get("text"), "Quero continuar com a equipe.");
    assert.equal((await chat.get()).get("leadId"), null);
    assert.equal((await chat.get()).get("assignedTo"), holder);
    assert.ok((await adminDb.collection("leads").where("tenantId", "==", company).get()).empty);
  } finally {
    for (const name of ["messages", "chat_identities", "contacts", "contact_identity_aliases", "webhook_events", "leads"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", company).get();
      await Promise.all(rows.docs.map(doc => adminDb.recursiveDelete(doc.ref)));
    }
    await Promise.all([channel, chat, settings].map(ref => ref.delete()));
  }
});

test("late Evolution messages stay in the Inbox without changing the active case or its queued request", async () => {
  const company = `${tenantId}_ordering`, chatId = `${company}_chat`, channelKey = `${company}_channel`;
  const chat = adminDb.collection("chats").doc(chatId);
  const channel = adminDb.collection("tenant_channels").doc(channelKey);
  const commercialCase = adminDb.collection("commercial_cases_v1").doc(hash(company, chatId));
  const work = commercialCaseWorkRef({ tenantId: company, caseId: chatId });
  const timestamp = Date.now();

  async function sendInbound(id: string, text: string, occurredAt: number) {
    const response = await fetch("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
      headers: { "Content-Type": "application/json", "x-altum-whatsapp-channel-id": channelKey, Authorization: `Bearer ${headerToken}` },
      body: JSON.stringify({ event: "messages.upsert", data: { key: { id: `${company}_${id}`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
        messageTimestamp: occurredAt, message: { conversation: text } } }), signal: AbortSignal.timeout(120_000) });
    assert.equal(response.status, 200);
    return response.json();
  }

  try {
    await Promise.all([
      channel.create({ tenantId: company, type: "whatsapp", provider: "evolution", status: "active", phoneNumberId: channelKey,
        accessToken: headerToken, metadata: { gatewayEndpoint: "http://127.0.0.1:3199", sessionId: "qa-fixture" } }),
      chat.create({ tenantId: company, channel: "whatsapp", channelId: channelKey, contactPhone: phone,
        status: "open", contactPhotoSource: "whatsapp_profile_cached" }),
    ]);
    await createOperatingPlanVersion({ tenantId: company, versionId: "v1", name: "QA ordering", businessType: "retail",
      roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "deny", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId: company, versionId: "v1", expectedRevision: 0, activationId: "qa-ordering" });
    await seedCommercialOsExecutionCertificate(company);

    const current = await sendInbound("current", "Agora quero a camisa azul.", timestamp);
    assert.equal(current.outOfOrder, false);
    const [caseBefore, workBefore] = await Promise.all([commercialCase.get(), work.get()]);
    assert.ok(caseBefore.exists && workBefore.exists);

    const older = ["Antes eu queria a camisa vermelha.", "A opção anterior era verde."];
    const late = await Promise.all(older.map((text, index) => sendInbound(`late-${index}`, text, timestamp - (index + 1) * 120_000)));
    assert.ok(late.every((result) => result.outOfOrder === true));
    assert.equal((await sendInbound("late-0", older[0], timestamp - 120_000)).status, "ignored_duplicate_message");

    const [chatAfter, caseAfter, workAfter, messages, history] = await Promise.all([
      chat.get(), commercialCase.get(), work.get(), adminDb.collection("messages").where("tenantId", "==", company).where("chatId", "==", chatId).get(),
      commercialCase.collection("historical_events").get(),
    ]);
    assert.equal(chatAfter.get("lastMessage"), "Agora quero a camisa azul.");
    assert.equal(caseAfter.get("version"), caseBefore.get("version"));
    assert.equal(workAfter.get("revision"), workBefore.get("revision"));
    assert.equal(workAfter.get("latestSourceId"), workBefore.get("latestSourceId"));
    assert.equal(history.size, older.length);
    for (const text of older) {
      const message = messages.docs.find((row) => row.get("text") === text);
      assert.ok(message);
      assert.ok(history.docs.some((row) => row.get("referenceId") === message.id && row.get("requiresHumanReview") === true));
    }
    assert.equal((await commercialCase.collection("events").get()).size, 1);
  } finally {
    for (const name of ["messages", "chat_identities", "contacts", "contact_identity_aliases", "whatsapp_webhook_events", "leads",
      "commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
      "commercial_os_case_work_v1", "commercial_os_activation_heads_v1", "commercial_os_observation_jobs_v1"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", company).get();
      await Promise.all(rows.docs.map((doc) => adminDb.recursiveDelete(doc.ref)));
    }
    await Promise.all([chat.delete(), channel.delete(), adminDb.collection("tenant_settings").doc(company).delete()]);
  }
});

test("an acknowledged Evolution message survives a failed case write and a worker can recover it once", async () => {
  const company = `${tenantId}_recovery`, chatId = `${company}_chat`, channelKey = `${company}_channel`;
  const channel = adminDb.collection("tenant_channels").doc(channelKey), chat = adminDb.collection("chats").doc(chatId);
  const route = conversationCaseRouteRef(adminDb, company, chatId);
  const payload = JSON.stringify({ event: "messages.upsert", data: { key: { id: `${company}_inbound`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
    messageTimestamp: Date.now(), message: { conversation: "Meu último pedido precisa de ajuda." } } });
  async function webhook() {
    const response = await fetch("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
      headers: { "Content-Type": "application/json", "x-altum-whatsapp-channel-id": channelKey, Authorization: `Bearer ${headerToken}` },
      body: payload, signal: AbortSignal.timeout(120_000) });
    assert.equal(response.status, 200);
    return response.json();
  }
  try {
    await Promise.all([
      channel.create({ tenantId: company, type: "whatsapp", provider: "evolution", status: "active", phoneNumberId: channelKey, accessToken: headerToken,
        metadata: { gatewayEndpoint: "http://127.0.0.1:3199", sessionId: "qa-fixture" } }),
      chat.create({ tenantId: company, channel: "whatsapp", channelId: channelKey, contactPhone: phone,
        status: "open", contactPhotoSource: "whatsapp_profile_cached" }),
      route.create({ tenantId: company, chatId, activeCaseId: chatId, version: 0 }),
    ]);
    await createOperatingPlanVersion({ tenantId: company, versionId: "v1", name: "QA recovery", businessType: "retail",
      roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "deny", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId: company, versionId: "v1", expectedRevision: 0, activationId: "qa-recovery" });
    await seedCommercialOsExecutionCertificate(company);

    assert.equal((await webhook()).status, "ok");
    const messages = await adminDb.collection("messages").where("tenantId", "==", company).where("chatId", "==", chatId).get();
    assert.equal(messages.size, 1);
    const message = messages.docs[0];
    const journal = commercialObservationJobRef({ tenantId: company, messageId: message.id });
    const pending = await journal.get();
    assert.ok(pending.createTime?.isEqual(message.createTime));
    assert.equal(pending.get("status"), "pending");
    assert.equal(pending.get("lastErrorCode"), "invalid_conversation_route");
    assert.equal(pending.get("attempts"), 1);
    const work = commercialCaseWorkRef({ tenantId: company, caseId: chatId });
    assert.equal((await work.get()).exists, false);

    await route.delete();
    assert.equal((await webhook()).status, "ignored_duplicate_message");
    assert.equal((await route.get()).exists, false);
    await journal.update({ dueAtMs: Date.now() - 1 });
    // This test process is independent from the web application that acknowledged the webhook.
    const repaired = await Promise.all([runCommercialObservationRepairPass({ limit: 10 }), runCommercialObservationRepairPass({ limit: 10 })]);
    assert.equal(repaired.reduce((count, pass) => count + pass.resolved, 0), 1);
    const current = adminDb.collection("commercial_cases_v1").doc(hash(company, chatId));
    const events = await current.collection("events").get();
    assert.equal(events.size, 1);
    assert.equal(events.docs[0].get("referenceId"), message.id);
    assert.equal((await journal.get()).get("status"), "resolved");
    assert.equal((await work.get()).get("revision"), 1);
    assert.equal((await work.get()).get("status"), "pending");
    assert.equal((await runCommercialObservationRepairPass({ limit: 10 })).resolved, 0);
  } finally {
    for (const name of ["messages", "chat_identities", "contacts", "contact_identity_aliases", "whatsapp_webhook_events", "leads",
      "commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
      "commercial_os_case_work_v1", "commercial_os_activation_heads_v1", "commercial_os_observation_jobs_v1"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", company).get();
      await Promise.all(rows.docs.map((doc) => adminDb.recursiveDelete(doc.ref)));
    }
    await Promise.all([channel.delete(), chat.delete(), route.delete(), adminDb.collection("tenant_settings").doc(company).delete()]);
  }
});

test("simulated Evolution carries text, voice, image and document into the case and confirms human replies", async () => {
  const company = `${tenantId}_transport`, chatId = `${company}_chat`, channelKey = `${company}_channel`;
  const channel = adminDb.collection("tenant_channels").doc(channelKey), chat = adminDb.collection("chats").doc(chatId);
  const bucket = adminStorage.bucket("demo-altum-qa-lab.appspot.com");
  const actor = { id: `${company}_human`, name: "Atendente QA" };
  const text = "Precisamos conferir este pedido.";
  const samples = [
    { kind: "audio" as const, id: `${company}_voice`, name: "qa.wav", mime: "audio/wav", bytes: qaWaveBuffer() },
    { kind: "image" as const, id: `${company}_image`, name: "qa.png", mime: "image/png",
      bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=", "base64") },
    { kind: "document" as const, id: `${company}_document`, name: "qa.txt", mime: "text/plain", bytes: Buffer.from("Documento fictício da Altum") },
  ];
  const downloads: string[] = [];
  const sends: Array<{ path: string | undefined; token: string | string[] | undefined; body: Record<string, unknown> }> = [];
  const gateway = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.setHeader("Content-Type", "application/json");
    if (req.headers.apikey !== headerToken) { res.writeHead(401).end("{}"); return; }
    if (req.url === "/chat/getBase64FromMediaMessage/qa-transport") {
      const sample = samples.find((item) => item.id === body.message?.key?.id);
      if (!sample) { res.writeHead(404).end("{}"); return; }
      downloads.push(sample.id);
      res.end(JSON.stringify({ base64: sample.bytes.toString("base64"), mimetype: sample.mime, fileName: sample.name }));
      return;
    }
    if (req.url?.startsWith("/message/")) {
      sends.push({ path: req.url, token: req.headers.apikey, body });
      res.end(JSON.stringify({ key: { id: `transport-out-${sends.length}` } }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");

  async function webhook(event: string, data: Record<string, unknown>) {
    const reply = await fetch("http://127.0.0.1:3199/api/webhooks/whatsapp", { method: "POST",
      headers: { "Content-Type": "application/json", "x-altum-whatsapp-channel-id": channelKey, Authorization: `Bearer ${headerToken}` },
      body: JSON.stringify({ event, data }), signal: AbortSignal.timeout(120_000) });
    assert.equal(reply.status, 200);
    return reply.json();
  }

  try {
    await Promise.all([
      channel.create({ tenantId: company, type: "whatsapp", provider: "evolution", status: "active", phoneNumberId: channelKey, accessToken: headerToken,
        metadata: { gatewayEndpoint: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, sessionId: "qa-transport" } }),
      chat.create({ tenantId: company, channel: "whatsapp", channelId: channelKey, contactPhone: phone,
        status: "open", contactPhotoSource: "whatsapp_profile_cached", assignedTo: actor.id, ownerId: actor.id }),
      adminDb.collection("tenant_users").doc(`${company}_${actor.id}`).create({ tenantId: company,
        userId: actor.id, role: "client_owner", status: "active" }),
    ]);
    await createOperatingPlanVersion({ tenantId: company, versionId: "v1", name: "QA transport", businessType: "retail",
      roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "deny", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId: company, versionId: "v1", expectedRevision: 0, activationId: "qa-transport" });
    await seedCommercialOsExecutionCertificate(company);
    const timestamp = Date.now() - 20_000;
    const inbound = (id: string, message: Record<string, unknown>, index: number) => ({
      key: { id, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false }, messageTimestamp: timestamp + index * 1000, message,
    });
    await webhook("messages.upsert", inbound(`${company}_text`, { conversation: text }, 0));
    for (const [index, sample] of samples.entries()) {
      const data = inbound(sample.id, { [`${sample.kind}Message`]: { mimetype: sample.mime, fileName: sample.name } }, index + 1);
      await webhook("messages.upsert", data);
      assert.equal((await webhook("messages.upsert", data)).status, "ignored_duplicate_message");
    }
    const incoming = await adminDb.collection("messages").where("tenantId", "==", company).where("chatId", "==", chatId).get();
    const events = await adminDb.collection("commercial_cases_v1").doc(hash(company, chatId)).collection("events").get();
    assert.equal(incoming.size, 4);
    assert.deepEqual(events.docs.map((row) => row.get("referenceId")).sort(), incoming.docs.map((row) => row.id).sort());
    assert.equal(incoming.docs.find((row) => row.get("type") === "text")?.get("text"), text);
    assert.deepEqual(downloads, samples.map((sample) => sample.id));
    for (const sample of samples) {
      const stored = incoming.docs.find((row) => row.get("type") === sample.kind);
      assert.equal(stored?.get("mediaProcessingStatus"), "ready");
      assert.equal(stored?.get("mediaMimeType"), sample.mime);
      assert.deepEqual((await bucket.file(stored?.get("mediaUrl")).download())[0], sample.bytes);
    }

    const queuedText = { tenantId: company, chatId, text: "Recebi seu pedido.", actor, clientRequestId: "transport-text-001" };
    const queue = [() => queueTenantChatText(queuedText), ...samples.map((sample) => () =>
      queueTenantChatMediaBuffer({ tenantId: company, chatId, buffer: sample.bytes, mediaType: sample.kind,
        contentType: sample.mime, filename: sample.name, actor, clientRequestId: `transport-${sample.kind}-001` }))];
    for (const [index, enqueue] of queue.entries()) {
      const queued = await enqueue();
      const sent = await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 });
      assert.equal(sent.results[0]?.status, "sent", JSON.stringify(sent));
      const row = adminDb.collection("messages").doc(queued.messageId);
      assert.equal((await row.get()).get("deliveryStatus"), "sent");
      const data = { key: { id: `transport-out-${index + 1}`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: true }, status: "DELIVERY_ACK" };
      assert.equal((await webhook("messages.update", data)).matchedMessages, 1);
      await webhook("messages.update", data);
      assert.equal((await row.get()).get("deliveryStatus"), "delivered");
      assert.equal((await enqueue()).jobId, queued.jobId);
      assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "skipped");
    }
    assert.deepEqual(sends.map((send) => [send.path, send.body.number]),
      ["sendText", "sendWhatsAppAudio", "sendMedia", "sendMedia"].map((route) => [`/message/${route}/qa-transport`, phone]));
    assert.equal(sends[0].body.text, queuedText.text);
    const audio = Buffer.from(String(sends[1].body.audio), "base64");
    assert.equal(audio.subarray(0, 4).toString(), "OggS");
    assert.ok(audio.includes(Buffer.from("OpusHead")));
    assert.equal(sends[1].body.encoding, false);
    for (const [index, sample] of samples.slice(1).entries()) {
      const request = sends[index + 2].body;
      assert.equal(request.mediatype, sample.kind);
      assert.equal(request.fileName, sample.name);
      assert.deepEqual(Buffer.from(String(request.media), "base64"), sample.bytes);
    }
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    for (const name of ["messages", "chat_identities", "contacts", "contact_identity_aliases", "whatsapp_webhook_events", "leads",
      "commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1", "commercial_conversation_routes_v1",
      "commercial_os_case_work_v1", "commercial_os_activation_heads_v1", "commercial_os_observation_jobs_v1", "whatsapp_delivery_events",
      "chat_outbound_jobs", "chat_outbound_locks", "chat_media_uploads", "chat_state", "crm_observation_jobs", "tenant_users"]) {
      const rows = await adminDb.collection(name).where("tenantId", "==", company).get();
      await Promise.all(rows.docs.map((doc) => adminDb.recursiveDelete(doc.ref)));
    }
    const prefix = `chat-media/${company}/`;
    const [files] = await bucket.getFiles({ prefix });
    assert.ok(files.every((file) => file.name.startsWith(prefix)));
    await Promise.all(files.map((file) => file.delete({ ignoreNotFound: true })));
    await Promise.all([chat.delete(), channel.delete(), adminDb.collection("tenant_settings").doc(company).delete()]);
  }
});

test("HTTP Evolution receipt keeps identity and updates the operation only after a scoped lookup", async () => {
  // Fixtures for the provider lookup never leave loopback.
  let lookups = 0;
  let lookupMatches = false;
  const gateway = createServer(async (req, res) => {
    lookups++;
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/chat/findMessages/qa-fixture");
      assert.equal(req.headers.apikey, headerToken);
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString("utf8")), {
        where: { key: { id: providerReference, fromMe: true } }, page: 1, offset: 2,
      });
      lookupMatches = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messages: { total: 1, records: [{ key: {
        id: providerReference, fromMe: true, remoteJid: lid, remoteJidAlt: `${phone}@s.whatsapp.net`,
      } }] } }));
    } catch {
      res.writeHead(400).end();
    }
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");

  const messageRef = adminDb.collection("messages").doc(hash(tenantId, caseId, target.actionId, "outbound"));
  const foreignMessage = adminDb.collection("messages").doc(`${tenantId}_foreign`);
  const trigger = adminDb.collection("messages").doc(`${tenantId}_inbound`);
  const chat = adminDb.collection("chats").doc(caseId);
  const channel = adminDb.collection("tenant_channels").doc(channelId);
  const stateRef = whatsappDeliveryStateRef(tenantId, phoneNumberId, providerReference);
  const repairRef = commercialRepairRef({ ...target, kind: "whatsapp_receipt" });
  try {
    await Promise.all([
      channel.set({ tenantId, type: "whatsapp", provider: "evolution", status: "active", phoneNumberId, accessToken: headerToken,
        metadata: { gatewayEndpoint: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, sessionId: "qa-fixture" } }),
      chat.set({ tenantId, channel: "whatsapp", channelId, channelPhoneNumberId: phoneNumberId, contactPhone: phone }),
      trigger.set({ tenantId, chatId: caseId, sender: "client", channel: "whatsapp", text: "Mensagem fictícia" }),
      foreignMessage.set({ tenantId: `${tenantId}_other`, channelPhoneNumberId: phoneNumberId, metaMessageId: providerReference,
        sender: "agent", status: "sent", deliveryStatus: "sent" }),
    ]);
    await createOperatingPlanVersion({ tenantId, versionId: "v1", name: "QA", businessType: "retail",
      roles: [{ roleId: "sales", assignees: [owner], actions: { send_text: "execute", send_media: "deny" } }] });
    await activateOperatingPlanVersion({ tenantId, versionId: "v1", expectedRevision: 0, activationId: "qa-start" });
    await seedCommercialOsExecutionCertificate(tenantId);
    await recordRoutedCommercialEvent({ tenantId, chatId: caseId, sourceId: `inbound:${trigger.id}`,
      kind: "customer_message", referenceId: trigger.id });
    await transferCommercialCase({ tenantId, caseId, transferId: "qa-assign", expectedVersion: 1, to: owner, reason: "QA" });
    await proposeCommercialAction({ ...target, expectedVersion: 2, kind: "send_text", targetId: phone,
      text: "Resposta fictícia", requestedBy: owner, roleId: "sales" });
    let sends = 0;
    const sent = await executeCommercialTextAction(target, { sendText: async () => {
      sends++;
      return { provider: "evolution", externalMessageId: providerReference, payload: {} };
    } });
    assert.equal(sent.status, "accepted");

    const post = (accessToken: string, receiptStatus: string, fromMe = true, instance = "qa-fixture") => fetch("http://127.0.0.1:3199/api/webhooks/whatsapp", {
      method: "POST", headers: { "Content-Type": "application/json", "x-altum-whatsapp-channel-id": channelId,
        Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ event: "messages.update", instance, data: { keyId: providerReference, remoteJid: lid, fromMe, status: receiptStatus } }),
      signal: AbortSignal.timeout(120_000),
    });
    assert.equal((await post("qa-wrong-token", "READ")).status, 401);
    const staleReceipt = await post(headerToken, "READ", true, "qa-previous-session");
    assert.equal(staleReceipt.status, 200);
    assert.equal((await staleReceipt.json()).status, "ignored_evolution_instance_mismatch");
    assert.equal((await stateRef.get()).get("deliveryStatus"), "sent");
    const serverAck = await post(headerToken, "SERVER_ACK");
    assert.equal((await serverAck.json()).status, "ok_status_update");
    assert.equal((await getCommercialAction(target))?.status, "accepted");
    const inbound = await post(headerToken, "READ", false);
    assert.equal((await inbound.json()).status === "ok_status_update", false);
    assert.equal((await stateRef.get()).get("deliveryStatus"), "sent");
    const response = await post(headerToken, "READ");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "ok_status_update");
    assert.equal(body.tenantId, tenantId);
    assert.equal(body.matchedMessages, 1);
    assert.equal((await stateRef.get()).get("deliveryRecipientJid"), lid);
    assert.equal((await messageRef.get()).get("deliveryStatus"), "sent");
    assert.equal((await repairRef.get()).get("status"), "pending");
    assert.equal(lookups, 0);

    assert.equal((await runCommercialRepairPass({ tenantId })).repaired, 1);
    assert.equal(lookupMatches, true);
    assert.equal((await messageRef.get()).get("deliveryStatus"), "read");
    assert.equal((await getCommercialAction(target))?.status, "delivered");
    assert.equal((await repairRef.get()).get("status"), "resolved");
    const firstReadAt = (await stateRef.get()).get("deliveryAt").toMillis();
    assert.equal((await post(headerToken, "READ")).status, 200);
    assert.equal((await post(headerToken, "DELIVERY_ACK")).status, 200);
    const receipts = await adminDb.collection("whatsapp_delivery_events").where("tenantId", "==", tenantId).get();
    const loggedStatuses = receipts.docs.filter((row) => row.get("recordType") === "event").map((row) => row.get("status"));
    assert.equal(loggedStatuses.filter((status) => status === "read").length, 1);
    assert.equal((await stateRef.get()).get("deliveryAt").toMillis(), firstReadAt);
    for (const status of ["PENDING", "DELETED"]) {
      const update = await post(headerToken, status);
      assert.equal(update.status, 200);
      assert.equal((await update.json()).status, "ignored_evolution_event");
    }
    assert.equal((await messageRef.get()).get("deliveryStatus"), "read");
    assert.equal((await foreignMessage.get()).get("deliveryStatus"), "sent");
    assert.equal((await repairRef.get()).get("status"), "resolved");
    assert.equal(lookups, 1);
    assert.equal(sends, 1);
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    const collections = ["commercial_cases_v1", "commercial_source_claims_v1", "commercial_operating_plan_heads_v1",
      "commercial_conversation_routes_v1", "commercial_os_activation_heads_v1", "commercial_provider_dispatch_fences_v1",
      "commercial_provider_message_bindings_v1", "whatsapp_delivery_events"];
    for (const name of collections) {
      const rows = await adminDb.collection(name).where("tenantId", "==", tenantId).get();
      for (const row of rows.docs) await adminDb.recursiveDelete(row.ref);
    }
    await Promise.all([messageRef.delete(), foreignMessage.delete(), trigger.delete(), chat.delete(), channel.delete(),
      adminDb.collection("tenant_settings").doc(tenantId).delete(),
      adminDb.recursiveDelete(adminDb.collection("commercial_os_repairs_v1").doc(tenantId))]);
    await adminDb.terminate();
  }
});
