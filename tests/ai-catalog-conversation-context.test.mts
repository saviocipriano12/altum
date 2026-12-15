import test from "node:test";
import assert from "node:assert/strict";
import { singleCatalogOfferId, referencesExplicitCatalogOffer, isGenericCatalogPriceRequest } from "../lib/ai-catalog-conversation-context.ts";
const offer = { id: "plan-team", type: "catalog", productName: "Plano Equipe", availability: "active", availabilityConfigured: true, useInAi: true };
test("single-offer context requires a complete catalog and a known available named offer", () => {
  assert.equal(singleCatalogOfferId([offer, { id: "faq", type: "faq" }], true), offer.id);
  for (const docs of [[], [offer, { ...offer, id: "another", productName: "Outro plano" }], [{ ...offer, availability: "paused" }],
    [{ ...offer, availabilityConfigured: false }], [{ ...offer, useInAi: false }], [{ ...offer, productName: "" }], [{ ...offer, inventoryQuantity: 0 }]]) assert.equal(singleCatalogOfferId(docs, true), null);
  assert.equal(singleCatalogOfferId([offer], false), null);
  assert.equal(singleCatalogOfferId([{ ...offer, inventoryQuantity: 0, backorderConfirmed: true }], true), offer.id);
});
test("a budget can reference its selected catalog offer without matching unrelated words", () => {
  assert.equal(referencesExplicitCatalogOffer("Tenho R$ 700 e o Plano Equipe serve para nós.", [offer]), true);
  assert.equal(referencesExplicitCatalogOffer("Tenho R$ 700 para minha equipe.", [offer]), false);
  assert.equal(referencesExplicitCatalogOffer("Minha equipe é da Plano Equipex.", [offer]), false);
  assert.equal(referencesExplicitCatalogOffer("Quero Plano Equipe.", [{ ...offer, type: "faq" }]), false);
});
test("generic price questions can use one offer, while named unknown products cannot", () => {
  for (const value of ["Qual é o preço para os seis vendedores e o que consigo acompanhar?", "Quanto custa?", "Qual a mensalidade?", "Qual o valor do plano?", "Quanto fica para 6 usuários por mês?"])
    assert.equal(isGenericCatalogPriceRequest(value), true, value);
  for (const value of ["Qual o preço do iPhone 14?", "Quanto custa a implantação Premium?", "Qual o preço para o produto X?", "Qual o preço e quero o iPhone 14?", "Meu orçamento é 700", "Quanto eu disse que posso investir?"])
    assert.equal(isGenericCatalogPriceRequest(value), false, value);
});
