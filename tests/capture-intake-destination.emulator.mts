import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, before, mock } from "node:test";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "",
  FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "",
  GOOGLE_APPLICATION_CREDENTIALS: "",
});

const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { POST: startChat } = await import("../app/api/public/forms/[formId]/chat/start/route.ts");
const { POST: submitForm } = await import("../app/api/public/forms/[formId]/submit/route.ts");
const { GET: getMessages } = await import("../app/api/public/chats/[chatId]/messages/route.ts");
const { enqueueIncomingMessageJob } = await import("../lib/server/ai/queue.ts");
const { loadInboundAssignmentTeam, prepareInboundAssignment, previewInboundAssignment, reserveInboundAssignment } = await import("../lib/server/tenant-routing.ts");
const tenantId = "qa_capture_destination_" + randomUUID();
const ownerId = tenantId + "_owner";
const receiverId = tenantId + "_receiver";
const stage = "qualificacao_site";

before(async () => {
  mock.method(globalThis, "fetch", async () => { throw new Error("External requests are disabled in this test"); });
  const batch = adminDb.batch();
  batch.set(adminDb.collection("tenants").doc(tenantId), { tenantId, status: "active", name: "Capture QA" });
  batch.set(adminDb.collection("pipeline").doc(tenantId), {
    tenantId, stages: [{ id: "entrada_site", label: "Entrada" }, { id: stage, label: "Qualificação" },
      { id: "finalizado", label: "Finalizado", isTerminal: true }],
  });
  for (const [userId, name] of [[ownerId, "Responsável do CRM"], [receiverId, "Pessoa do atendimento"]]) {
    batch.set(adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`), {
      tenantId, userId, name, status: "active", role: "client_agent",
    });
    batch.set(adminDb.collection("users").doc(userId), { tenantId, name, status: "active" });
  }
  await batch.commit();
});

after(async () => {
  mock.restoreAll();
  for (const collection of ["tenants", "tenant_settings", "pipeline", "users", "tenant_users", "capture_forms", "capture_submissions",
    "leads", "lead_identities", "lead_tasks", "lead_notes", "chats", "messages", "contacts", "contact_identity_aliases", "growth_events", "jobs"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    await Promise.all(rows.docs.map((row) => ["leads", "tenant_settings"].includes(collection) ? adminDb.recursiveDelete(row.ref) : row.ref.delete()));
  }
  await adminDb.terminate();
});

async function configureForm(name: string, defaultOwnerId = ownerId) {
  const form = adminDb.collection("capture_forms").doc(`${tenantId}_${name}`);
  await form.set({
    tenantId, name, status: "active", defaultOwnerId, defaultOwnerName: "Nome antigo",
    defaultPipelineStage: stage, tags: ["campanha_site"], fields: [],
  });
  return form;
}

async function enter(handler: typeof startChat, formId: string, person: string, requestId?: string) {
  const req = new Request(`http://localhost/api/public/forms/${formId}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ nome: person, email: `${person}@qa.invalid`, requestId }),
  });
  const response = await handler(req, { params: Promise.resolve({ formId }) });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<{ leadId: string; chatId: string; token: string }>;
}

test("replaying one site opening retains its session, capture entry and CRM customer", async () => {
  const form = await configureForm("retry-opening");
  const requestId = randomUUID().replaceAll("-", "");
  const attempts = await Promise.all([enter(startChat, form.id, "retry-opening", requestId), enter(startChat, form.id, "retry-opening", requestId)]);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal((await form.get()).get("submissionsCount"), 1);
  const captured = await adminDb.collection("capture_submissions").where("tenantId", "==", tenantId).where("formId", "==", form.id).get();
  assert.equal(captured.size, 1);
  assert.equal(captured.docs[0].get("chatId"), attempts[0].chatId);
  const different = new Request(`http://localhost/api/public/forms/${form.id}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ nome: "Dados alterados", requestId }),
  });
  assert.equal((await startChat(different, { params: Promise.resolve({ formId: form.id }) })).status, 409);
});

test("chat history starts with the newest page and recovers older messages without duplicates", async () => {
  const form = await configureForm("message-pages");
  const widget = await enter(startChat, form.id, "message-pages");
  const batch = adminDb.batch();
  for (let index = 0; index < 45; index++) {
    batch.create(adminDb.collection("messages").doc(`${widget.chatId}_${String(index).padStart(2, "0")}`), {
      tenantId, chatId: widget.chatId, sender: "client", text: String(index), createdAt: new Date(1_720_000_000_000),
    });
  }
  for (let index = 0; index < 45; index++) {
    batch.create(adminDb.collection("messages").doc(`${widget.chatId}_system_${index}`), {
      tenantId, chatId: widget.chatId, sender: "system", text: "Aviso interno",
      createdAt: new Date(1_720_000_001_000),
    });
  }
  await batch.commit();
  const url = new URL("http://localhost/messages");
  url.searchParams.set("token", widget.token);
  url.searchParams.set("limit", "40");
  const params = Promise.resolve({ chatId: widget.chatId });
  const newestResponse = await getMessages(new Request(url), { params });
  assert.equal(newestResponse.status, 200);
  const newest = await newestResponse.json();
  assert.deepEqual(newest.items.map((item: { text: string }) => item.text), Array.from({ length: 40 }, (_, index) => String(index + 5)));
  url.searchParams.set("before", newest.olderCursor);
  const olderResponse = await getMessages(new Request(url), { params });
  assert.equal(olderResponse.status, 200);
  const older = await olderResponse.json();
  assert.equal(older.olderCursor, null);
  assert.deepEqual(older.items.map((item: { text: string }) => item.text), ["0", "1", "2", "3", "4"]);
});

test("public history distinguishes the assistant from service replies without exposing staff identities", async () => {
  const form = await configureForm("public-reply-authors");
  const { chatId, token } = await enter(startChat, form.id, "public-reply-authors");
  const baseTime = 1_720_000_000_000;
  const rows = [
    { sender: "agent", senderId: "altum_ai", text: "Pedido encaminhado." },
    { sender: "system", text: "Detalhes internos do encaminhamento." },
    { sender: "agent", senderId: ownerId, text: "Vou conferir para você." },
    { sender: "agent", senderId: "altum_ai", text: "Ainda na fila.", deliveryStatus: "queued", outboundJobId: "qa-queued" },
    { sender: "agent", senderId: "altum_ai", text: "Interrompida durante a transferência.", deliveryStatus: "failed", outboundJobId: "qa-interrupted" },
    { sender: "agent", senderId: ownerId, text: "Pagamento conferido.", deliveryStatus: "sent", outboundJobId: "qa-confirmed" },
  ];
  const batch = adminDb.batch();
  for (const [index, row] of rows.entries()) {
    batch.create(adminDb.collection("messages").doc(`${chatId}_reply_${index}`), {
      tenantId, chatId, ...row, senderName: "Identidade interna", createdAt: new Date(baseTime + index),
    });
  }
  await batch.commit();
  const response = await getMessages(new Request(`http://localhost/messages?token=${token}`), {
    params: Promise.resolve({ chatId }),
  });
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert.deepEqual(items, [
    { id: `${chatId}_reply_0`, sender: "agent", author: "assistant", text: rows[0].text, createdAt: new Date(baseTime).toISOString() },
    { id: `${chatId}_reply_2`, sender: "agent", author: "service", text: rows[2].text, createdAt: new Date(baseTime + 2).toISOString() },
    { id: `${chatId}_reply_5`, sender: "agent", author: "service", text: rows[5].text, createdAt: new Date(baseTime + 5).toISOString() },
  ]);
});

test("a lost site reply acknowledgement resolves through the admitted job without changing the message", async () => {
  const form = await configureForm("reply-receipt");
  const { chatId, token, leadId } = await enter(startChat, form.id, "reply-receipt");
  const pending = randomUUID();
  const messageId = "site_" + createHash("sha256").update(JSON.stringify([tenantId, chatId, pending])).digest("hex");
  const message = adminDb.collection("messages").doc(messageId);
  await message.create({
    tenantId, chatId, leadId, sender: "client", type: "text", channel: "site_chat",
    text: "Receberam minha mensagem?", siteClientRequestId: pending, createdAt: new Date(),
  });
  const before = await message.get();
  const read = (requestId: string) => getMessages(
    new Request(`http://localhost/messages?${new URLSearchParams({ token, pending: requestId })}`),
    { params: Promise.resolve({ chatId }) },
  );
  assert.equal((await (await read(pending)).json()).confirmedRequestId, undefined);
  await enqueueIncomingMessageJob({ tenantId, chatId, messageId, source: "site_chat_widget" });
  assert.equal((await (await read(pending)).json()).confirmedRequestId, pending);
  assert.equal((await (await read(randomUUID())).json()).confirmedRequestId, undefined);
  assert.ok((await message.get()).updateTime?.isEqual(before.updateTime!));
});

test("form and site chat place new customers in the configured stage with the current owner's name", async () => {
  const form = await configureForm("default");
  const widget = await enter(startChat, form.id, "widget-customer");
  const submission = await enter(submitForm, form.id, "form-customer");
  for (const { leadId } of [widget, submission]) {
    const lead = await adminDb.collection("leads").doc(leadId).get();
    assert.equal(lead.get("ownerId"), ownerId);
    assert.equal(lead.get("owner"), "Responsável do CRM");
    assert.equal(lead.get("pipelineStage"), stage);
    assert.ok(lead.get("tags").includes("campanha_site"));
  }
  const chat = await adminDb.collection("chats").doc(widget.chatId).get();
  assert.equal(chat.get("assignedTo"), ownerId);
  assert.equal(chat.get("queueStatus"), "assigned_waiting");
});

test("a saved session resumes its chat and a fresh session keeps the same CRM record without sharing chat history", async () => {
  const form = await configureForm("handoff");
  const first = await enter(startChat, form.id, "returning-customer");
  const chatRef = adminDb.collection("chats").doc(first.chatId);
  await chatRef.update({ assignedTo: receiverId, ownerId: receiverId, ownerName: "Pessoa do atendimento", assignedUserName: "Pessoa do atendimento" });
  await adminDb.collection("messages").add({ tenantId, chatId: first.chatId, text: "Conversa anterior de teste", sender: "client", createdAt: new Date() });
  const recent = await enter(startChat, form.id, "returning-customer");
  assert.equal(recent.leadId, first.leadId);
  assert.notEqual(recent.chatId, first.chatId);
  assert.notEqual(recent.token, first.token);
  const opened = await getMessages(new Request(`http://localhost/messages?token=${first.token}`), { params: Promise.resolve({ chatId: first.chatId }) });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).items[0].text, "Conversa anterior de teste");
  const fresh = await getMessages(new Request(`http://localhost/messages?token=${recent.token}`), { params: Promise.resolve({ chatId: recent.chatId }) });
  assert.equal(fresh.status, 200);
  assert.deepEqual((await fresh.json()).items, []);
  assert.equal((await chatRef.get()).get("assignedTo"), receiverId);
  assert.equal((await adminDb.collection("leads").doc(first.leadId).get()).get("ownerId"), ownerId);
  assert.equal((await form.get()).get("submissionsCount"), 2);
});

test("a configured CRM owner without site chat access keeps the customer while the conversation enters the queue", async () => {
  const member = adminDb.collection("tenant_users").doc(`${tenantId}_${ownerId}`);
  await member.update({ allowedChannels: ["whatsapp"] });
  try {
    const form = await configureForm("limited-channel");
    const result = await enter(startChat, form.id, "limited-channel-customer");
    assert.equal((await adminDb.collection("leads").doc(result.leadId).get()).get("ownerId"), ownerId);
    const chat = await adminDb.collection("chats").doc(result.chatId).get();
    assert.equal(chat.get("assignedTo"), null);
    assert.equal(chat.get("queueStatus"), "unassigned");
  } finally {
    await member.update({ allowedChannels: [] });
  }
});

test("a removed operator is ignored by both public intake routes", async () => {
  const form = await configureForm("blocked", receiverId);
  await adminDb.collection("tenant_users").doc(`${tenantId}_${receiverId}`).update({ status: "blocked" });
  const widget = await enter(startChat, form.id, "owner-removed-widget");
  const submission = await enter(submitForm, form.id, "owner-removed-form");
  for (const { leadId } of [widget, submission]) {
    assert.equal((await adminDb.collection("leads").doc(leadId).get()).get("ownerId"), null);
  }
  assert.equal((await adminDb.collection("chats").doc(widget.chatId).get()).get("assignedTo"), null);
});

test("site chat distribution respects the operator's channel even when general fallback is enabled", async () => {
  await Promise.all([
    adminDb.collection("tenant_users").doc(`${tenantId}_${ownerId}`).update({ allowedChannels: ["whatsapp"] }),
    adminDb.collection("tenant_users").doc(`${tenantId}_${receiverId}`).update({ status: "active", allowedChannels: ["site_chat"] }),
    adminDb.collection("tenant_settings").doc(tenantId).set({
      tenantId, rules: { inbox: { autoAssignOnInbound: true, assignmentMode: "round_robin", fallbackToAnyAgent: true } },
    }),
  ]);
  const form = await configureForm("automatic");
  const result = await enter(startChat, form.id, "auto-routed-customer");
  assert.equal((await adminDb.collection("leads").doc(result.leadId).get()).get("ownerId"), ownerId);
  assert.equal((await adminDb.collection("chats").doc(result.chatId).get()).get("assignedTo"), receiverId);
});

test("simultaneous widget starts respect the last slot and a repeated start keeps the original chat", async () => {
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const chats = adminDb.collection("chats");
  const own = (await chats.where("tenantId", "==", tenantId).where("assignedTo", "==", receiverId).get()).docs
    .filter(row => row.get("status") !== "resolved" && row.get("status") !== "archived").length;
  await Promise.all([
    adminDb.collection("tenant_users").doc(`${tenantId}_${ownerId}`).update({ allowedChannels: ["whatsapp"] }),
    adminDb.collection("tenant_users").doc(`${tenantId}_${receiverId}`).update({ maxOpenChats: own + 1, status: "active", allowedChannels: ["site_chat"] }),
    settings.set({ tenantId, rules: { inbox: { autoAssignOnInbound: true, assignmentMode: "least_loaded" } } }),
  ]);
  const form = await configureForm("last-slot", "");
  const names = ["last-slot-first", "last-slot-second"];
  const requests = ["a".repeat(32), "b".repeat(32)];
  const results = await Promise.all(names.map((name, index) => enter(startChat, form.id, name, requests[index])));
  const states = await adminDb.getAll(...results.map(result => chats.doc(result.chatId)));
  assert.equal(states.filter(row => row.get("assignedTo") === receiverId).length, 1);
  const winner = states.findIndex(row => row.get("assignedTo") === receiverId);
  const waiting = states[1 - winner];
  assert.equal(waiting.get("assignedTo"), null);
  assert.equal(waiting.get("queueStatus"), "unassigned");
  assert.deepEqual(await enter(startChat, form.id, names[winner], requests[winner]), results[winner]);
  const anotherSession = await enter(startChat, form.id, names[winner], "c".repeat(32));
  assert.equal(anotherSession.leadId, results[winner].leadId);
  assert.equal((await chats.doc(anotherSession.chatId).get()).get("assignedTo"), null);
  assert.equal((await adminDb.collection("leads").doc(anotherSession.leadId).get()).get("ownerId"), receiverId);
  await states[winner].ref.update({ status: "resolved" });
  const next = await enter(startChat, form.id, "after-release", "d".repeat(32));
  assert.equal((await chats.doc(next.chatId).get()).get("assignedTo"), receiverId);
  assert.equal((await settings.collection("inbound_routing_reservations").get()).size, 0);
});

test("an in-flight widget reserves capacity against other assignments until it expires", async () => {
  const routing = { channel: "site_chat", requireChannelAccess: true };
  const settings = adminDb.collection("tenant_settings").doc(tenantId);
  const reservations = settings.collection("inbound_routing_reservations");
  const open = (await adminDb.collection("chats").where("tenantId", "==", tenantId).where("assignedTo", "==", receiverId).get()).docs
    .filter(row => row.get("status") !== "resolved" && row.get("status") !== "archived").length;
  await adminDb.collection("tenant_users").doc(`${tenantId}_${receiverId}`).update({ maxOpenChats: open + 1 });
  const id = tenantId + "_interrupted";
  assert.equal((await reserveInboundAssignment(tenantId, id, routing))?.userId, receiverId);
  assert.equal((await reserveInboundAssignment(tenantId, id, routing))?.userId, receiverId);
  assert.equal((await reservations.get()).size, 1);
  const team = await loadInboundAssignmentTeam(tenantId, routing);
  const preview = () => adminDb.runTransaction(tx => prepareInboundAssignment(tx, tenantId, team, routing));
  assert.equal(await preview(), null);
  const simulation = await previewInboundAssignment(tenantId, {
    assignmentMode: "least_loaded", autoAssignOnInbound: true, prioritizeHighPriority: true, preferOnlineAgents: true,
    strictChannelRouting: true, fallbackToAnyAgent: true, businessHoursOnly: false, defaultTeam: "comercial",
  }, "site_chat", "current");
  assert.equal(simulation.reason, "at_capacity");
  assert.equal(simulation.team.find(person => person.name === "Pessoa do atendimento")?.reserved, 1);
  await reservations.doc(id).update({ expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await preview())?.operator.userId, receiverId);
  assert.equal((await reserveInboundAssignment(tenantId, id + "_next", routing))?.userId, receiverId);
  assert.equal((await reservations.doc(id).get()).exists, false);
});
