import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";

Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab", GCLOUD_PROJECT: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "",
  OPENAI_API_KEY: "synthetic-local-provider", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { selectConversationContext, readConversationSelection } = await import("../lib/server/crm/conversation-context-selection.ts");
const { getUnambiguousConversationLead } = await import("../lib/server/crm/conversation-commercial-context.ts");
const { readConversationThroughSource } = await import("../lib/server/ai/conversation-history.ts");
const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
const { getConversationRuntimeDocId, getSelectedConversationRuntimeDocId, getLeadMemoryDocId } = await import("../lib/server/ai/runtime-state.ts");
const { queueTenantChatText, queueTenantChatVoice, queueTenantChatTemplate, processChatOutboundJobs } = await import("../lib/server/chat-outbound.ts");
const { getChatStateDocId } = await import("../lib/server/chat-state-identity.ts");
const tenantId = `qa_selected_agent_${Date.now()}_${randomUUID().slice(0, 6)}`, userId = `${tenantId}_owner`;
const transport = globalThis.fetch;
const prompts: Array<Array<{ role: string; content: string }>> = [];
let beforeProviderResponse: (() => Promise<void>) | null = null;
let responseOverride: string | null = null;
let nextActionOverride: string | null = null;
let extractedFieldsOverride: Record<string, string> | null = null;
afterEach(async () => {
  beforeProviderResponse = null; responseOverride = null; nextActionOverride = null; extractedFieldsOverride = null;
  // Each case supplies its own knowledge. A leftover offer changes the next
  // case's catalog cardinality, including when an assertion interrupts cleanup.
  const knowledge = await adminDb.collection("kb_docs").where("tenantId", "==", tenantId).get();
  await Promise.all(knowledge.docs.map(doc => doc.ref.delete()));
});
globalThis.fetch = async (request, options) => {
  const url = new URL(request instanceof Request ? request.url : String(request));
  if (["localhost", "127.0.0.1"].includes(url.hostname)) return transport(request, options);
  assert.equal(url.href, "https://api.openai.com/v1/chat/completions", "Only a simulated conversation provider is allowed");
  prompts.push(JSON.parse(String(options?.body)).messages);
  await beforeProviderResponse?.();
  return Response.json({ choices: [{ message: { content: JSON.stringify({ decision: "respond", reason: "Organizar a negociação atual", confidence: 0.94,
    responseText: responseOverride || "Vamos organizar a distribuição por vendedor e combinar os retornos da equipe. Como vocês distribuem as conversas hoje?",
    nextAction: nextActionOverride || "qualificar_contexto_minimo", memorySummary: "A negociação atual trata da distribuição de conversas da equipe.",
    extractedFields: extractedFieldsOverride || undefined,
  }) } }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
};
before(async () => {
  await adminDb.collection("users").doc(userId).set({ tenantId, name: "Gestor fictício", role: "client_owner", status: "active" });
  await adminDb.collection("tenant_users").doc(`${tenantId}_${userId}`).set({ tenantId, userId, name: "Gestor fictício", role: "client_owner", status: "active" });
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, inbox: true, ai: true } });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, timezone: "America/Sao_Paulo", ai: {
    enabled: true, provider: "openai", preferredProviders: ["openai"], assistantRole: "sdr", agentName: "Lia",
    businessSummary: "Empresa fictícia que organiza o atendimento e as filas de equipes comerciais.",
    objective: "Ajudar a organizar o atendimento comercial.", autonomyMode: "hybrid", voiceReplyEnabled: false,
  } });
});
after(async () => {
  globalThis.fetch = transport;
  for (const collection of ["users", "tenant_users", "tenants", "tenant_entitlements", "tenant_settings", "contacts", "leads", "chats", "messages", "chat_state",
    "ai_lead_memory", "ai_conversation_state", "jobs", "ai_conversation_turns", "ai_conversation_turns_v2", "ai_logs", "chat_outbound_jobs", "chat_outbound_locks",
    "crm_observation_jobs", "crm_conversation_observations", "lead_tasks", "ai_usage_ledger", "ai_usage_monthly", "ai_learning_events", "ai_tenant_learning_daily",
    "ai_learning_signals", "ai_tenant_learning_signal_daily", "commercial_agent_actions", "metrics", "operational_alerts"])
    for (const doc of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  await adminDb.terminate();
});
let sequence = 0;
async function fixture() {
  const prefix = `${tenantId}_${++sequence}`, oldLead = adminDb.collection("leads").doc(`${prefix}_old`), purchase = adminDb.collection("leads").doc(`${prefix}_new`);
  const contact = adminDb.collection("contacts").doc(`${prefix}_person`), chat = adminDb.collection("chats").doc(`${prefix}_chat`);
  await contact.set({ tenantId, leadIds: [oldLead.id, purchase.id] });
  await oldLead.set({ tenantId, contactId: contact.id, nome: "Cliente fictício", ownerId: userId, pipelineStage: "ganho", customFields: { orcamento: "MARCADOR_ORCAMENTO_COMPRA_ANTIGA" } });
  await purchase.set({ tenantId, contactId: contact.id, nome: "Cliente fictício", ownerId: userId, pipelineStage: "captado", recordKind: "opportunity",
    opportunityTitle: "Organização do atendimento", customFields: { orcamento: "Até R$ 2500 por mês" } });
  await chat.set({ tenantId, leadId: oldLead.id, channel: "site_chat", contactName: "Cliente fictício", status: "open", assignedTo: userId });
  const legacyRuntime = adminDb.collection("ai_conversation_state").doc(getConversationRuntimeDocId(tenantId, chat.id));
  await legacyRuntime.set({ tenantId, chatId: chat.id, leadId: oldLead.id, summary: "MARCADOR_MEMORIA_COMPRA_ANTIGA", lastOutboundText: "MARCADOR_RESPOSTA_COMPRA_ANTIGA" });
  await adminDb.collection("ai_lead_memory").doc(getLeadMemoryDocId(tenantId, oldLead.id)).set({ tenantId, leadId: oldLead.id, summary: "MARCADOR_RESUMO_COMPRA_ANTIGA" });
  const old = adminDb.collection("messages").doc();
  await old.set({ tenantId, chatId: chat.id, sender: "agent", type: "text", text: "MARCADOR_HISTORICO_COMPRA_ANTIGA", status: "sent", createdAt: FieldValue.serverTimestamp() });
  const actor = { tenantId, chatId: chat.id, userId, userName: "Gestor fictício" };
  const select = async () => selectConversationContext(actor, { revision: (await readConversationSelection(actor)).revision, requestId: randomUUID(), mode: "opportunity", leadId: purchase.id });
  await select();
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: chat.id, leadId: purchase.id, sender: "client", type: "text",
    text: "Quero organizar a distribuição das conversas da minha equipe entre os vendedores.", createdAt: FieldValue.serverTimestamp() });
  const snapshot = await source.get(), target = await getUnambiguousConversationLead({ tenantId, chatId: chat.id }); assert.ok(target.ok);
  const fence = { tenantId, chatId: chat.id, leadId: purchase.id, leadGeneration: target.generation, chatGeneration: target.chatGeneration,
    contactId: target.contactId, contactGeneration: target.contactGeneration, selectionId: target.selectionId, messageId: source.id, messageVersion: snapshot.updateTime! };
  return { oldLead, purchase, contact, chat, old, source, snapshot, target, fence, select, legacyRuntime, actor };
}

test("the selected history excludes untagged messages from before the purchase selection", async () => {
  const f = await fixture();
  const history = await readConversationThroughSource({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, source: f.snapshot,
    chatBornAt: f.target.chatGeneration, conversationFence: f.fence });
  assert.deepEqual(history.map(row => row.id), [f.source.id]);
});

for (const mode of ["empty", "existing", "manually cleared"] as const) test(`a buyer company goes to identity without inventing a niche or overriding reviewed data: ${mode}`, async () => {
  const f = await fixture(), beforeOld = await f.oldLead.get();
  if (mode === "existing") await f.purchase.update({ empresa: "Empresa revisada" });
  if (mode === "manually cleared") await f.purchase.update({ empresa: "", aiFieldEvidence: { empresa: { source: "manual", value: "", manualOverride: true } } });
  await f.source.update({ text: "Sou Marina da Casa Demonstração. Somos cinco vendedores e perdemos mensagens sem responsável. Estou só comparando e não preciso contratar agora." });
  responseOverride = "Podemos organizar as filas e os responsáveis pelas conversas da equipe.";
  extractedFieldsOverride = { preferredName: "Marina", niche: "Casa Demonstração", owner: "Marina", company: "Horizonte Systems" };
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const row = (await f.purchase.get()).data()!;
  assert.equal(row.empresa, mode === "empty" ? "Casa Demonstração" : mode === "existing" ? "Empresa revisada" : "");
  assert.equal(row.customFields?.nicho, undefined); assert.equal(row.customFields?.decisor, undefined);
  if (mode === "manually cleared") assert.equal(row.aiFieldEvidence.empresa.source, "manual");
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
});

for (const [kind, amount, cadence, expected] of [
  ["exact", 490, "mensais", true], ["real relative clause", 490, "mensais", true], ["wrong amount", 590, "mensais", false],
  ["wrong cadence", 490, "anuais", false], ["paused", 490, "mensais", false],
  ["foreign", 490, "mensais", false], ["changed during generation", 490, "mensais", false],
  ["generic question", 490, "mensais", true],
  ["another published offer", 490, "mensais", false], ["named with another published offer", 490, "mensais", true],
] as const) test(`a first reply grounds its named price in the exact tenant offer: ${kind}`, async () => {
  const f = await fixture(), doc = adminDb.collection("kb_docs").doc(`${f.chat.id}_price`), alternative = adminDb.collection("kb_docs").doc(`${f.chat.id}_alternative_price`), beforeOld = await f.oldLead.get();
  await doc.set({ tenantId: kind === "foreign" ? `${tenantId}_foreign` : tenantId, type: "catalog", productName: "Plano Equipe",
    productCategory: "servico", availability: kind === "paused" ? "paused" : "active", currency: "BRL", priceFrom: 490, priceTo: 490,
    content: "Plano Equipe por R$ 490 mensais para até seis vendedores. Centraliza conversas e responsáveis." });
  if (kind.includes("another published offer")) await alternative.set({ tenantId, type: "policy", content: "O Plano Completo custa R$ 990 por mês." });
  await f.source.update({ text: kind === "generic question" || kind === "another published offer" ? "Qual é o valor?"
    : kind === "named with another published offer" ? "Quanto custa o Plano Equipe?"
    : "Somos cinco vendedores em aparelhos separados e perdemos mensagens sem responsável. Meu limite é R$ 735 por mês. Estou só comparando." });
  responseOverride = `O Plano Equipe por R$ ${amount} ${cadence} atende até seis vendedores e organiza as conversas da equipe.`;
  if (kind === "real relative clause") responseOverride = "Oi Marina, entendi que vocês são cinco vendedores e querem evitar perder mensagens, com um orçamento de até R$ 735 por mês. Nosso Plano Equipe, que custa R$ 490 mensais para até seis vendedores, pode ajudar a organizar o atendimento com filas de WhatsApp e histórico para cada vendedor. Se quiser, posso te explicar melhor como funciona para quando decidir avançar.";
  if (kind === "changed during generation") beforeProviderResponse = async () => {
    await doc.update({ priceFrom: 590, priceTo: 590, content: "Plano Equipe por R$ 590 mensais para até seis vendedores." });
  };
  try {
    const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.equal(outgoing.size, 1);
    if (expected) {
      assert.equal(outgoing.docs[0].get("text"), responseOverride);
      const outbox = await adminDb.collection("chat_outbound_jobs").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).get();
      assert.equal(outbox.size, 1);
      const expires = outbox.docs[0].get("aiDeliveryExpiresAt")?.toMillis();
      assert.ok(expires > outgoing.docs[0].createTime.toMillis());
      assert.ok(expires - outgoing.docs[0].createTime.toMillis() <= 120_000);
      await processAiJobNow(queued.jobId);
      assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get()).size, 1);
      assert.equal((await outbox.docs[0].ref.get()).get("aiDeliveryExpiresAt").toMillis(), expires);
    } else assert.doesNotMatch(outgoing.docs[0].get("text"), new RegExp(String(amount)));
    assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
  } finally { await doc.delete(); await alternative.delete(); }
});

for (const mode of ["own", "foreign", "changed"] as const) test(`a history answer uses only its own published permission rule: ${mode}`, async () => {
  const foreign = mode === "foreign";
  const f = await fixture(), doc = adminDb.collection("kb_docs").doc(`${f.chat.id}_access`), beforeOld = await f.oldLead.get();
  await doc.set({ tenantId: foreign ? `${tenantId}_foreign` : tenantId, type: "faq",
    content: foreign ? "O histórico é visível para todos os vendedores. PRIVATE_OTHER_TENANT_RULE"
      : mode === "changed" ? "O histórico é visível para todos os vendedores." : "O histórico respeita as permissões de cada vendedor." });
  await f.source.update({ text: "O histórico fica visível para qualquer vendedor?" });
  responseOverride = "O histórico fica visível para todos os vendedores da equipe.";
  if (mode === "changed") beforeProviderResponse = async () => { await doc.update({ content: "O histórico respeita as permissões de cada vendedor." }); };
  try {
    const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.equal(outgoing.size, 1);
    assert.doesNotMatch(outgoing.docs[0].get("text"), /todos os vendedores|PRIVATE_OTHER_TENANT_RULE/);
    assert.match(outgoing.docs[0].get("text"), foreign ? /não tenho a regra de acesso confirmada/ : /permissões de cada vendedor/);
    assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
  } finally { await doc.delete(); }
});

for (const [question, reply, action] of [
  ["Os vendedores precisam compartilhar a minha senha?", "Não, cada vendedor tem seu próprio acesso e não precisa compartilhar senha.", "aguardar nova dúvida ou interesse para apresentar proposta"],
  ["O histórico fica visível para qualquer vendedor?", "O histórico respeita as permissões de cada vendedor.", "aguardar interesse para apresentar proposta"],
  ["O atendimento pode continuar com uma pessoa quando precisar?", "Sim, uma pessoa da equipe pode continuar o atendimento quando necessário.", "aguardar interesse para enviar material ou agendar conversa"],
] as const) test(`the queued agent preserves useful access and capability guidance: ${question}`, async () => {
  const f = await fixture(), beforeOld = await f.oldLead.get();
  await f.source.update({ text: question }); responseOverride = reply; nextActionOverride = action;
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1);
  assert.equal(outgoing.docs[0].get("text"), reply);
  assert.notEqual((await adminDb.collection("jobs").doc(queued.jobId).get()).get("decisionReason"), "human_turn_fallback");
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
});

for (const validSource of [true, false]) test(`queued long recall ${validSource ? "uses a buyer statement outside the prompt window" : "rejects an earlier purchase as budget evidence"}`, async () => {
  const f = await fixture(), beforeOld = await f.oldLead.get();
  await f.source.update({ text: validSource ? "Somos cinco vendedores. Meu limite é R$ 735 por mês." : "Quero organizar as conversas." });
  await f.old.update({ text: "Meu limite é R$ 735 por mês.", sender: "client" });
  for (let index = 0; index < 26; index++) await adminDb.collection("messages").doc().set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id,
    sender: index % 2 ? "agent" : "client", type: "text", text: index % 2 ? "Podemos continuar por aqui." : "Ainda estou comparando.",
    status: "sent", createdAt: FieldValue.serverTimestamp() });
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "client", type: "text",
    text: "Lembra quantos vendedores eu tenho, qual plano discutimos e qual orçamento eu falei?", createdAt: FieldValue.serverTimestamp() });
  responseOverride = "Você tem 5 vendedores, discutimos o Plano Equipe e seu orçamento informado é de R$ 735 por mês.";
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: source.id, dedupeKey: source.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1);
  if (validSource) { assert.match(outgoing.docs[0].get("text"), /735/); assert.match(outgoing.docs[0].get("text"), /5 vendedores/); }
  else assert.doesNotMatch(outgoing.docs[0].get("text"), /735/);
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
});

for (const mode of ["sent", "delivered", "uncertain", "removed", "foreign", "earlier purchase", "ambiguous", "revised"] as const)
test(`a plan-only recall uses current sent history from the selected purchase: ${mode}`, async () => {
  const f = await fixture(), beforeOld = await f.oldLead.get();
  await f.old.update({ text: "Recomendei o Plano Completo por R$ 999." });
  const plan = adminDb.collection("messages").doc();
  if (mode !== "earlier purchase") await plan.set({ tenantId: mode === "foreign" ? tenantId + "_other" : tenantId,
    chatId: f.chat.id, leadId: f.purchase.id, sender: "agent", type: "text", status: mode === "uncertain" ? "sending" : mode === "delivered" ? "delivered" : "sent",
    ...(mode === "removed" ? { deletedAt: FieldValue.serverTimestamp() } : {}),
    text: mode === "ambiguous" ? "Temos o Plano Equipe e o Plano Completo." : "Recomendei o Plano Equipe por R$ 490 mensais.", createdAt: FieldValue.serverTimestamp() });
  if (mode === "revised") await plan.update({ text: "Corrigindo: recomendei o Plano Completo por R$ 890 mensais." });
  for (let index = 0; index < 26; index++) await adminDb.collection("messages").doc().set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id,
    sender: index % 2 ? "agent" : "client", type: "text", text: index % 2 ? "Podemos continuar por aqui." : "Ainda estou comparando.", status: "sent", createdAt: FieldValue.serverTimestamp() });
  const question = adminDb.collection("messages").doc();
  await question.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "client", type: "text", text: "Qual foi o plano que você recomendou para isso?", createdAt: FieldValue.serverTimestamp() });
  const modelCalls = prompts.length;
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: question.id, dedupeKey: question.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  assert.equal(prompts.length, modelCalls, "Historical plan recall does not need another model inference");
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1);
  const text = outgoing.docs[0].get("text");
  if (["sent", "delivered"].includes(mode)) assert.equal(text, "Conversamos sobre o Plano Equipe.");
  else if (mode === "revised") assert.equal(text, "Conversamos sobre o Plano Completo.");
  else if (mode === "ambiguous") assert.equal(text, "Conversamos sobre o Plano Equipe e o Plano Completo. Não identifiquei uma única recomendação.");
  else assert.match(text, /não encontrei uma única opção/i);
  assert.doesNotMatch(text, /R\$|490|890|999|valor correto/);
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
});

for (const mode of ["unpublished", "manual", "conditional", "other plan", "edited", "disabled", "permission", "self permission", "guarantee", "state claim", "price preserved"] as const)
test(`the queued agent grounds operational assignment claims in current documentation: ${mode}`, async () => {
  const f = await fixture(), rule = adminDb.collection("kb_docs").doc(f.chat.id + "_assignment"), beforeOld = await f.oldLead.get();
  const manual = "O gestor pode redistribuir a conversa se alguém estiver de folga.";
  const conditional = "Quando a distribuição automática de conversas está ativada, ela respeita as regras de equipe e capacidade.";
  if (mode !== "unpublished") await rule.set({ tenantId, type: "policy", tags: ["conversas", "responsável", "mensagens"],
    content: ["conditional", "edited", "disabled"].includes(mode) ? conditional : mode === "other plan"
      ? "Quando ativada no Plano Completo, a distribuição automática de conversas respeita a equipe." : mode === "state claim"
        ? "A distribuição automática de conversas está ativada." : manual });
  if (mode === "edited") beforeProviderResponse = async () => { await rule.update({ content: manual }); };
  if (mode === "disabled") beforeProviderResponse = async () => { await rule.update({ useInAi: false }); };
  if (mode === "price preserved") await adminDb.collection("kb_docs").doc(f.chat.id + "_price_with_scope").set({ tenantId, type: "catalog",
    productName: "Plano Equipe", availability: "active", currency: "BRL", priceFrom: 490, priceTo: 490, content: "Plano Equipe por R$ 490 mensais." });
  await f.source.update({ text: mode === "price preserved" ? "Quanto custa o Plano Equipe?" : "Meu receio é deixar mensagens sem responsável. Como organizo isso?" });
  responseOverride = mode === "permission" ? "Qualquer atendente pode redistribuir as conversas." : mode === "self permission"
    ? "Você pode passar a conversa para outro da equipe, garantindo continuidade." : mode === "guarantee"
    ? "O controle ajuda a garantir que nenhuma mensagem fique sem responsável." : mode === "price preserved"
      ? "O Plano Equipe custa R$ 490 mensais e distribui automaticamente as conversas."
      : "No Plano Equipe, cada mensagem é automaticamente atribuída a um vendedor responsável.";
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1);
  const text = outgoing.docs[0].get("text");
  if (mode === "conditional") assert.equal(text, conditional);
  else if (["permission", "self permission"].includes(mode)) assert.equal(text, manual);
  else assert.doesNotMatch(text, /cada mensagem|Plano Completo|garante que nenhuma/);
  if (mode === "guarantee") assert.doesNotMatch(text, /garantir que nenhuma|sem responsável/);
  if (["manual", "edited"].includes(mode)) assert.match(text, /gestor pode redistribuir/);
  if (mode === "state claim") assert.doesNotMatch(text, /está ativada/);
  if (mode === "price preserved") assert.match(text, /Plano Equipe custa R\$ 490 mensais/);
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
  await rule.delete();
});

for (const role of ["sales", "post_sales", "support"] as const)
test(`historical offer recall is read-only and available to the configured ${role} role`, async () => {
  const f = await fixture(), beforeOld = await f.oldLead.get();
  await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": role });
  try {
    await adminDb.collection("messages").add({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "agent", type: "text",
      text: "Conversamos sobre o Plano Equipe.", status: "sent", createdAt: FieldValue.serverTimestamp() });
    const question = adminDb.collection("messages").doc();
    await question.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "client", type: "text", text: "Qual foi o plano que você recomendou para isso?", createdAt: FieldValue.serverTimestamp() });
    const modelCalls = prompts.length;
    const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: question.id, dedupeKey: question.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true); assert.equal(prompts.length, modelCalls);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.equal(outgoing.docs[0].get("text"), "Conversamos sobre o Plano Equipe.");
    assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
  } finally { await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": "sdr" }); }
});

for (const mode of ["published", "missing", "edited", "disabled"] as const)
test(`a provider timeout answers the stated responsibility concern using current facts: ${mode}`, async () => {
  const f = await fixture(), rule = adminDb.collection("kb_docs").doc(f.chat.id + "_timeout_rule");
  await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": "sales" });
  try {
    if (mode !== "missing") await rule.set({ tenantId, type: "faq", tags: ["mensagens", "responsável"], content: "O gestor pode redistribuir a conversa se alguém estiver de folga." });
    beforeProviderResponse = async () => {
      if (mode === "edited") await rule.update({ content: "O administrador pode redistribuir as conversas entre os vendedores." });
      if (mode === "disabled") await rule.update({ useInAi: false });
      const error = new Error("Synthetic provider timeout"); error.name = "AbortError"; throw error;
    };
    await f.source.update({ text: "Entendi. Meu maior receio continua sendo deixar mensagem sem uma pessoa responsável." });
    const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.equal(outgoing.size, 1); const text = outgoing.docs[0].get("text");
    assert.doesNotMatch(text, /me conta|qual.*necessidade|cada mensagem.*automatic/i);
    if (mode === "published") assert.match(text, /gestor pode redistribuir/);
    else if (mode === "edited") { assert.match(text, /administrador pode redistribuir/); assert.doesNotMatch(text, /O gestor/); }
    else assert.match(text, /regra de responsáveis.*confirmada/);
  } finally { await rule.delete(); await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": "sdr" }); }
});

test("a sales prospect asking about implementation stays in presales and can recall the plan afterwards", async () => {
  const f = await fixture(), rule = adminDb.collection("kb_docs").doc(f.chat.id + "_setup");
  await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": "sales" });
  try {
    await rule.set({ tenantId, type: "faq", tags: ["implantação"], content: "A implantação acontece em até sete dias úteis após a contratação." });
    await f.source.update({ text: "Como funciona o prazo de implantação? Não precisa confirmar nenhuma data ainda." });
    responseOverride = "A implantação do Plano Equipe tem prazo de até sete dias úteis após a contratação.";
    let queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
    const runtime = await adminDb.collection("ai_conversation_state").doc(getSelectedConversationRuntimeDocId(tenantId, f.chat.id, f.fence.selectionId!)).get();
    assert.equal(runtime.get("activeSpecialist"), "sales");
    const question = adminDb.collection("messages").doc();
    await question.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "client", type: "text", text: "Qual plano discutimos?", createdAt: FieldValue.serverTimestamp() });
    const modelCalls = prompts.length;
    queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: question.id, dedupeKey: question.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true); assert.equal(prompts.length, modelCalls);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.ok(outgoing.docs.some(doc => doc.get("text") === "Conversamos sobre o Plano Equipe."));
  } finally { await rule.delete(); await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.assistantRole": "sdr" }); }
});

for (const [name, text, kind] of [
  ["generic single-offer price", "Qual é o preço para os seis vendedores e o que consigo acompanhar?", "single"],
  ["budget with a chosen named offer", "Consigo investir até R$ 700 por mês. Eu decido e quero começar na próxima semana. O Plano Equipe serve para nós.", "single"],
  ["multiple offers need selection", "Qual é o preço para os seis vendedores?", "multiple"],
  ["unknown named product cannot borrow the only offer", "Qual o preço do iPhone 14?", "unknown"],
] as const) test(`the queued agent grounds catalog replies for ${name}`, async () => {
  const f = await fixture(), doc = adminDb.collection("kb_docs").doc(`${f.chat.id}_plan`), other = adminDb.collection("kb_docs").doc(`${f.chat.id}_other`), beforeOld = await f.oldLead.get();
  await doc.set({ tenantId, type: "catalog", productName: "Plano Equipe", productCategory: "servico", availability: "active", priceFrom: 490, priceTo: 490,
    tags: ["preço", "plano", "equipe", "vendedores"], content: "Plano Equipe por R$ 490 mensais para seis vendedores. Centraliza atendimento, filas e histórico." });
  if (kind === "multiple") await other.set({ tenantId, type: "catalog", productName: "Plano Completo", productCategory: "servico", availability: "active", priceFrom: 890, priceTo: 890,
    tags: ["preço", "plano", "vendedores"], content: "Plano Completo para até doze vendedores, por R$ 890 mensais." });
  await f.source.update({ text }); responseOverride = "O Plano Equipe custa R$ 490 por mês para seis vendedores e centraliza o atendimento. Posso encaminhar sua intenção à equipe para continuar a contratação?";
  try {
    const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
    assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
    const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
    assert.equal(outgoing.size, 1);
    if (kind === "single") {
      assert.match(outgoing.docs[0].get("text"), /490/); assert.match(outgoing.docs[0].get("text"), /encaminhar/);
      assert.doesNotMatch(outgoing.docs[0].get("text"), /de qual produto|vou considerar o orçamento/i);
    } else { assert.doesNotMatch(outgoing.docs[0].get("text"), /490|890/); assert.match(outgoing.docs[0].get("text"), /qual produto|qual serviço/i); }
    assert.ok((await f.oldLead.get()).updateTime!.isEqual(beforeOld.updateTime!));
  } finally { await doc.delete(); await other.delete(); }
});

test("the real queued agent answers the selected purchase and preserves the earlier purchase's memory", async () => {
  const f = await fixture(), count = prompts.length, before = await f.legacyRuntime.get();
  const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  const result = await processAiJobNow(jobId); assert.equal(result?.ok, true);
  assert.equal(prompts.length, count + 1);
  const prompt = JSON.stringify(prompts.at(-1));
  assert.doesNotMatch(prompt, /MARCADOR_\w+_COMPRA_ANTIGA/);
  assert.match(prompt, /2500/);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1); assert.equal(outgoing.docs[0].get("status"), "sent");
  assert.equal(outgoing.docs[0].get("leadId"), f.purchase.id);
  assert.equal(outgoing.docs[0].get("commercialSelectionId"), f.target.selectionId);
  const state = await adminDb.collection("ai_conversation_state").doc(getSelectedConversationRuntimeDocId(tenantId, f.chat.id, f.target.selectionId!)).get();
  assert.equal(state.get("selectionId"), f.target.selectionId); assert.equal(state.get("leadId"), f.purchase.id);
  assert.ok((await f.legacyRuntime.get()).updateTime!.isEqual(before.updateTime!));
});

test("a response queued for one selection cannot be delivered after the seller changes that selection", async () => {
  const f = await fixture();
  const queued = await queueTenantChatText({ tenantId, chatId: f.chat.id, origin: "ai", aiSourceMessageId: f.source.id,
    conversationFence: f.fence, text: "Resposta da negociação selecionada", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  await f.select();
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
  const job = await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get();
  assert.equal(job.get("providerAttemptStartedAt"), undefined);
});

test("switching the purchase while the model is responding cannot send or save the old answer", async () => {
  const f = await fixture(), count = prompts.length;
  beforeProviderResponse = async () => { await f.select(); };
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  await processAiJobNow(queued.jobId);
  assert.equal(prompts.length, count + 1);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 0);
  const state = await adminDb.collection("ai_conversation_state").doc(getSelectedConversationRuntimeDocId(tenantId, f.chat.id, f.target.selectionId!)).get();
  assert.equal(state.exists, false);
});

test("editing the customer source revokes a queued answer without attempting delivery", async () => {
  const f = await fixture();
  const queued = await queueTenantChatText({ tenantId, chatId: f.chat.id, origin: "ai", aiSourceMessageId: f.source.id,
    conversationFence: f.fence, text: "Resposta antes da edição", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  await f.source.update({ text: "Na verdade quero falar com a equipe sobre outro assunto." });
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("providerAttemptStartedAt"), undefined);
});

test("selecting a purchase preserves a human pause and makes no model call", async () => {
  const f = await fixture(), count = prompts.length;
  const state = adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, f.chat.id));
  await state.set({ tenantId, chatId: f.chat.id, aiEnabled: false, humanOwnerUserId: userId, pauseReason: "human_takeover" });
  const before = await state.get();
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  await processAiJobNow(queued.jobId);
  assert.equal(prompts.length, count);
  const after = await state.get();
  for (const field of ["aiEnabled", "humanOwnerUserId", "pauseReason", "pausedUntil"]) assert.deepEqual(after.get(field), before.get(field));
});

test("a selected purchase requires the original fence, and retrying its accepted response cannot duplicate it", async () => {
  const f = await fixture(), clientRequestId = randomUUID();
  const input = { tenantId, chatId: f.chat.id, origin: "ai" as const, aiSourceMessageId: f.source.id,
    text: "Resposta única da negociação", actor: { id: "altum_ai", name: "Lia" }, clientRequestId };
  await assert.rejects(queueTenantChatText(input), /negociacao ou a mensagem de origem mudou/);
  const queued = await queueTenantChatText({ ...input, conversationFence: f.fence });
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "sent");
  await f.select();
  const replay = await queueTenantChatText({ ...input, conversationFence: f.fence });
  assert.equal(replay.replayed, true); assert.equal(replay.messageId, queued.messageId);
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "skipped");
  assert.equal((await adminDb.collection("messages").doc(queued.messageId).get()).get("status"), "sent");
});

test("selected history retains a confirmed question and a simulated 49-hour return without borrowing an earlier purchase", async () => {
  const f = await fixture();
  const question = adminDb.collection("messages").doc();
  await question.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "agent", type: "text", status: "sent",
    deliveryStatus: "sent", text: "MARCADOR_PERGUNTA_ATUAL: organizar por vendedor ou assunto?", createdAt: FieldValue.serverTimestamp() });
  const returned = adminDb.collection("messages").doc();
  const questionAt = (await question.get()).get("createdAt").toMillis();
  // Event timestamps simulate the delay; the real storage order and the actual
  // selection event remain intact. No global clock or queue lease is changed.
  await returned.set({ tenantId, chatId: f.chat.id, leadId: f.purchase.id, sender: "client", type: "text",
    text: "Voltei, quero organizar a distribuição entre os vendedores.", createdAt: new Date(questionAt + 49 * 3_600_000) });
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: returned.id, dedupeKey: returned.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const prompt = JSON.stringify(prompts.at(-1));
  assert.ok(prompt.includes("MARCADOR_PERGUNTA_ATUAL"));
  assert.ok(prompt.includes("2 dias"));
  assert.ok(!prompt.includes("MARCADOR_HISTORICO_COMPRA_ANTIGA"));
});

test("an edited customer turn during generation cannot authorize the original answer", async () => {
  const f = await fixture(), count = prompts.length;
  beforeProviderResponse = async () => { await f.source.update({ text: "Corrigi a solicitação: agora preciso de suporte." }); };
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  await processAiJobNow(queued.jobId);
  assert.equal(prompts.length, count + 1);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get()).size, 0);
  const job = await adminDb.collection("jobs").doc(queued.jobId).get();
  assert.equal(job.get("status"), "reconciliation_required"); assert.equal(job.get("lastReasonCode"), "outbound_context_changed");
  await processAiJobNow(queued.jobId);
  assert.equal(prompts.length, count + 1);
});

test("a legacy response queued before a purchase is selected cannot borrow the new selection", async () => {
  const f = await fixture(), legacy = adminDb.collection("chats").doc();
  await legacy.set({ tenantId, channel: "site_chat", leadId: f.oldLead.id, assignedTo: userId });
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: legacy.id, sender: "client", text: "Solicitação anterior", createdAt: FieldValue.serverTimestamp() });
  const queued = await queueTenantChatText({ tenantId, chatId: legacy.id, origin: "ai", aiSourceMessageId: source.id,
    text: "Resposta anterior à seleção", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  const actor = { ...f.actor, chatId: legacy.id };
  await selectConversationContext(actor, { revision: (await readConversationSelection(actor)).revision,
    requestId: randomUUID(), mode: "opportunity", leadId: f.purchase.id });
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
});

test("recreating a conversation cannot inherit a queued answer or its source", async () => {
  const f = await fixture();
  const queued = await queueTenantChatText({ tenantId, chatId: f.chat.id, origin: "ai", aiSourceMessageId: f.source.id,
    conversationFence: f.fence, text: "Resposta da conversa original", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  const old = (await f.chat.get()).data()!;
  await f.chat.delete(); await f.chat.set(old);
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("providerAttemptStartedAt"), undefined);
});

test("changing a legacy conversation's linked lead revokes a queued answer even without an explicit selection", async () => {
  const f = await fixture(), chat = adminDb.collection("chats").doc();
  await chat.set({ tenantId, channel: "site_chat", leadId: f.oldLead.id });
  const source = adminDb.collection("messages").doc();
  await source.set({ tenantId, chatId: chat.id, sender: "client", text: "Solicitação da compra anterior", createdAt: FieldValue.serverTimestamp() });
  const queued = await queueTenantChatText({ tenantId, chatId: chat.id, origin: "ai", aiSourceMessageId: source.id,
    text: "Resposta anterior", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  await chat.update({ leadId: f.purchase.id });
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("providerAttemptStartedAt"), undefined);
});

test("a modified frozen context cannot replace the original source authority", async () => {
  const f = await fixture();
  const queued = await queueTenantChatText({ tenantId, chatId: f.chat.id, origin: "ai", aiSourceMessageId: f.source.id,
    conversationFence: f.fence, text: "Resposta com origem preservada", actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() });
  await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).update({ "aiConversationContext.sourceMessageId": "another-source" });
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
});

for (const kind of ["voice", "template"] as const) test(`a selected ${kind} response is revoked before preparation or sending when the selection changes`, async () => {
  const f = await fixture();
  await f.chat.update({ channel: "whatsapp" });
  const base = { tenantId, chatId: f.chat.id, aiSourceMessageId: f.source.id, conversationFence: f.fence,
    actor: { id: "altum_ai", name: "Lia" }, clientRequestId: randomUUID() };
  const queued = kind === "voice" ? await queueTenantChatVoice({ ...base, text: "Resposta em áudio da negociação", voice: "marin" })
    : await queueTenantChatTemplate({ ...base, origin: "ai", templateName: "retorno_negociacao", languageCode: "pt_BR", bodyParams: [] });
  await f.select();
  assert.equal((await processChatOutboundJobs({ jobId: queued.jobId, limit: 1 })).results[0]?.status, "dead_letter");
  assert.equal((await adminDb.collection("chat_outbound_jobs").doc(queued.jobId).get()).get("providerAttemptStartedAt"), undefined);
});

test("a human request in a selected purchase creates one handoff without changing the earlier purchase", async () => {
  const f = await fixture(), before = await f.oldLead.get();
  await adminDb.collection("tenant_settings").doc(tenantId).update({ "ai.handoffNotifyEnabled": false });
  await f.source.update({ text: "Quero falar com uma pessoa da equipe, por favor." });
  const queued = await enqueueIncomingMessageJob({ tenantId, chatId: f.chat.id, messageId: f.source.id, dedupeKey: f.source.id, debounceMs: 0 });
  assert.equal((await processAiJobNow(queued.jobId))?.ok, true);
  const tasks = await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", f.purchase.id).where("type", "==", "handoff").get();
  assert.equal(tasks.size, 1);
  const state = await adminDb.collection("chat_state").doc(getChatStateDocId(tenantId, f.chat.id)).get();
  assert.equal(state.get("aiEnabled"), false);
  const outgoing = await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", f.chat.id).where("aiGenerated", "==", true).get();
  assert.equal(outgoing.size, 1); assert.equal(outgoing.docs[0].get("status"), "sent");
  assert.equal(outgoing.docs[0].get("leadId"), f.purchase.id);
  assert.ok((await f.oldLead.get()).updateTime!.isEqual(before.updateTime!));
  await processAiJobNow(queued.jobId);
  assert.equal((await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", f.purchase.id).where("type", "==", "handoff").get()).size, 1);
});
