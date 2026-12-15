import assert from "node:assert/strict";
import test from "node:test";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";
import { readObservedBuyerBudget, verifiedBudgetRecallWithoutAmounts } from "../lib/server/ai/buyer-budget-recall.ts";
import { findBuyerContextRecall } from "../lib/server/ai/buyer-context-recall.ts";

const inboundText = "Voltei depois de dois dias. Lembra quantos vendedores eu tenho, qual plano discutimos e qual orçamento eu falei?";
const draftText = "Você tem 5 vendedores, discutimos o Plano Equipe e seu orçamento informado é de R$ 735 por mês.";
test("a first message's declared budget does not erase a useful response about the customer's need", () => {
  const inboundText = "Somos cinco vendedores e perdemos mensagens sem responsável. Meu limite é R$ 735 por mês. Estou só comparando.";
  const draftText = "Para seus cinco vendedores, podemos organizar as conversas e responsáveis. Vou considerar seu orçamento de R$ 735 por mês.";
  assert.equal(composeAiResponse({ inboundText, draftText }).text, draftText);
  const unsupported = composeAiResponse({ inboundText, draftText: "O plano custa R$ 735 por mês e resolve tudo." });
  assert.doesNotMatch(unsupported.text, /o plano custa/i);
  assert.match(unsupported.text, /orçamento/);
  const withdrawn = composeAiResponse({ inboundText: "Ainda não defini meu orçamento.", draftText, observedBuyerBudget: "735" });
  assert.ok(withdrawn.receipt.blockedReasons.includes("unverified_price"));
  const acknowledgement = "Entendi que vocês precisam organizar o atendimento, com um orçamento de até R$ 735 por mês.";
  assert.equal(composeAiResponse({ inboundText, draftText: acknowledgement }).text, acknowledgement);
  for (const invalid of [acknowledgement.replace("735", "700"), "O Plano Equipe funciona com um orçamento de até R$ 735 por mês."]) {
    assert.equal(verifiedBudgetRecallWithoutAmounts(inboundText, invalid, "735"), invalid);
    assert.notEqual(composeAiResponse({ inboundText, draftText: invalid }).text, invalid);
  }
});
test("combined recall preserves the source-verified buyer budget without granting price authority", () => {
  const result = composeAiResponse({ inboundText, draftText, observedBuyerBudget: "735" });
  assert.equal(result.text, draftText);
  assert.deepEqual(result.receipt.blockedReasons, []);
  for (const input of [
    { draftText, observedBuyerBudget: undefined }, { draftText, observedBuyerBudget: "700" },
    { draftText, observedBuyerBudget: "" },
    { draftText: draftText + " O preço é R$ 735.", observedBuyerBudget: "735" },
    { draftText: draftText + " O plano custa R$ 490.", observedBuyerBudget: "735" },
    { draftText: draftText.replace("R$ 735", "€ 735"), observedBuyerBudget: "735" },
    { draftText: "O Plano Equipe sai por R$ 735.", observedBuyerBudget: "735" },
    { draftText, observedBuyerBudget: "735", inboundText: inboundText + " Qual é o preço do plano?" },
  ]) {
    const blocked = composeAiResponse({ inboundText, ...input });
    assert.ok(blocked.receipt.blockedReasons.includes("unverified_price"), JSON.stringify(input));
  }
});

test("recall proof comes from the last customer statement, respecting a correction or withdrawal", () => {
  const turns = [
    { id: "buyer", sender: "client", text: "Meu limite é R$ 735 por mês." },
    { id: "quote", sender: "agent", text: "O plano custa R$ 490.", deliveryStatus: "sent" },
    { id: "question", sender: "client", text: inboundText },
    { id: "future", sender: "client", text: "Meu orçamento é R$ 999." },
  ] as const;
  assert.equal(readObservedBuyerBudget(turns, "question"), "735");
  const correction = { id: "correction", sender: "client" as const, text: "Corrigindo. Meu orçamento era 735, agora é 700." };
  assert.equal(readObservedBuyerBudget([...turns.slice(0, 2), correction, turns[2]], "question"), "700");
  assert.equal(readObservedBuyerBudget([...turns.slice(0, 2), { ...correction, text: "Ainda não defini meu orçamento." }, turns[2]], "question"), "");
  assert.equal(readObservedBuyerBudget(turns.slice(1), "question"), undefined);
});

test("combined recall keeps the buyer's five sellers separate from a six-user plan", () => {
  const turns = [
    { id: "buyer", sender: "client", text: "Somos cinco vendedores. Meu limite é R$ 735 por mês." },
    { id: "plan", sender: "agent", text: "Recomendei o Plano Equipe para até seis vendedores.", deliveryStatus: "sent" },
    { id: "current", sender: "client", text: inboundText },
  ] as const;
  const reply = findBuyerContextRecall(inboundText, turns, "current");
  assert.equal(reply?.text, "Você informou uma equipe de 5 vendedores. Conversamos sobre o Plano Equipe. Seu orçamento informado é de R$ 735.");
  assert.equal(composeAiResponse({ inboundText, draftText: reply!.text, observedBuyerBudget: "735" }).text, reply!.text);
  const ambiguous = { ...turns[1], text: "Temos o Plano Equipe e o Plano Completo." };
  assert.match(findBuyerContextRecall(inboundText, [turns[0], ambiguous, turns[2]], "current")!.text, /Não encontrei um único plano/);
  const pending = { ...turns[1], deliveryStatus: "confirmation_pending" };
  assert.match(findBuyerContextRecall(inboundText, [turns[0], pending, turns[2]], "current")!.text, /Não encontrei um único plano/);
  const unknown = findBuyerContextRecall(inboundText, [turns[1], turns[2]], "current")!.text;
  assert.doesNotMatch(unknown, /735|6 vendedores|5 vendedores/);
  assert.match(unknown, /Não encontrei o tamanho/);
  assert.equal(findBuyerContextRecall(inboundText + " Quanto custa o plano?", turns, "current"), null);
});
