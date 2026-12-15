import assert from "node:assert/strict";
import test from "node:test";
import { verifyPublishedCatalogReplyPrice, type PublishedCatalogFact } from "../lib/server/ai/published-catalog-price.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";

const inboundText = "Somos cinco vendedores em aparelhos separados e perdemos mensagens sem responsável. Meu limite é R$ 735 por mês. Estou só comparando.";
const plan: PublishedCatalogFact = { id: "plan", type: "catalog", productName: "Plano Equipe", priceFrom: 490, priceTo: 490, currency: "BRL",
  availability: "active", availabilityConfigured: true, content: "Plano Equipe por R$ 490 mensais para até seis vendedores." };
const verify = (replyText: string, facts: readonly PublishedCatalogFact[] = [plan], extra = {}) =>
  verifyPublishedCatalogReplyPrice({ inboundText, replyText, facts, complete: true, ...extra });

test("a reply can cite the exact named published offer even when it was not selected for the prompt", () => {
  const draftText = "Entendi que vocês perdem mensagens. Nosso Plano Equipe por R$ 490 mensais atende até seis vendedores, com filas de WhatsApp e histórico.";
  const proof = verify(draftText);
  assert.deepEqual(proof, { verified: true, sourceIds: ["plan"] });
  assert.equal(composeAiResponse({ inboundText, draftText, verifiedPrice: proof.verified, publishedPriceReply: proof.verified }).text, draftText);
});

test("a real conversation can acknowledge the buyer budget and quote a named offer in a relative clause", () => {
  const draftText = "Oi Marina, entendi que vocês são cinco vendedores e querem evitar perder mensagens, com um orçamento de até R$ 735 por mês. Nosso Plano Equipe, que custa R$ 490 mensais para até seis vendedores, pode ajudar a organizar o atendimento com filas de WhatsApp e histórico para cada vendedor. Se quiser, posso te explicar melhor como funciona para quando decidir avançar.";
  const proof = verify(draftText);
  assert.equal(proof.verified, true);
  assert.equal(composeAiResponse({ inboundText, draftText, verifiedPrice: proof.verified, publishedPriceReply: proof.verified }).text, draftText);
  assert.equal(verify(draftText.replace("R$ 490", "R$ 590")).verified, false);
  assert.equal(verify(draftText.replace("R$ 735", "R$ 700")).verified, false);
  assert.equal(verify("O Plano Equipe, que inclui um telefone que custa R$ 490 mensais, ajuda nas vendas.").verified, false);
});

test("a source price does not authorize another amount, another product or a different billing period", () => {
  for (const reply of ["O Plano Equipe custa R$ 590 mensais.", "O iPhone custa R$ 490.", "O Plano Equipe inclui um iPhone que custa R$ 490.",
    "O Plano Equipe custa R$ 490 anuais.", "O Plano Equipe custa US$ 490 mensais.", "O Plano Equipe custa R$ 490 e tem um adicional de R$ 100."]) {
    assert.equal(verify(reply).verified, false, reply);
  }
  assert.equal(verify("O Plano Equipe custa R$ 490.", [plan], { inboundText: "Quanto custa por ano?" }).verified, false);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [{ ...plan, currency: "USD" }]).verified, false);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [{ ...plan, content: "Preço do Plano Equipe: R$ 490." }]).verified, false);
});

test("inactive, unconfigured, unavailable and conflicting catalog records cannot supply proof", () => {
  for (const changed of [{ availability: "paused" }, { availabilityConfigured: false }, { useInAi: false }, { inventoryQuantity: 0 },
    { priceFrom: -1, priceTo: -1 }, { priceTo: Infinity }]) {
    assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [{ ...plan, ...changed }]).verified, false, JSON.stringify(changed));
  }
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [plan, { ...plan, id: "conflict", priceFrom: 590, priceTo: 590 }]).verified, false);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [plan, { ...plan, id: "old", availability: "paused", priceFrom: 390, priceTo: 390 }]).verified, true);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [plan], { complete: false }).verified, false);
});

test("minimum and maximum amounts retain their published range wording", () => {
  const range = { ...plan, priceFrom: 490, priceTo: 900, content: "Plano Equipe de R$ 490 a R$ 900 mensais." };
  for (const text of ["O Plano Equipe vai de R$ 490 a R$ 900 mensais.", "O Plano Equipe fica a partir de R$ 490 mensais.", "O Plano Equipe é de até R$ 900 mensais."]) {
    assert.equal(verify(text, [range]).verified, true, text);
  }
  for (const text of ["O Plano Equipe custa R$ 490 mensais.", "O Plano Equipe custa R$ 900 mensais.", "O Plano Equipe vai de R$ 900 por R$ 490 mensais."]) {
    assert.equal(verify(text, [range]).verified, false, text);
  }
  assert.equal(verify("O Plano Equipe fica a partir de R$ 490 mensais.", [{ ...range, priceTo: null }]).verified, true);
});

test("each offer in a comparison must carry its own correct price", () => {
  const complete = { ...plan, id: "complete", productName: "Plano Completo", priceFrom: 990, priceTo: 990, content: "Plano Completo por R$ 990 mensais." };
  const offers = [plan, complete];
  assert.equal(verify("O Plano Equipe custa R$ 490 e o Plano Completo custa R$ 990 mensais.", offers).verified, true);
  assert.equal(verify("O Plano Equipe custa R$ 990 e o Plano Completo custa R$ 490 mensais.", offers).verified, false);
  assert.equal(verify("O Plano Equipe e o Plano Completo custam R$ 490 mensais.", offers).verified, false);
  const pro = { ...complete, productName: "Plano Equipe Pro", content: "Plano Equipe Pro por R$ 990 mensais." };
  assert.equal(verify("O Plano Equipe Pro custa R$ 990 mensais.", [plan, pro]).verified, true);
});

test("an observed buyer budget is separate from an offer price in the same reply", () => {
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais e cabe no seu orçamento de R$ 735 por mês.").verified, true);
  assert.equal(verify("Seu orçamento de R$ 735 cobre o Plano Equipe por R$ 735 mensais.").verified, false);
  assert.equal(verify("Seu orçamento informado é de R$ 735 por mês. O Plano Equipe custa R$ 490 mensais.").verified, true);
});

test("a published fixed-price declaration can be verified without a catalog entry", () => {
  const policy = { id: "policy", type: "policy", content: "O Plano Equipe custa R$ 490 por mês." };
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [policy]).verified, true);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [{ ...policy, content: "Será que o Plano Equipe custa R$ 490 por mês?" }]).verified, false);
  assert.equal(verify("O Plano Equipe custa R$ 490 mensais.", [plan, { ...policy, content: "O Plano Equipe custa R$ 590 por mês." }]).verified, false);
});
