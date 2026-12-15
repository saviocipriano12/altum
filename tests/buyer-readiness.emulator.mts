import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

Object.assign(process.env, { FIREBASE_PROJECT_ID: "demo-altum-qa-lab", GCLOUD_PROJECT: "demo-altum-qa-lab", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-altum-qa-lab",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", FIREBASE_SERVICE_ACCOUNT_KEY: "", FIREBASE_CLIENT_EMAIL: "",
  FIREBASE_PRIVATE_KEY: "", GOOGLE_APPLICATION_CREDENTIALS: "", OPENAI_API_KEY: "", ALTUM_CRM_SEMANTIC_ENABLED: "0" });
const { adminDb } = await import("../app/lib/server/firebase-admin.ts");
const { observeConversationCommercialState: observe } = await import("../lib/server/crm/conversation-intelligence.ts");
const { readLeadCommercialSummary: summarize } = await import("../lib/server/crm/operations.ts");
const { leadWithCurrentBuyerIntent: currentIntent } = await import("../lib/server/crm/buyer-intent.ts");
const { withBuyerReadinessPresentation } = await import("../lib/server/crm/buyer-intent.ts");
const tenantId = `qa_buyer_intent_${Date.now()}_${randomUUID().slice(0, 6)}`;
const transport = globalThis.fetch;
globalThis.fetch = (url, options) => {
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url instanceof Request ? url.url : String(url)).hostname), "External requests are disabled");
  return transport(url, options);
};
after(async () => {
  globalThis.fetch = transport;
  for (const collection of ["tenant_settings", "tenants", "tenant_entitlements", "leads", "chats", "messages", "lead_tasks", "ai_logs", "crm_conversation_observations", "jobs",
    "crm_observation_jobs", "crm_projection_effects", "ai_execution_authorities", "ai_conversation_turns", "operational_alerts"]) {
    for (const doc of (await adminDb.collection(collection).where("tenantId", "==", tenantId).get()).docs) await adminDb.recursiveDelete(doc.ref);
  }
  await adminDb.terminate();
});
let sequence = 0;
async function fixture() {
  const prefix = `${tenantId}_${++sequence}`, lead = adminDb.collection("leads").doc(`${prefix}_lead`), chat = adminDb.collection("chats").doc(`${prefix}_chat`);
  await adminDb.collection("tenants").doc(tenantId).set({ tenantId, status: "active", billingStatus: "active" });
  await adminDb.collection("tenant_settings").doc(tenantId).set({ tenantId, timezone: "America/Sao_Paulo", ai: { enabled: true, responsePaused: true } });
  await adminDb.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: { crm: true, ai: true, inbox: true } });
  await lead.set({ tenantId, nome: "Marina fictícia", telefone: "5511999990000", email: "marina@example.test", empresa: "Casa Demo", pipelineStage: "captado", stage: "captado",
    customFields: { nicho: "marcenaria", objetivo_principal: "organizar atendimento", orcamento: "735", urgencia: "não preciso contratar agora", decisor: "Sou eu quem aprova", servico_interesse: "Plano Equipe" } });
  await chat.set({ tenantId, leadId: lead.id, channel: "site_chat", status: "open" });
  let tick = Date.now();
  const say = async (text: string, sender = "client") => {
    const message = adminDb.collection("messages").doc(), at = new Date(tick += 1000);
    await message.set({ tenantId, leadId: lead.id, chatId: chat.id, sender, type: "text", text, createdAt: at, status: "sent" });
    await chat.update({ lastMessageTime: at, ...(sender === "client" ? { lastClientMessageAt: at } : { lastAgentMessageAt: at }) });
    const result = await observe({ tenantId, chatId: chat.id, messageId: message.id });
    assert.equal(result.observed, true);
    return message;
  };
  return { lead, chat, say };
}

test("a full profile stays in evaluation across useful questions and only a buyer request advances it", async () => {
  const f = await fixture();
  await f.say("Estou só comparando e não preciso contratar agora.");
  await f.say("Meu objetivo é organizar o atendimento. Meu orçamento é R$ 735 por mês.");
  let row = (await f.lead.get()).data()!;
  assert.equal(row.qualification.score, 100); assert.equal(row.qualification.band, "warming");
  assert.equal(row.pipelineStage, "captado"); assert.equal(row.handoff.status, "monitoring"); assert.equal(row.aiBuyerIntent.kind, "evaluating");
  const tasks = await adminDb.collection("lead_tasks").where("tenantId", "==", tenantId).where("leadId", "==", f.lead.id).get();
  assert.ok(tasks.docs.every(doc => !["alerta_humano", "proposta"].includes(doc.get("type"))));
  await f.say("Quero receber uma proposta.");
  row = (await f.lead.get()).data()!;
  assert.equal(row.aiBuyerIntent.kind, "proposal_requested"); assert.equal(row.qualification.band, "sales_ready");
  assert.equal(row.pipelineStage, "proposta"); assert.equal(row.handoff.status, "ready");
});

test("a pause survives a normal question and an outbound answer without creating a generic return", async () => {
  const f = await fixture(), pause = await f.say("Vou pensar com calma.");
  await f.say("O sistema tem notas internas?");
  await f.say("Sim, as notas ficam na conversa.", "agent");
  const row = (await f.lead.get()).data()!;
  assert.equal(row.aiBuyerIntent.messageId, pause.id); assert.equal(row.aiBuyerIntent.kind, "decision_pause");
  assert.equal(row.qualification.nextAction, "aguardar_retorno_cliente"); assert.equal(row.commercialState.salesJourney.action, "wait_for_reply");
  assert.equal(row.commercialState.salesJourney.dueAt, null); assert.equal(row.pipelineStage, "captado");
});

for (const operation of ["edit", "delete"] as const) test(`a ${operation} of the proof cannot retain a ready projection`, async () => {
  const f = await fixture(), source = await f.say("Quero contratar o plano.");
  const original = (await f.lead.get()).data()!;
  assert.equal(original.qualification.band, "sales_ready");
  if (operation === "edit") await source.update({ text: "Gostei das informações." }); else await source.delete();
  const summary = await summarize({ tenantId, leadId: f.lead.id, lead: (await f.lead.get()).data()! });
  assert.notEqual(summary.qualification.band, "sales_ready"); assert.equal(summary.qualification.buyerIntent, null);
  const presentation = withBuyerReadinessPresentation(await currentIntent(tenantId, f.lead.id, (await f.lead.get()).data()!));
  assert.notEqual((presentation.qualification as Record<string, unknown>).band, "sales_ready", "List/board must not reuse the obsolete cached qualification");
  await f.say("O sistema tem etiquetas?");
  assert.equal((await f.lead.get()).get("aiBuyerIntent"), undefined);
});

test("a copied intent cannot qualify another tenant or opportunity", async () => {
  const f = await fixture(); await f.say("Vamos marcar uma reunião.");
  const row = (await f.lead.get()).data()!;
  assert.equal((await currentIntent("other", f.lead.id, row)).aiBuyerIntent, null);
  assert.equal((await currentIntent(tenantId, "other_lead", row)).aiBuyerIntent, null);
  await f.chat.update({ leadId: "another_lead" });
  assert.equal((await currentIntent(tenantId, f.lead.id, row)).aiBuyerIntent, null);
});

test("a genuine operational escalation still reaches the team without requiring buying intent", async () => {
  const { buildLeadHandoffContext } = await import("../lib/server/crm/handoff.ts");
  const f = await fixture();
  await f.say("Estou só comparando.");
  const lead = (await f.lead.get()).data()!;
  const context = await buildLeadHandoffContext({ tenantId, leadId: f.lead.id, lead,
    qualification: { band: "warming", score: 100, aiSignal: { decision: "handoff", nextAction: null, confidence: 0.9 } } });
  assert.equal(context.status, "ready");
  assert.equal(context.reasonCode, "ai_requested_handoff");
});
