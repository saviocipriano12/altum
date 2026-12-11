import assert from "node:assert/strict";
import test from "node:test";
import { extractObservedCommercialFacts as facts, isStandaloneBuyerBudget } from "../lib/server/crm/conversation-facts.ts";
import { normalizePipelineStages, validateCustomizedPipelineStages } from "../lib/pipeline.ts";
import { parseEvolutionInbound } from "../lib/server/messaging/evolution-webhook.ts";
import { readGatewayWhatsAppGroup } from "../lib/server/messaging/whatsapp-group.ts";

test("buyer budget is explicit, never a telephone, year or quoted seller price", () => {
  for (const text of ["Meu telefone é 11999998888", "Estamos no ano 2026", "Tenho 250 funcionários", "O vendedor cobrou R$ 5000", "Qual o orçamento de 5000?", "Se eu posso investir 5000", "Não posso investir 5000"]) assert.equal(facts(text).budgetBand, undefined, text);
  assert.equal(facts("Meu orçamento é R$ 5.000 reais").budgetBand, "5.000 reais");
  assert.equal(facts("Posso investir até 8 mil").budgetBand, "8 mil");
  assert.equal(facts("Tenho até R$ 8 mil e quero começar no próximo mês.").budgetBand, "8 mil");
  assert.equal(facts("Tenho até R$ 8 mil em dívidas e quero começar no próximo mês.").budgetBand, undefined);
  assert.equal(facts("Meu orçamento é de até R$ 8 mil.").budgetBand, "8 mil");
  assert.equal(facts("Meu orçamento é de até R$ 5.000,50. Qual é o preço do plano?").budgetBand, "5.000,50");
  assert.equal(facts("Posso pagar 4 parcelas").budgetBand, undefined);
  assert.equal(facts("O meu orçamento era 8 mil, agora é 5 mil.").budgetBand, "5 mil");
  assert.equal(facts("Meu orçamento é 8 mil. Corrigindo, posso investir até R$ 5.000,50.").budgetBand, "5.000,50");
  assert.equal(facts("Meu orçamento é 8 mil. Corrigindo, ainda não defini meu orçamento.").budgetBand, "");
  assert.equal(facts("Não posso investir 5 mil. Posso gastar até 3 mil.").budgetBand, "3 mil");
  assert.equal(facts("Meu orçamento era 8 mil, agora é 5 mil. Qual é o preço do plano?").budgetBand, "5 mil");
  assert.equal(facts("Ainda não defini meu orçamento. Qual é o preço do plano?").budgetBand, "");
  assert.equal(facts("Meu orçamento é R$ 5.000,50? Só quero entender como funciona.").budgetBand, undefined);
});

test("spoken reais can be recorded and corrected as an explicit buyer budget", () => {
  assert.equal(facts("Meu orçamento é de três mil reais. Preciso implantar o atendimento até sexta-feira.").budgetBand, "3000 reais");
  assert.equal(facts("Só posso investir até mil e quinhentos reais.").budgetBand, "1500 reais");
  assert.equal(facts("Nosso orçamento era dois mil reais, agora é mil e duzentos reais.").budgetBand, "1200 reais");
  assert.equal(facts("Meu orçamento é duzentos e quarenta e três reais.").budgetBand, "243 reais");
  assert.equal(facts("Meu orçamento é zero reais.").budgetBand, "0 reais");
  assert.equal(isStandaloneBuyerBudget("Meu orçamento é de três mil reais."), true);
  for (const text of ["Se eu posso investir três mil reais", "Não posso investir três mil reais",
    "Posso investir três mil reais?", "Nosso fornecedor cobrou três mil reais", "Posso comprar três mil unidades"]) {
    assert.equal(facts(text).budgetBand, undefined, text);
  }
});

test("CRM keeps specific facts without mentioned-in-conversation placeholders", () => {
  assert.equal(facts("Minha cidade é São Paulo").city, "São Paulo");
  assert.equal(facts("Quero uma proposta para minha empresa em Recife").city, "Recife");
  assert.equal(facts("Preciso de ajuda para minha empresa").city, undefined);
  assert.equal(facts("Meu objetivo é reduzir o tempo de atendimento").primaryGoal, "reduzir o tempo de atendimento");
  assert.equal(facts("Quero contratar manutenção do ar condicionado").serviceInterest, "manutenção do ar condicionado");
  assert.equal(facts("Meu problema é perder pedidos depois das 18h").need, "perder pedidos depois das 18h");
  assert.equal(facts("Meu problema é perder pedidos depois das 18h. Como funciona o plano?").need, "perder pedidos depois das 18h");
  assert.equal(facts("Preciso começar até sexta-feira").deadline, "até sexta-feira");
  assert.equal(facts("Nossa equipe de 4 vendedores").teamSize, "4 vendedores");
  assert.equal(facts("Nossos quatro atendentes demoram no WhatsApp.").teamSize, "4 atendentes");
  assert.equal(facts("Não temos quatro atendentes.").teamSize, undefined);
  assert.equal(facts("Não sou o dono").decisionMaker, undefined);
  assert.equal(facts("Não moro em Recife").city, undefined);
  assert.equal(facts("Não achei caro").dominantObjection, undefined);
  assert.deepEqual(facts("Qual sua cidade e orçamento?"), {});
});

test("custom funnel rejects duplicates and invalid input before fallback can erase it", () => {
  const stages = ["Recepção", "Visita técnica", "Contrato"].map((label, position) => ({ id: `custom_${position}`, label, position }));
  assert.equal(validateCustomizedPipelineStages(stages), null);
  assert.deepEqual(normalizePipelineStages(stages).map((stage) => stage.label), stages.map((stage) => stage.label));
  assert.ok(validateCustomizedPipelineStages(stages.slice(0, 2)));
  assert.ok(validateCustomizedPipelineStages([{ id: "novo", label: "A" }, { id: "captado", label: "B" }, { id: "ganho", label: "C" }]));
  assert.ok(validateCustomizedPipelineStages(undefined));
});

test("alternate group identity cannot become the participant's individual CRM identity", () => {
  const parsed = parseEvolutionInbound({ event: "messages.upsert", data: {
    key: { id: "group-alt", remoteJid: "123@lid", remoteJidAlt: "123456@g.us", participant: "5511999999999@s.whatsapp.net" },
    pushName: "Participante", group: { subject: "Equipe Comercial" }, message: { conversation: "Olá" },
  } });
  assert.equal(parsed?.isGroup, true);
  assert.equal(parsed?.from, "123456@g.us");
  assert.equal(parsed?.groupName, "Equipe Comercial");
  const missing = parseEvolutionInbound({ data: { key: { participant: "5511999999999@s.whatsapp.net" }, message: { conversation: "Olá" } } });
  assert.equal(missing, null);
});

test("legacy gateways preserve group identity instead of normalizing it into a lead phone", () => {
  const group = readGatewayWhatsAppGroup({ from: "123456@g.us", groupName: "Clientes", participantJid: "5511999999999@s.whatsapp.net" });
  assert.equal(group.isGroup, true);
  assert.equal(group.groupJid, "123456@g.us");
  assert.equal(group.groupName, "Clientes");
  assert.equal(readGatewayWhatsAppGroup({ from: "5511999999999", to: "123456@g.us" }).groupJid, "123456@g.us");
  const invalid = readGatewayWhatsAppGroup({ isGroup: true, from: "5511999999999" });
  assert.equal(invalid.isGroup, true);
  assert.equal(invalid.groupJid, "");
  assert.equal(readGatewayWhatsAppGroup({ from: "5511999999999" }).isGroup, false);
});
