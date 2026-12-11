import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const PROJECT_ID = "demo-altum-crm-observer";
const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const tenantId = `tenant_crm_observer_${suffix}`;
const otherTenantId = `tenant_crm_observer_other_${suffix}`;
const leadId = `lead_crm_observer_${suffix}`;
const chatId = `chat_crm_observer_${suffix}`;

Object.assign(process.env, { FIREBASE_PROJECT_ID: PROJECT_ID, NEXT_PUBLIC_FIREBASE_PROJECT_ID: PROJECT_ID,
  GCLOUD_PROJECT: PROJECT_ID, FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8181" ? "127.0.0.1:8181" : "127.0.0.1:8080",
  FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "", FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "" });

let adminDb: typeof import("../app/lib/server/firebase-admin.ts").adminDb;
let crmObservationJobId: typeof import("../lib/server/crm/conversation-observation-queue.ts").crmObservationJobId;
let enqueueConversationCommercialObservation: typeof import("../lib/server/crm/conversation-observation-queue.ts").enqueueConversationCommercialObservation;
let processConversationCommercialObservationJobs: typeof import("../lib/server/crm/conversation-observation-queue.ts").processConversationCommercialObservationJobs;
let reprocessConversationCommercialObservationJob: typeof import("../lib/server/crm/conversation-observation-queue.ts").reprocessConversationCommercialObservationJob;
let reconcileTenantConversationCommercialObservations: typeof import("../lib/server/crm/conversation-observation-queue.ts").reconcileTenantConversationCommercialObservations;

async function seedMessage(id: string, sender: "client" | "agent" | "system", text: string, overrides: Record<string, unknown> = {}) {
  await adminDb.collection("messages").doc(id).set({
    tenantId,
    chatId,
    leadId,
    sender,
    text,
    createdAt: new Date(),
    ...overrides,
  });
}

before(async () => {
  ({ adminDb } = await import("../app/lib/server/firebase-admin.ts"));
  ({
    crmObservationJobId,
    enqueueConversationCommercialObservation,
    processConversationCommercialObservationJobs,
    reprocessConversationCommercialObservationJob,
    reconcileTenantConversationCommercialObservations,
  } = await import("../lib/server/crm/conversation-observation-queue.ts"));
  await Promise.all([
    adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId }),
    adminDb.collection("leads").doc(leadId).set({
      tenantId,
      nome: "Lead de teste",
      status: "novo",
      stage: "captado",
      pipelineStage: "captado",
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
    adminDb.collection("chats").doc(chatId).set({ tenantId, leadId, channel: "whatsapp", createdAt: new Date() }),
  ]);
});

after(async () => {
  const events = await adminDb.collection("leads").doc(leadId).collection("events").get();
  await Promise.all(events.docs.map((doc) => doc.ref.delete()));
  for (const collection of [
    "crm_observation_jobs", "crm_conversation_observations", "ai_logs", "lead_tasks",
    "messages", "chats", "audit_logs", "tenant_settings", "leads",
  ]) {
    const snapshots = await adminDb.collection(collection).where("tenantId", "in", [tenantId, otherTenantId]).get();
    await Promise.all(snapshots.docs.map((doc) => adminDb.recursiveDelete(doc.ref)));
  }
  await adminDb.terminate();
});

test("20 enfileiramentos concorrentes criam um unico recibo operacional", async () => {
  const messageId = `message_client_${suffix}`;
  await seedMessage(messageId, "client", "Quero uma proposta para minha empresa em Recife");
  const results = await Promise.all(Array.from({ length: 20 }, () => enqueueConversationCommercialObservation({
    tenantId, chatId, messageId, source: "inbound_message",
  })));
  assert.equal(new Set(results.map((item) => item.jobId)).size, 1);
  assert.equal((await adminDb.collection("crm_observation_jobs").where("tenantId", "==", tenantId).get()).size, 1);
});

test("mensagem do cliente atualiza CRM uma vez e repeticao nao duplica evento", async () => {
  const messageId = `message_client_${suffix}`;
  const jobId = crmObservationJobId(tenantId, messageId);
  const first = await processConversationCommercialObservationJobs({ jobId, limit: 1 });
  assert.equal(first.results[0]?.status, "completed");
  const [job, receipt, lead, events] = await Promise.all([
    adminDb.collection("crm_observation_jobs").doc(jobId).get(),
    adminDb.collection("crm_conversation_observations").where("tenantId", "==", tenantId).where("messageId", "==", messageId).get().then(snapshot => snapshot.docs[0]),
    adminDb.collection("leads").doc(leadId).get(),
    adminDb.collection("leads").doc(leadId).collection("events").where("evidenceMessageId", "==", messageId).get(),
  ]);
  assert.equal(job.data()?.status, "completed");
  assert.equal(receipt.data()?.status, "completed");
  assert.equal(lead.data()?.aiLastConversationMessageId, messageId);
  assert.equal(events.docs.filter(doc => doc.data().type === "crm_conversation_observed").length, 1);
  const historySize = (await adminDb.collection("leads").doc(leadId).collection("events").get()).size;
  const second = await processConversationCommercialObservationJobs({ jobId, limit: 1 });
  assert.equal(second.results[0]?.status, "skipped");
  assert.equal((await adminDb.collection("leads").doc(leadId).collection("events").get()).size, historySize);
});

test("mensagens humanas e da IA tambem alimentam o CRM com evidencia correta", async () => {
  const humanId = `message_human_${suffix}`;
  const aiId = `message_ai_${suffix}`;
  await seedMessage(humanId, "agent", "Enviei a proposta comercial para voce");
  await seedMessage(aiId, "agent", "Posso agendar uma reuniao para demonstracao", { aiGenerated: true });
  for (const [messageId, source] of [[humanId, "human_outbound"], [aiId, "ai_outbound"]] as const) {
    const queued = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId, source });
    const processed = await processConversationCommercialObservationJobs({ jobId: queued.jobId, limit: 1 });
    assert.equal(processed.results[0]?.status, "completed");
    const receipt = (await adminDb.collection("crm_conversation_observations").where("tenantId", "==", tenantId).where("messageId", "==", messageId).get()).docs[0];
    assert.equal(receipt.data()?.source, "agent");
  }
  const lead = await adminDb.collection("leads").doc(leadId).get();
  assert.equal(lead.data()?.aiFieldEvidence?.["custom.cidade"]?.source, "customer_message");
});

test("atendimento humano preserva a correcao do produto para retomada sem responder", async () => {
  const productId = "gid://shopify/Product/901";
  const connectionId = `store_${suffix}`;
  const context = { connectionId, productId, productName: "Camisa Aurora preta", leadId,
    selection: { Tamanho: "G" }, updatedAt: new Date(Date.now() - 1000).toISOString() };
  await adminDb.collection("chats").doc(chatId).set({ commerceConversationContext: context }, { merge: true });
  const messageId = `message_human_size_${suffix}`;
  await seedMessage(messageId, "client", "Na verdade quero GG");
  const outboundBefore = (await adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", chatId).get()).size;
  const queued = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId, source: "human_owned_inbound" });
  const processed = await processConversationCommercialObservationJobs({ jobId: queued.jobId, limit: 1 });
  assert.equal(processed.results[0]?.status, "completed");
  const [chat, lead, messages] = await Promise.all([
    adminDb.collection("chats").doc(chatId).get(),
    adminDb.collection("leads").doc(leadId).get(),
    adminDb.collection("messages").where("tenantId", "==", tenantId).where("chatId", "==", chatId).get(),
  ]);
  assert.equal(messages.size, outboundBefore);
  assert.equal(chat.data()?.commerceConversationContext?.productId, productId);
  assert.equal(chat.data()?.commerceConversationContext?.selection?.Tamanho, "GG");
  assert.equal(chat.data()?.commerceConversationContext?.selectionEvidence?.messageId, messageId);
  assert.equal(lead.data()?.commerceInterest?.selection?.Tamanho, "GG");
  assert.equal(lead.data()?.commerceInterest?.variantId, null);
  assert.equal(lead.data()?.commerceInterest?.status, "customer_selection_unverified");
  const replay = await processConversationCommercialObservationJobs({ jobId: queued.jobId, limit: 1 });
  assert.equal(replay.results[0]?.status, "skipped");
  assert.equal((await adminDb.collection("chats").doc(chatId).get()).data()?.commerceConversationContext?.selectionEvidence?.messageId, messageId);
});

test("escolha vinculada a outro lead nao altera produto da conversa atual", async () => {
  const context = { connectionId: `store_${suffix}`, productId: "gid://shopify/Product/901",
    productName: "Camisa Aurora preta", leadId: `other_lead_${suffix}`,
    selection: { Tamanho: "G" }, updatedAt: new Date(Date.now() - 1000).toISOString() };
  await adminDb.collection("chats").doc(chatId).set({ commerceConversationContext: context }, { merge: true });
  const messageId = `message_foreign_choice_${suffix}`;
  await seedMessage(messageId, "client", "Na verdade quero GG");
  const queued = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId, source: "human_owned_inbound" });
  const processed = await processConversationCommercialObservationJobs({ jobId: queued.jobId, limit: 1 });
  assert.equal(processed.results[0]?.status, "completed");
  assert.equal((await adminDb.collection("chats").doc(chatId).get()).data()?.commerceConversationContext?.selection?.Tamanho, "G");
});

test("lease vencido e recuperado sem dois workers processarem juntos", async () => {
  const messageId = `message_lease_${suffix}`;
  await seedMessage(messageId, "client", "Gostaria de marcar uma reuniao");
  const queued = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId });
  const ref = adminDb.collection("crm_observation_jobs").doc(queued.jobId);
  await ref.set({ status: "processing", leaseToken: "worker-antigo", leaseUntil: new Date(Date.now() - 60_000) }, { merge: true });
  const result = await processConversationCommercialObservationJobs({ jobId: queued.jobId, limit: 1 });
  assert.equal(result.results[0]?.status, "completed");
  assert.equal((await ref.get()).data()?.recoveredLease, true);
});

test("dead letter pode ser reprocessada manualmente e deixa trilha de auditoria", async () => {
  const messageId = `message_dead_${suffix}`;
  await seedMessage(messageId, "client", "Preciso falar com uma pessoa");
  const queued = await enqueueConversationCommercialObservation({ tenantId, chatId, messageId });
  const ref = adminDb.collection("crm_observation_jobs").doc(queued.jobId);
  await ref.set({ status: "dead_letter", attempts: 5, error: "falha simulada" }, { merge: true });
  const reset = await reprocessConversationCommercialObservationJob({ tenantId, jobId: queued.jobId, actorId: "user-a" });
  assert.equal(reset.status, "ready");
  const audits = await adminDb.collection("audit_logs").where("tenantId", "==", tenantId).where("targetId", "==", queued.jobId).get();
  assert.equal(audits.size, 1);
});

test("reconciliacao recupera mensagens sem job e respeita tenant e mensagens de sistema", async () => {
  const missingId = `message_missing_${suffix}`;
  const systemId = `message_system_${suffix}`;
  const foreignId = `message_foreign_${suffix}`;
  await seedMessage(missingId, "client", "Meu orcamento e de cinco mil reais");
  await seedMessage(systemId, "system", "Conversa criada");
  await adminDb.collection("messages").doc(foreignId).set({ tenantId: otherTenantId, chatId, leadId, sender: "client", text: "Outro tenant" });
  const result = await reconcileTenantConversationCommercialObservations(tenantId, 100);
  assert.ok(result.createdJobs >= 1);
  assert.equal((await adminDb.collection("crm_observation_jobs").doc(crmObservationJobId(tenantId, missingId)).get()).exists, true);
  assert.equal((await adminDb.collection("crm_observation_jobs").doc(crmObservationJobId(tenantId, systemId)).get()).exists, false);
  assert.equal((await adminDb.collection("crm_observation_jobs").doc(crmObservationJobId(otherTenantId, foreignId)).get()).exists, false);
});

test("pré-venda grava qualificação por mensagem e mantém orçamento diante do preço do vendedor", async () => {
  const buyerLead = `lead_pre_vendas_${suffix}`;
  const buyerChat = `chat_pre_vendas_${suffix}`;
  await Promise.all([
    adminDb.collection("leads").doc(buyerLead).set({ tenantId, nome: "Cliente fictício", pipelineStage: "captado" }),
    adminDb.collection("chats").doc(buyerChat).set({ tenantId, leadId: buyerLead, channel: "whatsapp" }),
  ]);

  const turns = [
    { key: "servico_interesse", message: "Quero contratar manutenção do ar condicionado", value: "manutenção do ar condicionado" },
    { key: "necessidade", message: "Meu problema é perder pedidos depois das 18h", value: "perder pedidos depois das 18h" },
    { key: "orcamento", message: "Pode seguir. Tenho uma equipe de 4 atendentes. Meu orçamento é de até R$ 8 mil.", value: "8 mil" },
    { key: "prazo", message: "Preciso começar até sexta-feira", value: "até sexta-feira" },
  ];
  for (const turn of turns) {
    const messageId = `message_pre_vendas_${turn.key}_${suffix}`;
    await seedMessage(messageId, "client", turn.message, { chatId: buyerChat, leadId: buyerLead });
    const queued = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId, source: "inbound_message" });
    assert.equal((await processConversationCommercialObservationJobs({ jobId: queued.jobId })).results[0]?.status, "completed");
    if (turn.key === "orcamento") {
      const buyer = (await adminDb.collection("leads").doc(buyerLead).get()).data()!;
      assert.equal(buyer.aiConversationObservation.reason, "fatos_comerciais_identificados");
      assert.notEqual(buyer.pipelineStage, "proposta");
    }
  }

  const quote = `message_pre_vendas_quote_${suffix}`;
  await seedMessage(quote, "agent", "O valor da proposta é R$ 4.200", { chatId: buyerChat, leadId: buyerLead, aiGenerated: true });
  const queued = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId: quote, source: "ai_outbound" });
  assert.equal((await processConversationCommercialObservationJobs({ jobId: queued.jobId })).results[0]?.status, "completed");
  const buyer = (await adminDb.collection("leads").doc(buyerLead).get()).data()!;
  for (const turn of turns) {
    assert.equal(buyer.customFields?.[turn.key], turn.value);
    assert.equal(buyer.aiFieldEvidence?.[`custom.${turn.key}`]?.messageId, `message_pre_vendas_${turn.key}_${suffix}`);
  }
  assert.notEqual(buyer.pipelineStage, "ganho");

  const proposalId = `message_pre_vendas_explicit_proposal_${suffix}`;
  await seedMessage(proposalId, "client", "Gostaria de receber uma proposta para esse serviço.", { chatId: buyerChat, leadId: buyerLead });
  const proposalJob = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId: proposalId, source: "inbound_message" });
  assert.equal((await processConversationCommercialObservationJobs({ jobId: proposalJob.jobId })).results[0]?.status, "completed");
  assert.equal((await adminDb.collection("leads").doc(buyerLead).get()).data()?.aiConversationObservation.reason, "cliente_sinalizou_interesse_em_proposta");
});

test("a fala do comprador registra a pausa com origem no CRM sem adiantar o funil", async () => {
  const buyer = adminDb.collection("leads").doc(leadId + "_considering");
  const thread = adminDb.collection("chats").doc(chatId + "_considering");
  const source = "message_decision_pause_" + suffix;
  const phrase = "Entendi. Vou avaliar a proposta com calma. Eu te aviso.";
  await Promise.all([
    buyer.set({ tenantId, nome: "Cliente fictício", pipelineStage: "proposta" }),
    thread.set({ tenantId, leadId: buyer.id, channel: "site_chat" }),
  ]);
  await seedMessage(source, "client", phrase, { leadId: buyer.id, chatId: thread.id, channel: "site_chat" });
  const job = await enqueueConversationCommercialObservation({ tenantId, chatId: thread.id, messageId: source, source: "inbound_message" });
  assert.equal((await processConversationCommercialObservationJobs({ jobId: job.jobId })).results[0]?.status, "completed");
  const saved = (await buyer.get()).data()!;
  assert.equal(saved.pipelineStage, "proposta");
  assert.equal(saved.customFields.objecao_principal, phrase);
  assert.equal(saved.aiFieldEvidence["custom.objecao_principal"].messageId, source);
  assert.equal(saved.aiFieldEvidence["custom.objecao_principal"].source, "customer_message");
});

test("a correção e a retirada do orçamento permanecem no CRM mesmo com um job antigo atrasado", async () => {
  const buyerLead = `lead_budget_correction_${suffix}`;
  const buyerChat = `chat_budget_correction_${suffix}`;
  const buyerRef = adminDb.collection("leads").doc(buyerLead);
  await Promise.all([
    buyerRef.set({ tenantId, nome: "Comprador fictício", pipelineStage: "captado", customFields: { budget: "8000" } }),
    adminDb.collection("chats").doc(buyerChat).set({ tenantId, leadId: buyerLead, channel: "whatsapp" }),
  ]);
  const startedAt = Date.now() - 60_000;
  async function queue(key: string, text: string, offset: number) {
    const messageId = `message_budget_${key}_${suffix}`;
    await seedMessage(messageId, "client", text, { chatId: buyerChat, leadId: buyerLead, createdAt: new Date(startedAt + offset) });
    const { jobId } = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId, source: "inbound_message" });
    return { messageId, jobId };
  }
  const delayed = await queue("old", "Meu orçamento é 8 mil.", 0);
  const corrected = await queue("corrected", "Meu orçamento era 8 mil, agora é 5 mil.", 1_000);
  assert.equal((await processConversationCommercialObservationJobs({ jobId: corrected.jobId })).results[0]?.status, "completed");
  assert.equal((await buyerRef.get()).data()?.customFields.orcamento, "5 mil");

  const withdrawn = await queue("withdrawn", "Corrigindo, ainda não defini meu orçamento.", 1_000);
  assert.equal((await processConversationCommercialObservationJobs({ jobId: withdrawn.jobId })).results[0]?.status, "completed");
  assert.equal((await processConversationCommercialObservationJobs({ jobId: delayed.jobId })).results[0]?.status, "completed");
  const final = (await buyerRef.get()).data()!;
  assert.equal(final.customFields.orcamento, "");
  assert.equal(final.customFields.budget, "8000");
  assert.equal(final.aiFieldEvidence["custom.orcamento"].messageId, withdrawn.messageId);
  assert.equal(final.aiFieldEvidence["custom.orcamento"].source, "customer_message");
  assert.ok(final.qualification.missingFields.includes("orcamento"));
  assert.notEqual(final.pipelineStage, "ganho");
});

test("a resposta de orçamento após 75 horas atualiza a ficha sem transformar perguntas e preços em orçamento", async () => {
  const buyerLead = `lead_delayed_budget_${suffix}`;
  const buyerChat = `chat_delayed_budget_${suffix}`;
  const ref = adminDb.collection("leads").doc(buyerLead);
  await Promise.all([
    ref.set({ tenantId, nome: "Comprador fictício", pipelineStage: "captado" }),
    adminDb.collection("chats").doc(buyerChat).set({ tenantId, leadId: buyerLead, channel: "whatsapp" }),
  ]);
  const hour = 3_600_000;
  const start = Date.now() - 76 * hour;
  async function store(key: string, sender: "client" | "agent", text: string, offset: number, deliveryStatus?: string) {
    const messageId = `message_delayed_budget_${key}_${suffix}`;
    await seedMessage(messageId, sender, text, { chatId: buyerChat, leadId: buyerLead,
      createdAt: new Date(start + offset), ...(deliveryStatus ? { deliveryStatus } : {}) });
    return messageId;
  }
  async function observe(messageId: string) {
    const { jobId } = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId, source: "inbound_message" });
    assert.equal((await processConversationCommercialObservationJobs({ jobId })).results[0]?.status, "completed");
  }

  const initial = await store("initial", "client", "Meu orçamento é de R$ 8 mil.", 0);
  await store("failed", "agent", "Qual é o seu orçamento?", 2_000, "failed");
  await observe(await store("unbound", "client", "Até R$ 9 mil", 3_000));
  assert.equal((await ref.get()).get("customFields.orcamento"), "8 mil");

  await store("question", "agent", "Qual é o seu orçamento para este projeto?", 10_000, "read");
  await store("never_received", "agent", "Qual é o telefone da equipe?", 20_000, "failed");
  const correction = await store("correction", "client", "Voltei. Na verdade, até R$ 5 mil.", 75 * hour + 10_000);
  await observe(correction);
  await observe(initial);
  const corrected = await ref.get();
  assert.equal(corrected.get("customFields.orcamento"), "5 mil");
  assert.equal(corrected.data()?.aiFieldEvidence["custom.orcamento"].messageId, correction);

  await store("intervening", "client", "Mudando de assunto, quero conhecer a integração.", 75 * hour + 10_500);
  await observe(await store("without_prompt", "client", "Até R$ 6 mil", 75 * hour + 10_700));
  assert.equal((await ref.get()).get("customFields.orcamento"), "5 mil");

  await store("question_again", "agent", "Qual é o seu orçamento?", 75 * hour + 10_800, "sent");
  await store("uncertain", "agent", "Quanto custa o plano de vocês?", 75 * hour + 10_900, "confirmation_pending");
  await observe(await store("after_uncertain", "client", "Até R$ 7 mil", 75 * hour + 10_950));
  assert.equal((await ref.get()).get("customFields.orcamento"), "5 mil");

  await store("quote", "agent", "Este plano custa R$ 4 mil. Qual seria o melhor horário para a reunião?", 75 * hour + 11_000, "delivered");
  await observe(await store("ambiguous", "client", "Até R$ 4 mil?", 75 * hour + 12_000));
  assert.equal((await ref.get()).get("customFields.orcamento"), "5 mil");

  await store("confirmation", "agent", "Quanto vocês podem investir?", 75 * hour + 13_000, "sent");
  const withdrawal = await store("withdrawal", "client", "Ainda não definimos.", 75 * hour + 14_000);
  await observe(withdrawal);
  const cleared = await ref.get();
  assert.equal(cleared.get("customFields.orcamento"), "");
  assert.equal(cleared.data()?.aiFieldEvidence["custom.orcamento"].messageId, withdrawal);
  assert.ok(cleared.get("qualification.missingFields").includes("orcamento"));
});

test("o e-mail da minuta mantém a origem e preserva o e-mail principal e a revisão humana", async () => {
  const buyerLead = `lead_contract_email_${suffix}`;
  const buyerChat = `chat_contract_email_${suffix}`;
  const ref = adminDb.collection("leads").doc(buyerLead);
  await Promise.all([
    ref.set({ tenantId, nome: "Comprador fictício", email: "principal@qa.invalid", pipelineStage: "captado" }),
    adminDb.collection("chats").doc(buyerChat).set({ tenantId, leadId: buyerLead, channel: "whatsapp" }),
  ]);
  const startedAt = Date.now() - 60_000;
  const step = "Para contratar o Plano Atendimento, informe o e-mail profissional para a equipe preparar a minuta.";
  async function store(key: string, sender: "agent" | "client", text: string, offset: number, deliveryStatus?: string) {
    const messageId = `message_contract_${key}_${suffix}`;
    await seedMessage(messageId, sender, text, { chatId: buyerChat, leadId: buyerLead,
      type: "text", createdAt: new Date(startedAt + offset), ...(deliveryStatus ? { deliveryStatus } : {}) });
    return messageId;
  }
  async function process(messageId: string) {
    const { jobId } = await enqueueConversationCommercialObservation({ tenantId, chatId: buyerChat, messageId, source: "inbound_message" });
    assert.equal((await processConversationCommercialObservationJobs({ jobId })).results[0]?.status, "completed");
  }
  await store("choice_first", "client", "Quero contratar o Plano Atendimento.", 1000);
  await store("prompt_failed", "agent", step, 2000, "failed");
  await process(await store("unbound", "client", "nao-registrar@qa.invalid", 3000));
  assert.equal((await ref.get()).get("customFields.email_para_minuta"), undefined);

  await store("choice", "client", "Quero contratar o Plano Atendimento.", 4000);
  await store("prompt", "agent", step, 5000, "sent");
  const messageId = await store("email", "client", "Meu e-mail profissional é compras@qa.invalid. Consigo pagar com cartão?", 6000);
  await process(messageId);
  const recorded = (await ref.get()).data()!;
  assert.equal(recorded.email, "principal@qa.invalid");
  assert.equal(recorded.customFields.email_para_minuta, "compras@qa.invalid");
  assert.equal(recorded.aiFieldEvidence["custom.email_para_minuta"].messageId, messageId);
  assert.equal(recorded.aiFieldEvidence["custom.email_para_minuta"].source, "customer_message");
  assert.equal(recorded.pipelineStage, "captado");

  await ref.update({ "customFields.email_para_minuta": "revisado@qa.invalid",
    aiFieldEvidence: { ...recorded.aiFieldEvidence, "custom.email_para_minuta": { value: "revisado@qa.invalid", source: "manual" } } });
  await store("choice_again", "client", "Quero contratar o Plano Atendimento.", 7000);
  await store("prompt_again", "agent", step, 8000, "sent");
  await process(await store("new", "client", "outro@qa.invalid", 9000));
  assert.equal((await ref.get()).get("customFields.email_para_minuta"), "revisado@qa.invalid");
});
