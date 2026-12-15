import assert from "node:assert/strict";
import test from "node:test";
import { detectBuyerIntent, readBuyerIntent } from "../lib/buyer-intent.ts";
import { intent } from "./fixtures/buyer-intent.mts";
import { evaluateLeadQualification as qualify } from "../lib/server/crm/qualification.ts";
import { normalizePipelineStages } from "../lib/pipeline.ts";
import { deriveSalesJourney } from "../lib/sales-journey.ts";

const profile = { tenantId: "tenant", nome: "Marina", telefone: "5511999990000", email: "marina@example.test", empresa: "Casa Demo", pipelineStage: "captado",
  customFields: { nicho: "marcenaria", objetivo_principal: "organizar atendimento", orcamento: "735", urgencia: "não preciso contratar agora", decisor: "Sou eu quem aprova", servico_interesse: "Plano Equipe" } };
const stages = normalizePipelineStages([]);
const evaluate = (lead: Record<string, unknown>, nextAction = "aguardar_retorno_cliente") => qualify({ lead, stages,
  relatedChats: [{ status: "open" }], aiSignals: [{ decision: "respond", nextAction, confidence: 0.95 }] });

test("a complete buyer profile does not prove readiness or recommend a proposal", () => {
  const result = evaluate(profile);
  assert.equal(result.score, 100); assert.equal(result.band, "warming"); assert.equal(result.nextAction, "aguardar_retorno_cliente");
  assert.equal(result.recommendedStage, "captado");
  const noIntent = evaluate(profile, "preparar_proposta_comercial");
  assert.notEqual(noIntent.band, "sales_ready"); assert.notEqual(noIntent.recommendedStage, "proposta");
});

test("an explicit comparison overrides a stale high-intent model suggestion", () => {
  const aiBuyerIntent = intent("evaluating", "Estou só comparando e não preciso contratar agora.");
  const result = evaluate({ ...profile, aiBuyerIntent }, "preparar_proposta_comercial");
  assert.equal(result.band, "warming"); assert.equal(result.recommendedStage, "captado"); assert.match(result.label, /comparando/);
  assert.equal(result.nextAction, "ajudar_na_avaliacao");
});

test("explicit proposal, meeting and purchase requests remain actionable even without a complete profile", () => {
  for (const [kind, text, expected] of [["proposal_requested", "Quero receber uma proposta.", "preparar_proposta_comercial"],
    ["meeting_requested", "Vamos marcar uma reunião.", "agendar_proximo_passo"], ["purchase_requested", "Quero contratar o Plano Equipe.", "orientar_contratacao"]] as const) {
    assert.equal(detectBuyerIntent(text)?.kind, kind);
    const result = evaluate({ ...profile, customFields: {}, telefone: "", email: "", aiBuyerIntent: intent(kind, text) }, "qualificar_contexto_minimo");
    assert.equal(result.band, "sales_ready"); assert.equal(result.nextAction, expected);
  }
});

test("feature questions, enthusiasm, negations and hypotheses are not purchase requests", () => {
  for (const text of ["O sistema pode enviar proposta?", "Como faço para agendar uma reunião?", "Se eu quiser comprar, tem desconto?", "Gostei muito!", "Não quero contratar agora.",
    "Se a IA atender primeiro, como um vendedor assume depois?", "A proposta é enviada automaticamente?"]) {
    assert.ok(!["purchase_requested", "proposal_requested", "meeting_requested", "human_requested"].includes(detectBuyerIntent(text)?.kind || ""), text);
  }
  assert.equal(detectBuyerIntent("Sou Marina. Somos cinco vendedores. Estou só comparando e não preciso contratar agora.")?.kind, "evaluating");
  assert.equal(detectBuyerIntent("Estou só comparando. Agora quero contratar o plano.")?.kind, "purchase_requested");
  assert.equal(detectBuyerIntent("Estou só comparando. Quero contratar o plano.")?.kind, "purchase_requested");
});

test("a human request is distinguished from a question about human support", () => {
  assert.equal(detectBuyerIntent("Certo, quero falar com um vendedor para continuar. Pode encaminhar?")?.kind, "human_requested");
  assert.equal(detectBuyerIntent("Como funciona quando um vendedor assume?")?.kind, undefined);
  assert.equal(evaluate({ ...profile, aiBuyerIntent: intent("human_requested", "Quero falar com um vendedor.") }).band, "handoff");
});

test("pause, callback and refusal preserve the current stage and prevent automatic closing", () => {
  for (const [kind, text] of [["decision_pause", "Vou pensar com calma."], ["callback_requested", "Pode me chamar amanhã às 10h?"], ["declined", "Não quero prosseguir."]] as const) {
    assert.equal(detectBuyerIntent(text)?.kind, kind);
    const lead = { ...profile, aiBuyerIntent: intent(kind, text), aiNextAction: "preparar_proposta_comercial" };
    const result = evaluate(lead, "preparar_proposta_comercial");
    assert.notEqual(result.band, "sales_ready"); assert.equal(result.recommendedStage, "captado");
    const journey = deriveSalesJourney({ lead, now: new Date(300_000_000), chats: [{ lastAgentMessageAt: 110_000_000 }] });
    assert.equal(journey.dueAt, null); assert.ok(["wait_for_reply", "move_to_nurture"].includes(journey.action));
  }
});

test("a pending real question still receives a reply while the buyer evaluates", () => {
  const result = deriveSalesJourney({ lead: { ...profile, aiBuyerIntent: intent("decision_pause", "Vou pensar com calma.") },
    chats: [{ lastClientMessageAt: "2026-12-15T10:00:00Z", lastAgentMessageAt: "2026-12-15T09:00:00Z" }] });
  assert.equal(result.action, "reply_now");
});

test("malformed or mislabelled intent metadata cannot authorize a closing recommendation", () => {
  const proof = intent("purchase_requested", "Quero comprar o plano.");
  for (const change of [{ schemaVersion: 2 }, { source: "agent" }, { messageVersion: "100:99999999999999" }, { excerpt: "Olá, tudo bem?" },
    { tenantId: "other" }, { messageId: "path/other" }, { contactId: "contact", contactGeneration: null }]) {
    assert.equal(readBuyerIntent({ ...profile, aiBuyerIntent: { ...proof, ...change } }), null);
  }
});

test("terminal results remain terminal even if the buyer requests a later commercial step", () => {
  assert.equal(evaluate({ ...profile, pipelineStage: "ganho", aiBuyerIntent: intent("proposal_requested", "Quero uma proposta.") }).recommendedStage, "ganho");
});
