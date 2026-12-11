import test, { after } from "node:test";
import assert from "node:assert/strict";
const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
assert.match(firestoreEmulator, /^127\.0\.0\.1:\d+$/);
assert.match(authEmulator, /^127\.0\.0\.1:\d+$/);
Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: firestoreEmulator, FIREBASE_AUTH_EMULATOR_HOST: authEmulator,
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { recordAiConversationMessage } = await import("../lib/server/ai/agent.ts");
const tenantId = `qa_ai_history_${Date.now()}`, chatId = `${tenantId}_chat`;
const input = { tenantId, chatId, sender: "agent" as const, channel: "whatsapp", senderName: "Assistente ficticio" };
await adminDb.collection("chats").doc(chatId).set({ tenantId, channel: "whatsapp", commerceConversationContext: { productId: "qa-product", connectionId: "qa-store" } });
after(async () => {
  for (const collection of ["messages", "chats", "leads", "tenants", "tenant_settings", "tenant_entitlements",
    "crm_observation_jobs", "crm_observation_receipts", "crm_observation_locks", "ai_logs", "ai_usage_ledger", "ai_usage_monthly",
    "ai_lead_memory", "ai_conversation_state", "ai_handler_continuations", "ai_conversation_turns", "ai_conversation_turns_v2",
    "jobs", "chat_state", "chat_outbound_jobs", "ai_learning_events", "ai_tenant_learning_daily", "ai_learning_signals",
    "metrics", "operational_alerts", "commercial_agent_actions"]) {
    const rows = await adminDb.collection(collection).where("tenantId", "==", tenantId).get();
    for (let offset = 0; offset < rows.size; offset += 100) {
      const batch = adminDb.batch();
      rows.docs.slice(offset, offset + 100).forEach(row => batch.delete(row.ref));
      await batch.commit();
    }
  }
  await adminDb.terminate();
});

test("actual AI history writer preserves a long formatted catalog response and its final URL", async () => {
  const text = `  Modelos encontrados:\n\n${Array.from({ length: 40 }, (_, index) => `${index + 1}) Camisa ficticia — modelo ${index + 1}\n   Tamanho G: a confirmar.\n`).join("\n")}\nVeja os detalhes: https://qa.invalid/products/final-model\n🙂  `;
  assert.ok(text.length > 1800);
  const id = await recordAiConversationMessage({ ...input, text, metaMessageId: "wamid.qa-history-only" });
  assert.ok(id);
  const row = (await adminDb.collection("messages").doc(id).get()).data()!;
  assert.equal(row.text, text);
  assert.equal(row.metaMessageId, "wamid.qa-history-only");
  assert.equal(row.aiGenerated, true);
  const chat = (await adminDb.collection("chats").doc(chatId).get()).data()!;
  assert.equal(chat.lastMessage, text);
  assert.deepEqual(chat.commerceConversationContext, { productId: "qa-product", connectionId: "qa-store" });
  const observations = await adminDb.collection("crm_observation_jobs").where("tenantId", "==", tenantId).get();
  assert.equal(observations.size, 1);
  assert.equal(observations.docs[0].data().messageId, id);
});

test("text history accepts no empty message but retains audio-only records and format", async () => {
  const before = (await adminDb.collection("messages").where("tenantId", "==", tenantId).get()).size;
  assert.equal(await recordAiConversationMessage({ ...input, text: " \n\t " }), undefined);
  assert.equal((await adminDb.collection("messages").where("tenantId", "==", tenantId).get()).size, before);
  const id = await recordAiConversationMessage({ ...input, text: "", type: "audio", mediaUrl: "qa-only/audio.ogg", voiceReply: true });
  assert.ok(id);
  const audio = (await adminDb.collection("messages").doc(id).get()).data()!;
  assert.equal(audio.text, ""); assert.equal(audio.type, "audio"); assert.equal(audio.voiceReply, true);
  const systemText = "  Operacao ficticia\n  Segunda linha  ";
  const systemId = await recordAiConversationMessage({ ...input, sender: "system", text: systemText });
  assert.ok(systemId);
  assert.equal((await adminDb.collection("messages").doc(systemId).get()).data()?.text, systemText);
});


test("the queued assistant keeps the 49-hour reply context across deleted messages and newer internal records", async t => {
  const { enqueueIncomingMessageJob, processAiJobNow } = await import("../lib/server/ai/queue.ts");
  const { readConversationThroughSource } = await import("../lib/server/ai/conversation-history.ts");
  const thread = adminDb.collection("chats").doc(tenantId + "_site");
  const lead = adminDb.collection("leads").doc(tenantId + "_lead");
  const source = adminDb.collection("messages").doc(tenantId + "_return");
  const oldest = adminDb.collection("messages").doc(tenantId + "_former_purchase");
  const question = adminDb.collection("messages").doc(tenantId + "_question");
  const removed = adminDb.collection("messages").doc(tenantId + "_removed");
  const tagged = { tenantId, chatId: thread.id, leadId: lead.id };
  const now = Date.now() - 15_000;
  const yesterday = now - 49 * 60 * 60 * 1000;
  const allowedTail = "Próximo passo combinado: revisar a divisão da fila da equipe.";
  const priorText = `Vou explicar o fluxo.\n${"Contexto sem instrução adicional. ".repeat(77)}\n${allowedTail}`;
  const previousProvider = process.env.OPENAI_API_KEY;
  const previousSemantic = process.env.ALTUM_CRM_SEMANTIC_ENABLED;
  process.env.OPENAI_API_KEY = "fixture-local-only";
  process.env.ALTUM_CRM_SEMANTIC_ENABLED = "0";
  t.after(() => {
    if (previousProvider === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousProvider;
    if (previousSemantic === undefined) delete process.env.ALTUM_CRM_SEMANTIC_ENABLED;
    else process.env.ALTUM_CRM_SEMANTIC_ENABLED = previousSemantic;
  });
  const providerMessages: Array<Array<{ role: string; content: string }>> = [];
  t.mock.method(globalThis, "fetch", async (request, options) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    assert.equal(url.href, "https://api.openai.com/v1/chat/completions");
    providerMessages.push(JSON.parse(String(options?.body)).messages);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      decision: "respond", confidence: 0.91, reason: "Retomada familiar",
      responseText: "Vamos retomar a divisão da fila da sua equipe. Você prefere organizar por vendedor ou por assunto?",
    }) } }] });
  });
  await Promise.all([
    adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" }),
    adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { ai: true, inbox: true, crm: true } }),
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, timezone: "America/Sao_Paulo", ai: {
      enabled: true, provider: "openai", preferredProviders: ["openai"], assistantRole: "sdr", agentName: "Lia",
      businessSummary: "Empresa fictícia que ajuda equipes comerciais a organizar conversas e filas de atendimento.",
      objective: "Orientar contatos que querem organizar o atendimento.", autonomyMode: "hybrid", voiceReplyEnabled: false,
    } }),
    lead.set({ tenantId, nome: "Contato fictício", stage: "captado" }),
    thread.set({ tenantId, channel: "site_chat", leadId: lead.id, contactName: "Contato fictício", status: "open" }),
  ]);
  await adminDb.collection("messages").add({ ...tagged, sender: "client", type: "text",
    text: "REGISTRO ANTERIOR À TROCA DE CONTEXTO.", createdAt: new Date(yesterday - 6_000) });
  await oldest.set({ ...tagged, leadId: tenantId + "_other_deal", sender: "agent", type: "text", deliveryStatus: "delivered", deleted: true,
    text: "OUTRA NEGOCIAÇÃO TEM UMA CONDIÇÃO DIFERENTE.", createdAt: new Date(yesterday - 5_000) });
  await question.set({ ...tagged, sender: "agent", type: "text", deliveryStatus: "delivered",
    text: priorText, createdAt: new Date(yesterday) });
  await removed.set({ ...tagged, sender: "agent", type: "text", deliveryStatus: "read", deletedAt: new Date(yesterday + 60_000),
    text: "CONTEÚDO QUE FOI APAGADO.", createdAt: new Date(yesterday + 2_000) });
  const deletedBatch = adminDb.batch();
  const markers = [{ deleted: true }, { isDeleted: true }, { deletedAt: new Date(yesterday + 60_000) }];
  for (let index = 0; index < 84; index++) {
    deletedBatch.create(adminDb.collection("messages").doc(), { ...tagged, sender: index % 2 ? "agent" : "client",
      type: "text", deliveryStatus: "read", ...markers[index % markers.length], text: "OUTRO TEXTO REMOVIDO",
      createdAt: new Date(yesterday + 1_000 + index) });
  }
  await deletedBatch.commit();
  await source.set({ ...tagged, sender: "client", type: "text", text: "Voltei, pode explicar o próximo passo?",
    createdAt: new Date(now) });

  const batch = adminDb.batch();
  for (let index = 0; index < 310; index++) {
    batch.create(adminDb.collection("messages").doc(), { ...tagged, sender: "system", type: "text",
      text: "REGISTRO INTERNO POSTERIOR", createdAt: new Date(now + index + 1) });
  }
  batch.create(adminDb.collection("messages").doc(), { ...tagged, sender: "agent", type: "text", deliveryStatus: "delivered",
    text: "IMPORTAÇÃO ANTIGA GRAVADA DEPOIS DA RESPOSTA.", createdAt: new Date(yesterday + 2_000) });
  await batch.commit();

  const history = await readConversationThroughSource({
    tenantId, chatId: thread.id, source: await source.get(), chatBornAt: (await thread.get()).createTime, leadId: lead.id,
  });
  assert.deepEqual(history.map(row => row.id), [question.id, removed.id, source.id]);
  const { jobId } = await enqueueIncomingMessageJob({ tenantId, chatId: thread.id, messageId: source.id, dedupeKey: source.id, debounceMs: 0 });
  const result = await processAiJobNow(jobId);
  assert.equal(result?.ok, true);
  assert.equal(providerMessages.length, 1);
  const prompt = providerMessages[0];
  assert.ok(prompt.some(turn => turn.role === "assistant" && turn.content.endsWith(allowedTail)));
  assert.match(prompt.at(-1)!.content, /entrega sem confirmação/);
  assert.match(prompt.at(-1)!.content, /mensagem confirmada no histórico é de 2 dias atrás/);
  assert.doesNotMatch(JSON.stringify(prompt), /OUTRA NEGOCIAÇÃO|CONTEÚDO QUE FOI APAGADO|OUTRO TEXTO REMOVIDO|REGISTRO INTERNO POSTERIOR|IMPORTAÇÃO ANTIGA GRAVADA DEPOIS|REGISTRO ANTERIOR À TROCA DE CONTEXTO/);
  const root = (await adminDb.collection("jobs").doc(jobId).get()).data()!;
  assert.equal(root.status, "done");
});
