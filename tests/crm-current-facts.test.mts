import assert from "node:assert/strict";
import test from "node:test";
import { commercialFieldDefinitions, currentCommercialField, type CommercialField } from "../lib/crm-current-facts.ts";
import { commercialEvidenceFacts } from "../lib/crm-field-evidence.ts";

test("every current field overrides all memory fallbacks, including deliberate empty and null", () => {
  for (const field of Object.keys(commercialFieldDefinitions) as CommercialField[]) {
    const key = commercialFieldDefinitions[field].custom;
    for (const value of ["Valor conferido", "", null, 0]) {
      const result = currentCommercialField({ customFields: { [key]: value }, aiMemory: { [field]: "Memória antiga" } }, field, ["Outro alias"]);
      assert.deepEqual(result, { value: value === null ? "" : String(value), authoritative: true }, `${field}: ${value}`);
    }
  }
});
test("unmigrated records retain a compatibility fallback", () => {
  assert.equal(currentCommercialField({ aiMemory: { budgetBand: "3000 reais" } }, "budgetBand").value, "3000 reais");
  assert.equal(currentCommercialField({ customFields: { budget: 1500 } }, "budgetBand").value, "1500");
  assert.equal(currentCommercialField({ aiFieldEvidence: { budgetBand: { value: "2000 reais" } } }, "budgetBand").value, "2000 reais");
});
test("manual proof fences a missing CRM projection even after automatic updates are released", () => {
  const lead = { aiMemory: { budgetBand: "9000 reais" }, aiFieldEvidence: { "custom.orcamento": { source: "manual", value: "", automaticUpdates: true } } };
  assert.deepEqual(currentCommercialField(lead, "budgetBand"), { value: "", authoritative: true });
});
test("UI cannot revive an old quote after empty, null or numeric zero edits", () => {
  for (const value of ["", null, 0]) {
    const facts = commercialEvidenceFacts({ customFields: { orcamento: value }, aiFieldEvidence: {
      budgetBand: { value: "9000 reais", excerpt: "Tenho 9000 reais" },
      "custom.orcamento": { value: "9000 reais", excerpt: "Tenho 9000 reais", source: "customer_message" },
    } });
    if (value === 0) { assert.equal(facts[0].value, "0"); assert.equal(facts[0].excerpt, ""); }
    else assert.deepEqual(facts, []);
  }
});
test("an objective or an active topic cannot silently become a purchase interest", () => {
  assert.deepEqual(commercialEvidenceFacts({ aiFieldEvidence: { primaryGoal: { value: "Melhorar atendimento" }, activeTopic: { value: "Suporte" } } }), []);
});

test("a confirmed need, deadline and manual objection appear without promoting derived goals", () => {
  const facts = commercialEvidenceFacts({
    customFields: {
      necessidade: "Organizar respostas do WhatsApp",
      prazo: "Até terça-feira",
      objetivo_principal: "Ampliar a empresa",
      objecao_principal: "Aprovação do financeiro",
    },
    aiFieldEvidence: {
      "custom.necessidade": {
        value: "Organizar respostas do WhatsApp",
        source: "customer_message", chatId: "chat-demo", messageId: "msg-demo",
        excerpt: "Quero organizar as respostas do WhatsApp.",
      },
      "custom.objetivo_principal": { value: "Ampliar a empresa", source: "agent_extracted" },
      "custom.objecao_principal": { value: "Aprovação do financeiro", source: "manual" },
    },
  });
  assert.deepEqual(facts.map(fact => [fact.label, fact.value]), [
    ["Necessidade", "Organizar respostas do WhatsApp"],
    ["Prazo", "Até terça-feira"],
    ["Objeção", "Aprovação do financeiro"],
  ]);
  assert.match(facts[0].conversationHref!, /messageId=msg-demo/);
  assert.equal(facts[1].conversationHref, undefined);
  assert.equal(facts[2].sourceLabel, "Registrado pela equipe");
});
