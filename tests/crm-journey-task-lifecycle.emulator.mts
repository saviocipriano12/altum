import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { randomUUID } from "node:crypto";

Object.assign(process.env, {
  FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", GCLOUD_PROJECT: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  OPENAI_API_KEY: "", ALTUM_CRM_SEMANTIC_ENABLED: "0",
});
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "Only isolated local transport is allowed");
  return originalFetch(input, init);
};
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { syncLeadCommercialState: sync } = await import("../lib/server/crm/operations.ts");
const { observeConversationCommercialState: observe } = await import("../lib/server/crm/conversation-intelligence.ts");
const tenantId = `qa_journey_lifecycle_${Date.now()}_${randomUUID().slice(0, 6)}`;
let sequence = 0;
before(async () => {
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: false, responsePaused: true } });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true }, limits: {} });
  await adminDb.collection("pipeline").doc(tenantId).set({ tenantId, stages: [
    { id: "captado", label: "Captado", position: 0 }, { id: "contato", label: "Contato", position: 1 },
    { id: "ganho", label: "Ganho", position: 2, isTerminal: true },
  ] });
});
after(async () => {
  mock.restoreAll();
  globalThis.fetch = originalFetch;
  for (const collection of ["tenant_settings", "tenant_entitlements", "pipeline", "leads", "chats", "messages", "lead_tasks", "ai_logs", "crm_conversation_observations"])
    for (const doc of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  await adminDb.terminate();
});
async function fixture() {
  const prefix = `${tenantId}_${++sequence}`, lead = adminDb.collection("leads").doc(prefix), chat = adminDb.collection("chats").doc(`${prefix}_chat`);
  await lead.set({ tenantId, nome: "Cliente fictício", pipelineStage: "captado", ownerId: "seller_qa", createdAt: new Date() });
  assert.ok(await sync({ tenantId, leadId: lead.id, allowStageAdvance: false }));
  const tasks = () => adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", lead.id).get();
  const firstContact = (await tasks()).docs.find(doc => doc.get("reasonCode") === "sales_journey_send_first_contact"); assert.ok(firstContact);
  await chat.set({ tenantId, leadId: lead.id, channel: "whatsapp", createdAt: new Date() });
  const message = async (sender: "client" | "agent", overrides: Record<string, unknown> = {}) => {
    const ref = adminDb.collection("messages").doc();
    await ref.set({ tenantId, chatId: chat.id, leadId: lead.id, sender, text: sender === "client" ? "Olá, quero saber mais" : "Olá! Como posso ajudar?", createdAt: new Date(), ...overrides });
    const row = (await ref.get()).data()!;
    await chat.update({ lastMessage: row.text, lastMessageTime: row.createdAt,
      [sender === "client" ? "lastClientMessageAt" : "lastAgentMessageAt"]: row.createdAt });
    return ref;
  };
  return { lead, chat, tasks, firstContact, message };
}

test("a customer response replaces the untouched automatic first-contact task", async () => {
  const f = await fixture(), source = await f.message("client");
  assert.equal((await observe({ tenantId, chatId: f.chat.id, messageId: source.id })).observed, true);
  assert.equal((await f.firstContact.ref.get()).get("status"), "canceled");
  const tasks = (await f.tasks()).docs;
  assert.equal(tasks.filter(doc => doc.get("reasonCode") === "sales_journey_send_first_contact" && doc.get("status") === "pending").length, 0);
  assert.equal(tasks.filter(doc => doc.get("reasonCode") === "sales_journey_reply_now" && doc.get("status") === "pending").length, 1);
});

test("an accepted outbound completes reply work and a later customer response removes waiting work", async () => {
  const f = await fixture(), inbound = await f.message("client");
  await observe({ tenantId, chatId: f.chat.id, messageId: inbound.id });
  const reply = (await f.tasks()).docs.find(doc => doc.get("reasonCode") === "sales_journey_reply_now"); assert.ok(reply);
  const outbound = await f.message("agent", { deliveryStatus: "sent" });
  await observe({ tenantId, chatId: f.chat.id, messageId: outbound.id });
  assert.equal((await reply.ref.get()).get("status"), "done");
  const waiting = (await f.tasks()).docs.find(doc => doc.get("reasonCode") === "sales_journey_wait_for_reply"); assert.ok(waiting);
  const additional = await f.message("agent", { deliveryStatus: "sent" }); await observe({ tenantId, chatId: f.chat.id, messageId: additional.id });
  assert.equal((await waiting.ref.get()).get("status"), "canceled");
  assert.equal((await waiting.ref.get()).get("resolutionReason"), "waiting_restarted");
  const currentWaiting = (await f.tasks()).docs.filter(doc => doc.get("reasonCode") === "sales_journey_wait_for_reply" && doc.get("status") === "pending");
  assert.equal(currentWaiting.length, 1); assert.notEqual(currentWaiting[0].id, waiting.id);
  const returned = await f.message("client"); await observe({ tenantId, chatId: f.chat.id, messageId: returned.id });
  assert.equal((await currentWaiting[0].ref.get()).get("status"), "canceled");
  assert.equal((await f.tasks()).docs.filter(doc => doc.get("reasonCode") === "sales_journey_reply_now" && doc.get("status") === "pending").length, 1);
});

test("human-edited tasks remain pending and conversation observation does not revive a completed task", async () => {
  const f = await fixture();
  await f.firstContact.ref.update({ source: "manual", version: 2, title: "Ligar no horário combinado", updatedBy: "seller_qa" });
  const first = await f.message("client"); await observe({ tenantId, chatId: f.chat.id, messageId: first.id });
  assert.equal((await f.firstContact.ref.get()).get("status"), "pending");
  assert.equal((await f.firstContact.ref.get()).get("title"), "Ligar no horário combinado");
  const reply = (await f.tasks()).docs.find(doc => doc.get("reasonCode") === "sales_journey_reply_now"); assert.ok(reply);
  const outbound = await f.message("agent", { deliveryStatus: "sent" }); await observe({ tenantId, chatId: f.chat.id, messageId: outbound.id });
  const events = f.lead.collection("events").where("taskId", "==", reply.id);
  const count = (await events.get()).size;
  await observe({ tenantId, chatId: f.chat.id, messageId: outbound.id });
  assert.equal((await events.get()).size, count); assert.equal((await reply.ref.get()).get("status"), "done");
  assert.equal((await f.firstContact.ref.get()).get("status"), "pending");
});

test("unsent and unconfirmed outbound records do not complete response work", async () => {
  const f = await fixture(), inbound = await f.message("client"); await observe({ tenantId, chatId: f.chat.id, messageId: inbound.id });
  const reply = (await f.tasks()).docs.find(doc => doc.get("reasonCode") === "sales_journey_reply_now"); assert.ok(reply);
  for (const deliveryStatus of ["queued", "sending", "failed", "pending_confirmation", "canceled"]) {
    const source = await f.message("agent", { deliveryStatus });
    assert.equal((await observe({ tenantId, chatId: f.chat.id, messageId: source.id })).observed, false);
    assert.equal((await reply.ref.get()).get("status"), "pending", deliveryStatus);
  }
});

test("a delayed historical outbound cannot complete a newer reminder", async () => {
  const f = await fixture(), old = await f.message("agent", { createdAt: new Date(2020, 0, 1), deliveryStatus: "sent" });
  await observe({ tenantId, chatId: f.chat.id, messageId: old.id });
  assert.equal((await f.firstContact.ref.get()).get("status"), "pending");
});

test("audit failure rolls back completion and retry records exactly one resolution", async () => {
  const f = await fixture(), source = await f.message("client");
  const { Transaction } = await import("firebase-admin/firestore"), original = Transaction.prototype.create;
  const hook = mock.method(Transaction.prototype, "create", function(this: FirebaseFirestore.Transaction, ...args: Parameters<typeof original>) {
    if (args[0].path.includes("/events/task_journey_resolved_")) throw new Error("QA_JOURNEY_RESOLUTION_AUDIT_FAILURE");
    return original.apply(this, args);
  });
  try { await assert.rejects(observe({ tenantId, chatId: f.chat.id, messageId: source.id }), /QA_JOURNEY_RESOLUTION_AUDIT_FAILURE/); }
  finally { hook.mock.restore(); }
  assert.equal((await f.firstContact.ref.get()).get("status"), "pending");
  assert.equal((await f.tasks()).docs.filter(doc => doc.get("reasonCode") === "sales_journey_reply_now").length, 0);
  await observe({ tenantId, chatId: f.chat.id, messageId: source.id });
  assert.equal((await f.firstContact.ref.get()).get("status"), "canceled");
  assert.equal((await f.lead.collection("events").where("taskId", "==", f.firstContact.id).where("reasonCode", "==", "customer_replied").get()).size, 1);
});

test("only one untouched reply task tracks the latest unanswered client message", async () => {
  const f=await fixture();
  for (const text of ["Olá", "Tem camisa do Flamengo?"]) {
    const message = await f.message("client",{text});
    await observe({tenantId,chatId:f.chat.id,messageId:message.id});
    const pending=(await f.tasks()).docs.filter(d=>d.get("status")==="pending" && d.get("reasonCode")==="sales_journey_reply_now");
    assert.equal(pending.length,1);
    assert.equal(pending[0].get("sourceMessageId"),message.id);
  }
});
