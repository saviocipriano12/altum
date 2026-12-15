import assert from "node:assert/strict";
import test from "node:test";
import { deriveDeterministicConversationFields } from "../lib/server/ai/deterministic-field-extraction.ts";
import { extractBusinessFields, mergeExtractedFieldsForCrm } from "../lib/server/ai/agent.ts";

test("agent records an explicitly stated city without treating return timing or channel names as locations", () => {
  const config = { playbookOffers: [], mandatoryQuestions: [] } as Parameters<typeof extractBusinessFields>[1];
  for (const text of ["Voltei depois de dois dias.", "Uso Chrome no Android.", "Somos cinco vendedores em aparelhos separados.", "Quero falar de orçamento.", "Moro em Belo Horizonte?"]) {
    assert.equal(extractBusinessFields(text, config)?.city, undefined, text);
  }
  assert.equal(extractBusinessFields("Moro em Belo Horizonte.", config)?.city, "Belo Horizonte");
  assert.equal(extractBusinessFields("Nossa empresa fica em São Paulo.", config)?.city, "São Paulo");
});

test("agent heuristic rejects unrelated numbers and a buyer correction beats stale model budget", () => {
  const config = { playbookOffers: [], mandatoryQuestions: ["orçamento"] } as Parameters<typeof extractBusinessFields>[1];
  for (const text of ["Meu telefone é 31999998888", "Tenho 250 funcionários", "Vocês cobram R$ 4.200?", "Posso pagar 4x", "Posso pagar 50% na entrada"]) {
    assert.equal(extractBusinessFields(text, config)?.budgetBand, undefined, text);
  }
  const corrected = extractBusinessFields("Meu orçamento era 8 mil, agora é 5 mil.", config);
  assert.equal(mergeExtractedFieldsForCrm(corrected, { budget: "8 mil" })?.budgetBand, "5 mil");
  const withdrawn = extractBusinessFields("Ainda não defini meu orçamento.", config);
  assert.equal(withdrawn?.budgetBand, "");
  assert.equal(mergeExtractedFieldsForCrm(withdrawn, { budget: "8 mil", serviceInterest: "CRM" })?.budgetBand, undefined);
  const prompt = { sender: "agent" as const, text: "Quanto vocês podem investir?", deliveryStatus: "read" };
  const lateReply = extractBusinessFields("Voltei. Na verdade, até R$ 5.400,50.", config, prompt);
  assert.equal(mergeExtractedFieldsForCrm(lateReply, { budget: "8 mil" })?.budgetBand, "5.400,50");
  assert.equal(extractBusinessFields("Até R$ 5.400,50.", config, { ...prompt, deliveryStatus: "failed" })?.budgetBand, undefined);
  const uncertain = extractBusinessFields("Até R$ 5.400,50.", config, { ...prompt, deliveryStatus: "confirmation_pending" });
  assert.deepEqual(mergeExtractedFieldsForCrm(uncertain, { budget: "5.400,50", serviceInterest: "CRM" }, false), { serviceInterest: "CRM" });
  assert.equal(mergeExtractedFieldsForCrm(corrected, { budget: "8 mil" }, false)?.budgetBand, "5 mil");
});

test("extrai negocio, objetivo e canais sem depender do modelo", () => {
  assert.deepEqual(
    deriveDeterministicConversationFields("Sou uma clínica e quero organizar atendimento e vendas pelo WhatsApp e Instagram"),
    {
      businessType: "clinica",
      primaryGoal: "organizar a operacao comercial",
      currentChannels: "whatsapp, instagram",
    }
  );
});

test("o campo deterministico cobre oportunidade comercial expressa", () => {
  const fields = deriveDeterministicConversationFields("Tenho uma agência pequena e quero gerar mais oportunidades");
  assert.equal(fields.businessType, "agencia");
  assert.equal(fields.primaryGoal, "gerar mais leads qualificados");
});
