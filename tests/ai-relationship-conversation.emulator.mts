import test, { before, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { qaWaveBuffer } from "./fixtures/audio-wave.mts";
import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", GCLOUD_PROJECT: "demo-altum-qa-lab", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", OPENAI_API_KEY: "synthetic-local-provider", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
const originalFetch = globalThis.fetch;
const prompts: string[] = [];
let transcriptions = 0, audioResult = "[ruído] [inaudível]", speechAttempts = 0;
const whatsapp: string[] = [];
let beforeProviderResponse: (() => Promise<void>) | null = null;
globalThis.fetch = async (request, options) => {
  const url = new URL(request instanceof Request ? request.url : String(request));
  if (["127.0.0.1", "localhost"].includes(url.hostname)) return originalFetch(request, options);
  if (url.hostname === "graph.facebook.com") {
    assert.match(url.pathname, /\/qa-only-number\/messages$/);
    const data = JSON.parse(String(options?.body));
    assert.equal(data.type, "text");
    whatsapp.push(data.text.body);
    return Response.json({ messages: [{ id: "wamid.qa.ack." + whatsapp.length }] });
  }
  if (url.pathname === "/v1/audio/speech") { speechAttempts++; throw Error("voice disabled by customer"); }
  assert.equal(url.hostname, "api.openai.com", "Only simulated AI endpoints are allowed");
  if (url.pathname === "/v1/audio/transcriptions") { transcriptions++; return Response.json({ text: audioResult }); }
  if (url.pathname === "/v1/embeddings") return Response.json({ data: [{ embedding: Array(64).fill(0.1) }], usage: { prompt_tokens: 5, total_tokens: 5 } });
  assert.equal(url.pathname, "/v1/chat/completions"); prompts.push(String(options?.body)); await beforeProviderResponse?.();
  return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "respond", reason: "Ajudar com o acesso", confidence: 0.95,
    responseText: audioResult.includes("Ainda não chegou") ? "Confira também a pasta de spam do seu e-mail." : "Na tela de entrada, escolha recuperar acesso e confira sua caixa de e-mail. Qual aviso aparece na tela?",
    nextAction: "resolver_acesso", memorySummary: "Cliente precisa recuperar o acesso e conferir o aviso da tela.",
    extractedFields: { budgetBand: "DADO_COMERCIAL_INDESEJADO" }, pipelineStage: "ganho" }) } }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
};
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { selectConversationContext, readConversationSelection } = await import("../lib/server/crm/conversation-context-selection.ts");
const { getUnambiguousConversationLead } = await import("../lib/server/crm/conversation-commercial-context.ts");
const { getRelationshipConversationFence } = await import("../lib/server/crm/conversation-relationship-context.ts");
const { queueTenantChatText, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");
const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
const { relationshipResponsePlanRef, recoverRelationshipResponsePlan, recoverPendingRelationshipResponses } = await import("../lib/server/ai/relationship-plan.ts");
const { CONVERSATION_TURN_COLLECTION, getConversationTurnDocId } = await import("../lib/server/ai/turn-coordinator.ts");
const { getSelectedConversationRuntimeDocId, getConversationRuntimeDocId, getLeadMemoryDocId } = await import("../lib/server/ai/runtime-state.ts");
const { processConversationCommercialObservationJobs } = await import("../lib/server/crm/conversation-observation-queue.ts");
const { getChatStateDocId } = await import("../lib/server/chat-state-identity.ts");
const { commitInboundMessageEnrichment } = await import("../lib/server/ai/inbound-enrichment-write.ts");
const { readRelationshipSuggestion } = await import("../lib/server/ai/relationship-suggestion.ts");
const { handleIncomingMessage } = await import("../lib/server/ai/agent.ts");
const tenantId = `qa_relationship_${Date.now()}_${randomUUID().slice(0, 6)}`, userId = `${tenantId}_owner`;
before(async () => {
  await adminDb.collection("users").doc(userId).set({ tenantId, status: "active", role: "client_owner" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).set({ tenantId, userId, status: "active", role: "client_owner" });
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, ai: true } });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, ai: { enabled: true, provider: "openai", preferredProviders: ["openai"], assistantRole: "sales", agentName: "Lia",
    businessSummary: "Empresa fictícia de tecnologia. Para recuperar acesso, use a opção da tela de entrada e confira a caixa de e-mail.", objective: "Atender e vender.", mandatoryQuestions: ["Qual seu orçamento para comprar?"], autonomyMode: "hybrid", voiceReplyEnabled: false } });
});
afterEach(() => { beforeProviderResponse = null; });
after(async () => {
  globalThis.fetch = originalFetch;
  for (const collection of ["users", "tenant_users", "tenants", "tenant_entitlements", "tenant_settings", "contacts", "leads", "chats", "messages", "chat_outbound_jobs", "chat_outbound_locks", "chat_state", "ai_conversation_state", "ai_lead_memory", "ai_relationship_turns", "lead_tasks", "jobs", "ai_logs", "crm_observation_jobs", "crm_conversation_observations", "ai_queue_metrics", "audit_logs", "tenant_usage_monthly", "ai_usage_ledger", "ai_usage_monthly", "ai_conversation_turns", "conversation_turns", "notifications"])
    for (const doc of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  await adminDb.terminate();
});
async function fixture() {
  const id = `${tenantId}_${randomUUID()}`, lead = adminDb.collection("leads").doc(`${id}_sale`), contact = adminDb.collection("contacts").doc(`${id}_person`), chat = adminDb.collection("chats").doc(`${id}_chat`);
  await contact.set({ tenantId, leadIds: [lead.id] });
  await lead.set({ tenantId, contactId: contact.id, pipelineStage: "ganho", nome: "Cliente fictício", ownerId: userId, notes: "PRIVATE_PREVIOUS_PURCHASE" });
  await chat.set({ tenantId, leadId: lead.id, channel: "site_chat", status: "open", assignedTo: userId });
  const actor = { tenantId, chatId: chat.id, userId, userName: "Gestor fictício" };
  const select = async () => selectConversationContext(actor, { revision: (await readConversationSelection(actor)).revision, requestId: randomUUID(), mode: "relationship", leadId: null });
  await select();
  const legacyRuntime = adminDb.collection("ai_conversation_state").doc(getConversationRuntimeDocId(tenantId, chat.id));
  const saleMemory = adminDb.collection("ai_lead_memory").doc(getLeadMemoryDocId(tenantId, lead.id));
  await legacyRuntime.set({ tenantId, chatId: chat.id, leadId: lead.id, summary: "PRIVATE_PREVIOUS_PURCHASE_MEMORY" });
  await saleMemory.set({ tenantId, leadId: lead.id, summary: "PRIVATE_PREVIOUS_PURCHASE_SUMMARY" });
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: chat.id, leadId: lead.id, sender: "client", type: "text", text: "Preciso de ajuda para acessar minha conta.", createdAt: FieldValue.serverTimestamp() });
  const fence = await getRelationshipConversationFence({ tenantId, chatId: chat.id, messageId: source.id });
  assert.ok(fence);
  const queue = (requestId = randomUUID()) => queueTenantChatText({ tenantId, chatId: chat.id, origin: "ai", aiSourceMessageId: source.id, relationshipFence: fence,
    text: "Vamos conferir o acesso. Qual mensagem aparece ao tentar entrar?", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: requestId });
  return { lead, chat, contact, source, actor, select, fence, queue, legacyRuntime, saleMemory };
}
test("support scope proves the human selection but never becomes a commercial target", async () => {
  const f = await fixture(); assert.equal(f.fence.referenceLeadId, f.lead.id);
  assert.deepEqual(await getUnambiguousConversationLead({ tenantId, chatId: f.chat.id }), { ok: false, reason: "no_commercial_lead" });
});
test("a scoped support response delivers once without changing the previous purchase", async () => {
  const f = await fixture(), before = await f.lead.get(), requestId = randomUUID();
  const queued = await f.queue(requestId); const result = await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 });
  assert.equal(result.results[0]?.status, "sent");
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("status"), "completed");
  assert.equal((await f.queue(requestId)).jobId, queued.jobId); assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
  const responses = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(responses.size, 1);
});
for (const changed of ["selection", "message", "contact_generation", "lead_generation", "chat_generation", "proof", "digest"] as const) {
  test(`a queued support answer is blocked after changed ${changed}`, async () => {
    const f = await fixture(), queued = await f.queue();
    if (changed === "selection") await f.select();
    if (changed === "message") await f.source.update({ text: "Agora quero falar de outro assunto." });
    if (changed === "contact_generation") { const row = (await f.contact.get()).data()!; await f.contact.delete(); await f.contact.set(row); }
    if (changed === "lead_generation") { const row = (await f.lead.get()).data()!; await f.lead.delete(); await f.lead.set(row); }
    if (changed === "chat_generation") { const row = (await f.chat.get()).data()!; await f.chat.delete(); await f.chat.set(row); }
    if (changed === "proof") await f.chat.collection("commercial_context_events").doc(f.fence.selectionId).update({ "selection.actorId": "different_actor" });
    if (changed === "digest") await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).update({ "aiConversationContext.relationshipFence.selectionId": "changed_selection" });
    assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
    assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("providerAttemptStartedAt"), undefined);
  });
}
test("a message imported after selection with an earlier occurrence cannot authorize support", async () => {
  const f = await fixture(); await f.source.update({ createdAt: Timestamp.fromMillis(1000) });
  assert.equal(await getRelationshipConversationFence({ tenantId, chatId: f.chat.id, messageId: f.source.id }), null);
});
test("source tenant, group scope and missing proof are refused", async () => {
  const f = await fixture();
  await f.source.update({ tenantId: "another-tenant" }); assert.equal(await getRelationshipConversationFence({ tenantId, chatId: f.chat.id, messageId: f.source.id }), null);
  await f.source.update({ tenantId }); await f.chat.update({ isGroup: true }); assert.equal(await getRelationshipConversationFence({ tenantId, chatId: f.chat.id, messageId: f.source.id }), null);
  await f.chat.update({ isGroup: false }); await f.chat.collection("commercial_context_events").doc(f.fence.selectionId).delete();
  assert.equal(await getRelationshipConversationFence({ tenantId, chatId: f.chat.id, messageId: f.source.id }), null);
});
test("an explicit support selection still refuses unfenced AI and non-AI scope injection", async () => {
  const f = await fixture();
  await assert.rejects(() => queueTenantChatText({ tenantId, chatId: f.chat.id, origin: "ai", aiSourceMessageId: f.source.id, text: "Unscoped", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() }));
  await assert.rejects(() => queueTenantChatText({ tenantId, chatId: f.chat.id, relationshipFence: f.fence, text: "Injected", actor: { id: userId, name: "Gestor fictício" }, clientRequestId: randomUUID() }));
});

async function runAgent(f: Awaited<ReturnType<typeof fixture>>) {
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  const result = await processAiJobNow(queued.jobId);
  return { queued, result };
}
const outgoing = (chatId: string) => adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", chatId).where("aiGenerated", "==", true).get();
async function interruptPreparedResponse(f: Awaited<ReturnType<typeof fixture>>) {
  const original = adminDb.runTransaction; let interrupted = false;
  const fault = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    const result = await Reflect.apply(original, this, args);
    if (!interrupted && result && typeof result === "object" && "version" in result && result.version === 2 && "model" in result && "fence" in result && "text" in result) {
      interrupted = true; throw new Error("QA_SUPPORT_PREPARED_ACK_LOST");
    }
    return result;
  });
  let run: Awaited<ReturnType<typeof runAgent>>;
  try { run = await runAgent(f); } finally { fault.mock.restore(); }
  assert.equal(interrupted, true);
  const plan = relationshipResponsePlanRef({ tenantId, chatId: f.chat.id, messageId: f.source.id }), root = adminDb.collection("jobs").doc(run!.queued.jobId);
  assert.equal((await plan.get()).get("recoveryStatus"), "pending");
  return { plan, root, run: run! };
}

async function voiceSource(f: Awaited<ReturnType<typeof fixture>>) {
  await f.source.update({ type: "audio", text: "", mediaUrl: "data:audio/wav;base64," + qaWaveBuffer().toString("base64") });
}

test("support asks for just the missing audio without making up an answer, handing off or editing a sale", async () => {
  const f = await fixture(), before = await f.lead.get(), count = prompts.length, calls = transcriptions;
  await voiceSource(f);
  const { result } = await runAgent(f);
  assert.equal(result?.ok, true);
  assert.equal(transcriptions, calls + 1);
  assert.equal(prompts.length, count);
  const sent = await outgoing(f.chat.id);
  assert.equal(sent.size, 1);
  assert.match(sent.docs[0].get("text"), /reenviar|escrever/);
  assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
  assert.notEqual((await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, f.chat.id)).get()).get("handoffQueueActive"), true);
});

test("a paused or human-owned chat blocks transcription before opening media", async () => {
  for (const state of [{ aiEnabled: false }, { aiEnabled: true, humanOwnerUserId: userId }, { aiEnabled: true, pausedUntil: new Date(Date.now() + 60000) }]) {
    const f = await fixture(), calls = transcriptions;
    await voiceSource(f);
    await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, f.chat.id)).set({ tenantId, chatId: f.chat.id, ...state });
    const result = await handleIncomingMessage({ tenantId, chatId: f.chat.id, messageId: f.source.id });
    assert.match(result.reason, /chat_ai_paused|human_takeover_active/);
    assert.equal(transcriptions, calls);
    assert.equal((await f.source.get()).get("aiMediaWriteToken"), undefined);
    assert.equal((await outgoing(f.chat.id)).size, 0);
  }
});

for (const mode of ["automatic", "copilot", "paused"] as const) {
  test("an unclear sales audio never executes an earlier purchase or qualifies the buyer in " + mode, async () => {
    const f = await fixture(), settings = adminDb.collection("tenant_settings").doc(tenantId);
    const before = await f.lead.get(), count = prompts.length;
    const chat = adminDb.collection("chats").doc(f.chat.id + "_sales");
    await chat.set({ tenantId, channel: "site_chat", status: "open", leadId: f.lead.id, contactId: f.contact.id });
    await adminDb.collection("messages").doc().set({ tenantId, chatId: chat.id, leadId: f.lead.id, sender: "client",
      type: "text", text: "Quero fechar a compra", createdAt: FieldValue.serverTimestamp() });
    const source = adminDb.collection("messages").doc();
    await source.set({ tenantId, chatId: chat.id, leadId: f.lead.id, sender: "client", type: "audio", text: "",
      mediaUrl: "data:audio/wav;base64," + qaWaveBuffer().toString("base64"), createdAt: FieldValue.serverTimestamp() });
    if (mode === "copilot") await settings.update({ "ai.operatingProfile.autonomyMode": "copilot" });
    if (mode === "paused") await settings.update({ "ai.responsePaused": true });
    try {
      const { result } = await runAgent({ ...f, chat, source });
      assert.equal(result?.ok, true);
      assert.equal((await source.get()).get("aiMediaProcessError"), "audio_transcription_low_clarity");
      assert.equal(prompts.length, count);
      const sent = await outgoing(chat.id);
      assert.equal(sent.size, mode === "automatic" ? 1 : 0);
      if (sent.size) assert.match(sent.docs[0].get("text"), /reenviar|escrever/);
      const observations = await adminDb.collection("crm_observation_jobs").where("tenantId", "==", tenantId).where("chatId", "==", chat.id).get();
      assert.ok(observations.size >= 1);
      for (const job of observations.docs) {
        await processConversationCommercialObservationJobs({ jobId: job.id, limit: 1 });
        assert.equal((await job.ref.get()).get("receipt.reason"), "audio_transcript_unavailable");
      }
      assert.deepEqual((await f.lead.get()).data(), before.data());
      assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
    } finally {
      if (mode !== "automatic") await settings.update({ "ai.operatingProfile.autonomyMode": FieldValue.delete(), "ai.responsePaused": FieldValue.delete() });
    }
  });
}

test("WhatsApp pilot accepts only its own chat, asks once about noise and honors an earlier written reply request", async () => {
  const allowed = await fixture(), other = await fixture(), settings = adminDb.collection("tenant_settings").doc(tenantId);
  const channelId = tenantId + "_voice", calls = transcriptions, count = prompts.length;
  const config = (await settings.get()).get("ai");
  const channel = adminDb.collection("tenant_channels").doc(channelId);
  await channel.set({ tenantId, type: "whatsapp", provider: "meta_whatsapp", status: "active",
    phoneNumberId: "qa-only-number", accessToken: "fictional" });
  for (const f of [allowed, other]) {
    await f.chat.update({ channelId, channel: "whatsapp", contactPhone: "5511000000085", lastClientMessageAt: new Date() });
    await voiceSource(f);
  }
  await settings.update({ "ai.testOnly": true, "ai.rollout.exclusiveTest": { tenantId, chatIds: [allowed.chat.id] },
    "ai.voiceReplyEnabled": true, "ai.voiceReplyMode": "always" });
  try {
    const blocked = await handleIncomingMessage({ tenantId, chatId: other.chat.id, messageId: other.source.id });
    assert.equal(blocked.reason, "conversation_rollout_outside_test_scope");
    assert.equal(transcriptions, calls);
    assert.equal((await outgoing(other.chat.id)).size, 0);
    assert.equal((await runAgent(allowed)).result?.ok, true);
    assert.equal(transcriptions, calls + 1);
    assert.equal(prompts.length, count);
    assert.equal(whatsapp.length, 1);
    assert.match(whatsapp[0], /reenviar|escrever/);
    for (const phrase of ["Não consigo ouvir agora, responda por escrito. Como recupero o acesso?", "Ainda não chegou o e-mail, o que faço?"]) {
      audioResult = phrase;
      const source = adminDb.collection("messages").doc();
      await source.set({ tenantId, chatId: allowed.chat.id, leadId: allowed.lead.id, sender: "client", type: "audio", text: "",
        mediaUrl: "data:audio/wav;base64," + qaWaveBuffer().toString("base64"), createdAt: FieldValue.serverTimestamp() });
      assert.equal((await runAgent({ ...allowed, source })).result?.ok, true);
    }
    assert.equal(transcriptions, calls + 3);
    assert.equal(prompts.length, count + 2);
    assert.match(prompts.at(-1)!, /responda por escrito/);
    assert.doesNotMatch(prompts.at(-1)!, /PRIVATE_PREVIOUS_PURCHASE/);
    assert.equal(whatsapp.length, 3);
    assert.equal(speechAttempts, 0);
    assert.equal((await outgoing(other.chat.id)).size, 0);
  } finally {
    audioResult = "[ruído] [inaudível]";
    await settings.update({ ai: config });
    await channel.delete();
  }
});

test("the real queued agent answers support with isolated memory and no commercial mutations", async () => {
  const f = await fixture(), count = prompts.length, before = await f.lead.get(), memoryBefore = await f.saleMemory.get(), runtimeBefore = await f.legacyRuntime.get();
  const { result } = await runAgent(f); assert.equal(result?.ok, true);
  assert.equal(prompts.length, count + 1); assert.doesNotMatch(prompts.at(-1)!, /PRIVATE_PREVIOUS_PURCHASE|Qual seu orçamento para comprar/);
  assert.match(prompts.at(-1)!, /support|suporte/i);
  const sent = await outgoing(f.chat.id); assert.equal(sent.size, 1); assert.equal(sent.docs[0].get("status"), "sent");
  const runtime = await adminDb.collection("ai_conversation_state").doc(getSelectedConversationRuntimeDocId(tenantId, f.chat.id, f.fence.selectionId)).get();
  assert.equal(runtime.get("contextMode"), "relationship"); assert.equal(runtime.get("leadId"), null);
  assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!)); assert.ok((await f.saleMemory.get()).updateTime!.isEqual(memoryBefore.updateTime!)); assert.ok((await f.legacyRuntime.get()).updateTime!.isEqual(runtimeBefore.updateTime!));
  assert.equal((await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", f.lead.id).get()).size, 0);
});
test("changing the support selection while the model responds cancels the old reply", async () => {
  const f = await fixture(), count = prompts.length;
  beforeProviderResponse = async () => { await f.select(); };
  await runAgent(f); assert.equal(prompts.length, count + 1); assert.equal((await outgoing(f.chat.id)).size, 0);
  assert.equal((await adminDb.collection("ai_conversation_state").doc(getSelectedConversationRuntimeDocId(tenantId, f.chat.id, f.fence.selectionId)).get()).exists, false);
});
test("an explicit request for a human queues one handoff and preserves the previous sale", async () => {
  const f = await fixture(); await f.source.update({ text: "Quero falar com um atendente humano." }); const before = await f.lead.get(), count = prompts.length;
  const { result } = await runAgent(f); assert.equal(result?.ok, true); assert.equal(prompts.length, count);
  const state = await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, f.chat.id)).get();
  assert.equal(state.get("handoffQueueActive"), true); assert.equal(state.get("aiEnabled"), false); assert.equal((await outgoing(f.chat.id)).size, 1);
  assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
});
test("copilot support creates a suggestion without sending or pausing the conversation", async () => {
  const f = await fixture(), settings = adminDb.collection("tenant_settings").doc(tenantId);
  await settings.update({ "ai.operatingProfile.autonomyMode": "copilot" });
  try { const { result } = await runAgent(f); assert.equal(result?.ok, true); assert.equal((await outgoing(f.chat.id)).size, 0);
    const log = await adminDb.collection("ai_logs").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).get(); assert.equal(log.size, 1); assert.ok(log.docs[0].get("suggestedResponse"));
    const input = { tenantId, chatId: f.chat.id, messageId: f.source.id };
    assert.equal((await readRelationshipSuggestion(input))?.text, log.docs[0].get("suggestedResponse"));
    await f.chat.update({ lastAgentMessageAt: new Date(Date.now() + 1) }); assert.equal(await readRelationshipSuggestion(input), null);
  } finally { await settings.update({ "ai.operatingProfile.autonomyMode": "hybrid" }); }
});
test("new purchase intent in support hands off without reopening or creating a sale", async () => {
  const f = await fixture(), count = prompts.length, before = await f.lead.get();
  await f.source.update({ text: "Quero contratar um plano novo." }); assert.equal((await runAgent(f)).result?.ok, true);
  assert.equal(prompts.length, count); assert.equal((await outgoing(f.chat.id)).size, 1);
  assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
  assert.equal((await adminDb.collection("leads").where("tenantId", "==", tenantId).where("contactId", "==", f.contact.id).get()).size, 1);
});
test("a reviewed replay reuses a committed response plan after its acknowledgement was lost", async () => {
  const f = await fixture(), count = prompts.length, original = adminDb.runTransaction; let lost = false;
  const fault = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    const result = await Reflect.apply(original, this, args);
    if (!lost && result && typeof result === "object" && "version" in result && result.version === 2 && "model" in result && "fence" in result && "text" in result) { lost = true; throw new Error("QA_SUPPORT_PLAN_ACK_LOST"); }
    return result;
  });
  try { await runAgent(f); } finally { fault.mock.restore(); }
  assert.equal(lost, true); assert.equal(prompts.length, count + 1);
  assert.equal((await handleIncomingMessage({ tenantId, chatId: f.chat.id, messageId: f.source.id })).decision, "respond");
  assert.equal(prompts.length, count + 1); assert.equal((await outgoing(f.chat.id)).size, 1);
});
test("a long support conversation resumes after a simulated 49 hours with its own summary and recent history", async () => {
  const f = await fixture(); assert.equal((await runAgent(f)).result?.ok, true);
  const count = prompts.length, started = Date.now();
  for (let i = 1; i <= 40; i++) await adminDb.collection("messages").doc().set({ tenantId, chatId: f.chat.id, leadId: f.lead.id,
    commercialSelectionId: f.fence.selectionId, sender: i % 2 ? "client" : "agent", status: "sent", type: "text", text: `SUPPORT_STEP_${String(i).padStart(2, "0")}: conferência de acesso realizada.`, createdAt: Timestamp.fromMillis(started + i * 60_000) });
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: f.chat.id, leadId: f.lead.id, sender: "client", type: "text", text: "Voltei. Já conferi o endereço e continuo vendo a mensagem de conta não encontrada.", createdAt: Timestamp.fromMillis(started + 40 * 60_000 + 49 * 3600_000) });
  assert.equal((await runAgent({ ...f, source })).result?.ok, true); assert.equal(prompts.length, count + 1);
  const prompt = prompts.at(-1)!;
  assert.match(prompt, /SUPPORT_STEP_40/); assert.match(prompt, /recuperar o acesso/); assert.match(prompt, /2 dias/); assert.doesNotMatch(prompt, /PRIVATE_PREVIOUS_PURCHASE/);
  const sent = await outgoing(f.chat.id); assert.equal(sent.size, 2);
  const newest = sent.docs.find(row => row.get("aiSourceMessageId") === source.id)!;
  assert.match(newest.get("text"), /encaminhar.*equipe/i); assert.doesNotMatch(newest.get("text"), /posso seguir pelo próximo passo/i);
});

test("the queue automatically resumes an acknowledged plan without another model call or duplicate delivery", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  assert.equal((await outgoing(f.chat.id)).size, 0); assert.equal(prompts.length, count + 1);
  await root.update({ availableAt: new Date(0) });
  assert.equal((await processAiJobNow(root.id))?.ok, true);
  assert.equal((await outgoing(f.chat.id)).size, 1); assert.equal(prompts.length, count + 1);
  assert.equal(await recoverRelationshipResponsePlan(plan.id), "finalized");
  await processAiJobNow(root.id); assert.equal((await outgoing(f.chat.id)).size, 1);
});

test("an expired executing root with a frozen support response is recovered by the worker path", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await root.update({ status: "processing", executionPhase: "executing", claimToken: randomUUID(), lockedAt: new Date(Date.now() - 120_000) });
  assert.equal((await processAiJobNow(root.id))?.ok, true);
  assert.equal((await root.get()).get("status"), "done"); assert.equal((await outgoing(f.chat.id)).size, 1); assert.equal(prompts.length, count + 1);
  assert.equal(await recoverRelationshipResponsePlan(plan.id), "finalized");
});

test("concurrent recovery requests reuse one prepared response and one delivery", async () => {
  const f = await fixture(), count = prompts.length, { root } = await interruptPreparedResponse(f);
  await root.update({ status: "processing", executionPhase: "executing", claimToken: randomUUID(), lockedAt: new Date(Date.now() - 120_000) });
  await Promise.all([processAiJobNow(root.id), processAiJobNow(root.id)]);
  assert.equal((await root.get()).get("status"), "done"); assert.equal((await outgoing(f.chat.id)).size, 1); assert.equal(prompts.length, count + 1);
});

test("losing the root completion acknowledgement never reopens a confirmed response", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await root.update({ availableAt: new Date(0) }); const original = adminDb.runTransaction; let lost = false;
  const fault = mock.method(adminDb, "runTransaction", async function(this: typeof adminDb, ...args: Parameters<typeof original>) {
    const result = await Reflect.apply(original, this, args);
    if (!lost && result === true && (await root.get()).get("status") === "done") { lost = true; throw new Error("QA_ROOT_COMPLETION_ACK_LOST"); }
    return result;
  });
  try { await processAiJobNow(root.id); } finally { fault.mock.restore(); }
  assert.equal(lost, true); assert.equal((await root.get()).get("status"), "done");
  await processAiJobNow(root.id); assert.equal((await plan.get()).get("recoveryStatus"), "finalized");
  assert.equal((await outgoing(f.chat.id)).size, 1); assert.equal(prompts.length, count + 1);
});

test("removing the selection cannot turn a prepared support reply into a legacy sales attempt", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await f.chat.update({ commercialContext: FieldValue.delete() }); await root.update({ availableAt: new Date(0) });
  await processAiJobNow(root.id);
  assert.equal((await plan.get()).get("recoveryStatus"), "cancelled");
  assert.equal((await outgoing(f.chat.id)).size, 0); assert.equal(prompts.length, count + 1);
});

test("a conflicting turn identity goes to review without stopping the recovery scan", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await adminDb.collection(CONVERSATION_TURN_COLLECTION).doc(getConversationTurnDocId(tenantId, f.chat.id)).update({ tenantId: "different_company" });
  try {
    assert.equal(await recoverRelationshipResponsePlan(plan.id), "review");
    assert.equal((await plan.get()).get("recoveryReason"), "coordination_identity_conflict");
    assert.equal(prompts.length, count + 1); assert.equal((await root.get()).get("status"), "retrying");
  } finally { await adminDb.collection(CONVERSATION_TURN_COLLECTION).doc(getConversationTurnDocId(tenantId, f.chat.id)).update({ tenantId }); }
});

test("an execution with no frozen plan is never reauthorized by the recovery scan", async () => {
  const f = await fixture(), count = prompts.length, queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  const root = adminDb.collection("jobs").doc(queued.jobId);
  await root.update({ status: "reconciliation_required", executionPhase: "executing", lastReasonCode: "interrupted_execution_requires_reconciliation" });
  await recoverPendingRelationshipResponses({ limit: 100 }); await processAiJobNow(root.id);
  assert.equal((await root.get()).get("status"), "reconciliation_required"); assert.equal(prompts.length, count); assert.equal((await outgoing(f.chat.id)).size, 0);
});

test("recovery respects retry backoff before reusing a prepared response", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await root.update({ availableAt: new Date(Date.now() + 60_000) });
  assert.equal(await recoverRelationshipResponsePlan(plan.id), "unchanged"); assert.equal(await processAiJobNow(root.id), null);
  assert.equal(prompts.length, count + 1); assert.equal((await outgoing(f.chat.id)).size, 0);
});

for (const change of ["selection", "source", "plan", "root_generation", "root_metadata", "missing_plan", "attempt_limit"] as const) test(`prepared support recovery cannot bypass changed ${change}`, async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f);
  await root.update({ availableAt: new Date(0), status: "reconciliation_required", lastReasonCode: "interrupted_execution_requires_reconciliation" });
  if (change === "selection") await f.select();
  if (change === "source") await f.source.update({ text: "Agora preciso de outro assunto." });
  if (change === "plan") await plan.update({ "payload.text": "Texto alterado sem aprovação." });
  if (change === "root_generation") { const data = (await root.get()).data()!; await root.delete(); await root.set(data); }
  if (change === "root_metadata") await root.update({ claimChatGeneration: { malformed: true } });
  if (change === "missing_plan") await plan.delete();
  if (change === "attempt_limit") await root.update({ attempts: 6, maxAttempts: 6 });
  await recoverRelationshipResponsePlan(plan.id); await processAiJobNow(root.id);
  assert.equal(prompts.length, count + 1); assert.equal((await outgoing(f.chat.id)).size, 0);
  assert.notEqual((await root.get()).get("status"), "pending");
});

test("changing copilot to automatic mode never upgrades a previously prepared suggestion into a send", async () => {
  const f = await fixture(), settings = adminDb.collection("tenant_settings").doc(tenantId), count = prompts.length;
  await settings.update({ "ai.operatingProfile.autonomyMode": "copilot" });
  try {
    const { root, plan } = await interruptPreparedResponse(f); assert.equal((await plan.get()).get("payload.delivery.mode"), "copilot");
    await settings.update({ "ai.operatingProfile.autonomyMode": "hybrid" }); await root.update({ availableAt: new Date(0) });
    assert.equal((await processAiJobNow(root.id))?.ok, true); assert.equal((await outgoing(f.chat.id)).size, 0); assert.equal(prompts.length, count + 1);
  } finally { await settings.update({ "ai.operatingProfile.autonomyMode": "hybrid" }); }
});

test("a company pause after preparation prevents recovery from sending the stored response", async () => {
  const f = await fixture(), count = prompts.length, { root, plan } = await interruptPreparedResponse(f), settings = adminDb.collection("tenant_settings").doc(tenantId);
  await settings.update({ "ai.responsePaused": true });
  try {
    await root.update({ availableAt: new Date(0) }); await processAiJobNow(root.id);
    assert.equal((await outgoing(f.chat.id)).size, 0); assert.equal(prompts.length, count + 1);
    assert.equal((await root.get()).get("status"), "done"); assert.equal(await recoverRelationshipResponsePlan(plan.id), "finalized");
  } finally { await settings.update({ "ai.responsePaused": false }); }
});

test("a scheduled recovery scan finalizes completed plans without reopening incoming roots", async () => {
  const f = await fixture(); await runAgent(f); const count = prompts.length;
  await recoverPendingRelationshipResponses({ limit: 100 });
  assert.equal((await relationshipResponsePlanRef({ tenantId, chatId: f.chat.id, messageId: f.source.id }).get()).get("recoveryStatus"), "finalized");
  assert.equal(prompts.length, count); assert.equal((await outgoing(f.chat.id)).size, 1);
});
test("a source edited after queue admission never reaches the support model", async () => {
  const f = await fixture(), count = prompts.length;
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  await f.source.update({ text: "Texto alterado depois do aceite." }); await processAiJobNow(queued.jobId);
  assert.equal(prompts.length, count); assert.equal((await outgoing(f.chat.id)).size, 0);
});
test("same-millisecond event times keep a strictly later stored support message eligible", async () => {
  const f = await fixture(), selection = (await f.chat.get()).get("commercialContext");
  await f.source.update({ createdAt: selection.selectedAt });
  assert.ok(await getRelationshipConversationFence({ tenantId, chatId: f.chat.id, messageId: f.source.id }));
});
test("support enrichment renews only its source fence and never schedules a purchase observation", async () => {
  const f = await fixture(), before = await f.lead.get(), source = await f.source.get();
  const result = await commitInboundMessageEnrichment({ tenantId, chatId: f.chat.id, messageId: f.source.id, source, relationshipFence: f.fence,
    patch: { aiNormalizedText: "Preciso de ajuda com acesso", aiMultimodalSummary: "Áudio transcrito: preciso de ajuda com acesso" } });
  assert.equal(result.applied, true); assert.ok(result.applied && result.relationshipFence); assert.ok((await f.lead.get()).updateTime!.isEqual(before.updateTime!));
  assert.equal((await adminDb.collection("jobs").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("type", "==", "crm_conversation_observation").get()).size, 0);
});
