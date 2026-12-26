import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_SERVICE_ACCOUNT_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb: db } = await import("../app/lib/server/firebase-admin.ts");
const { readConversationThroughSource } = await import("../lib/server/ai/conversation-history.ts");
const { selectHistoricalEvidence } = await import("../lib/server/ai/historical-evidence.ts");
const { getUnambiguousConversationLead, matchesConversationCommercialFence } = await import("../lib/server/crm/conversation-commercial-context.ts");
const { checkedCommercialFence } = await import("../lib/server/ai/outbound-conversation-context.ts");
const tenantId = `qa_old_memory_${randomUUID().replaceAll("-", "")}`;
after(async () => {
  for (const name of ["messages", "chats", "leads", "tenants", "tenant_entitlements", "tenant_settings", "jobs", "chat_state", "chat_outbound_jobs", "chat_outbound_locks",
    "ai_conversation_turns_v2", "ai_conversation_turns", "ai_logs", "ai_usage_ledger", "ai_usage_monthly", "ai_handler_continuations", "ai_lead_memory", "ai_conversation_state", "crm_observation_jobs"])
    for (const doc of (await db.collection(name).where("tenantId", "==", tenantId).get()).docs) await doc.ref.delete();
  await db.terminate();
});
test("retrieves a month-old answer beyond 80 turns with its question; edited/deleted sources revoke answering authority", async () => {
  const chat = db.collection("chats").doc(tenantId), lead = db.collection("leads").doc(tenantId);
  await lead.set({ tenantId, nome: "Pessoa fictícia" }); await chat.set({ tenantId, leadId: lead.id });
  const tagged = { tenantId, chatId: chat.id, leadId: lead.id, type: "text" };
  const now = Date.now(), old = now - 30 * 86_400_000;
  const question = db.collection("messages").doc(`${tenantId}_question`), answer = db.collection("messages").doc(`${tenantId}_answer`);
  await question.set({ ...tagged, sender: "agent", deliveryStatus: "delivered", text: "Em qual cidade fica a oficina?", createdAt: new Date(old) });
  await answer.set({ ...tagged, sender: "client", text: "Em Vitória. E prefiro contato por texto.", createdAt: new Date(old + 1) });
  const batch = db.batch();
  for (let i = 0; i < 180; i++) batch.create(db.collection("messages").doc(`${tenantId}_filler_${i}`), {
    ...tagged, sender: i % 2 ? "agent" : "client", deliveryStatus: "delivered", text: `Detalhe fictício de outra etapa ${i}.`, createdAt: new Date(old + 100 + i) });
  batch.create(db.collection("messages").doc(`${tenantId}_private`), { ...tagged, chatId: "other-chat", sender: "client", text: "Oficina em LOCAL PRIVADO", createdAt: new Date(old) });
  await batch.commit();
  const source = db.collection("messages").doc(`${tenantId}_source`);
  await source.set({ ...tagged, sender: "client", text: "Você lembra a cidade da minha oficina?", createdAt: new Date(now) });
  const anchor = await source.get(), target = await getUnambiguousConversationLead({ tenantId, chatId: chat.id }); assert.ok(target.ok);
  const fence = { tenantId, chatId: chat.id, leadId: lead.id, leadGeneration: target.generation, chatGeneration: target.chatGeneration,
    contactId: null, contactGeneration: null, messageId: source.id, messageVersion: anchor.updateTime! };
  const input = { tenantId, chatId: chat.id, leadId: lead.id, source: anchor, chatBornAt: (await chat.get()).createTime, conversationFence: fence };
  const recent = await readConversationThroughSource(input); assert.equal(recent.length, 80); assert.ok(!recent.some(row => row.id === answer.id));
  const older = await readConversationThroughSource({ ...input, historyLimit: 500 }); assert.equal(older.length, 183);
  const ids = new Set(recent.map(row => row.id));
  const evidence = selectHistoricalEvidence(older, ids, anchor.get("text"));
  const limited = selectHistoricalEvidence(older, ids, anchor.get("text"), 2);
  assert.ok(limited.excerpts.length <= 2);
  assert.deepEqual(limited.excerpts.map(e=>e.messageId), limited.sources.map(s=>s.id));
  assert.equal(selectHistoricalEvidence(older, ids, anchor.get("text"), 0).excerpts.length, 0);
  assert.equal(evidence.completeHistory, false); assert.match(JSON.stringify(evidence.excerpts), /Vitória/); assert.doesNotMatch(JSON.stringify(evidence.excerpts), /LOCAL PRIVADO/);
  assert.deepEqual(evidence.excerpts.slice(0, 2).map(row => row.messageId), [question.id, answer.id]);
  assert.ok(evidence.excerpts.length <= 12);
  const bound = checkedCommercialFence({ ...fence, historicalSources: evidence.sources.map(row => ({ messageId: row.id, generation: row.createTime!, version: row.updateTime! })) });
  assert.equal(bound.historicalSources?.length, evidence.sources.length);
  assert.equal(await db.runTransaction(tx => matchesConversationCommercialFence(tx, bound)), true);
  await answer.update({ text: "Corrigindo: minha oficina mudou de cidade." });
  assert.equal(await db.runTransaction(tx => matchesConversationCommercialFence(tx, bound)), false);
  await answer.delete(); await answer.create({ ...tagged, sender: "client", text: "Em Vitória.", createdAt: new Date(old + 1) });
  assert.equal(await db.runTransaction(tx => matchesConversationCommercialFence(tx, bound)), false, "recreated source cannot inherit old authority");
});
test("partial retrieval does not invent a memory for an unrelated subject or generic recall", async () => {
  const rows = (await db.collection("messages").where("tenantId", "==", tenantId).get()).docs;
  assert.equal(selectHistoricalEvidence(rows, new Set(), "Lembra?").excerpts.length, 0);
  assert.equal(selectHistoricalEvidence(rows, new Set(), "Minha alergia a amendoim?").excerpts.length, 0);
});
test("actual handler gives the model source-backed older evidence while keeping the current customer request last", async t => {
  Object.assign(process.env, { OPENAI_API_KEY: "local-synthetic-only", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
  const chatId = tenantId, text = "Você lembra a cidade da minha oficina?", source = db.collection("messages").doc(`${tenantId}_handler_source`);
  await db.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await db.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { ai: true, inbox: true, crm: true } });
  await db.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true, provider: "openai", preferredProviders: ["openai"],
    conversationEngine: "model_led_v1", agentName: "Lia", assistantRole: "sdr", autonomyMode: "hybrid", voiceReplyEnabled: false,
    businessSummary: "Empresa fictícia de atendimento a oficinas.", objective: "Atender dúvidas preservando o contexto." } });
  await db.collection("chats").doc(chatId).update({ channel: "site_chat", contactName: "Pessoa fictícia", status: "open" });
  await db.collection("messages").doc(`${tenantId}_handler_boundary`).set({ tenantId, chatId, leadId: tenantId, type: "text",
    sender: "agent", deliveryStatus: "delivered", text: "Seguimos por aqui.", createdAt: new Date(Date.now() - 1) });
  await source.set({ tenantId, chatId, leadId: tenantId, type: "text", sender: "client", text, createdAt: new Date() });
  let calls = 0;
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = new URL(url instanceof Request ? url.url : String(url));
    if (["127.0.0.1", "localhost"].includes(target.hostname)) return original(url, init);
    assert.equal(target.href, "https://api.openai.com/v1/chat/completions"); calls++;
    const body = JSON.parse(String(init?.body)); assert.equal(body.messages.at(-1).content, text);
    const item = body.messages.find((turn: { content: string }) => turn.content.startsWith("CONTEXTO_DO_ATENDIMENTO"));
    const context = JSON.parse(item.content.slice(item.content.indexOf("\n") + 1));
    assert.equal(context.historicalEvidence.completeHistory, false);
    assert.match(JSON.stringify(context.historicalEvidence.excerpts), /Vitória/);
    assert.doesNotMatch(JSON.stringify(context.historicalEvidence), /LOCAL PRIVADO/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "respond", confidence: 0.98, messageIntent: "memory_question",
      reason: "Retomada com fonte antiga", responseText: "Você me contou que sua oficina fica em Vitória.", nextAction: "aguardar_cliente" }) } }], usage: { prompt_tokens: 100, completion_tokens: 30 } });
  });
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId, messageId: source.id, dedupeKey: source.id, debounceMs: 0 });
  const result = await processAiJobNow(jobId); assert.equal(result?.ok, true, JSON.stringify(result)); assert.equal(calls, 1);
  const messages = (await db.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", chatId).get()).docs;
  assert.ok(messages.some(row => row.get("sender") === "agent" && row.get("text").includes("oficina fica em Vitória")));
});
