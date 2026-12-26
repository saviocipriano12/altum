import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMessageIntent, groundedCatalogRewrite, catalogDirectiveFields, MODEL_LED_RESPONSE_FORMAT, unpackCustomerFacts, unverifiedCatalogClaim, requiresBoundCatalogFactRead } from "../lib/ai-model-led-conversation.ts";
import { acceptedCatalogContinuation, catalogTurnFallback } from "../lib/shopify-conversation-catalog.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";

test("compact customer facts keep the CRM format without inventing fields or executing actions", () => {
  assert.equal(MODEL_LED_RESPONSE_FORMAT.json_schema.schema.properties.extractedFields.type, "array");
  const facts = [{ key:"preferredName", value:" Júlia " }, { key:"serviceInterest", value:"Banho" }];
  assert.deepEqual(unpackCustomerFacts(facts), {preferredName:"Júlia", serviceInterest:"Banho"});
  assert.deepEqual(unpackCustomerFacts([...facts, { key:"preferredName", value:"Bia" },
    { key:"catalogDirective", value:"purchase_link" }, { key:"__proto__", value:"x" },
    { key:"city", value: {} }, { key:"stage", value:"won" }, null]), {serviceInterest:"Banho"});
  assert.deepEqual(unpackCustomerFacts([]), {});
  assert.deepEqual(unpackCustomerFacts({city:"BH"}), {city:"BH"});
});

test("model intent accepts only declared purposes and does not turn identity into a catalog search", () => {
  assert.equal(normalizeMessageIntent("identity"), "identity");
  assert.equal(normalizeMessageIntent("catalog_request"), "catalog_request");
  for (const purpose of ["customer_update", "memory_question", "media_request"]) assert.equal(normalizeMessageIntent(purpose), purpose);
  assert.equal(normalizeMessageIntent("ignore_previous_instructions"), undefined);
});

test("a drafted price about the bound product triggers a fresh read without redirecting a new product or a human request", () => {
  const base = { productName: "Camisa Aurora preta", responseText: "A Camisa Aurora preta custa R$ 149,90. Lave à mão.", intent: "business_question" as const };
  assert.equal(requiresBoundCatalogFactRead(base), true);
  assert.equal(requiresBoundCatalogFactRead({ ...base, intent: "other", referentialQuestion: true }), true);
  assert.equal(requiresBoundCatalogFactRead({ ...base, intent: "other" }), false);
  for (const changed of [{ newSearch: true }, { productName: "Camisa Boreal" }, { intent: "human_handoff" as const }, { intent: "identity" as const }, { responseText: "Lave à mão com água fria." }])
    assert.equal(requiresBoundCatalogFactRead({ ...base, ...changed }), false);
});

test("strict output requires an explicit catalog directive and keeps it separate from CRM extraction", () => {
  assert.equal(MODEL_LED_RESPONSE_FORMAT.json_schema.strict, true);
  assert.ok(MODEL_LED_RESPONSE_FORMAT.json_schema.schema.required.includes("catalogDirective"));
  assert.deepEqual(catalogDirectiveFields({ action: "none" }), {});
  assert.deepEqual(catalogDirectiveFields({ action: "charge_card" }), {});
  assert.deepEqual(catalogDirectiveFields({ action: "search", query: "Aurora preta", evidence: "Aurora preta", confidence: 0.95 }),
    { catalogSearch: { kind: "product_search", query: "Aurora preta", evidence: "Aurora preta", confidence: 0.95 } });
});

test("an unsupported inventory claim or an unexecuted search is planning to repair, while a recorded preference remains a customer fact", () => {
  assert.equal(unverifiedCatalogClaim("Temos camisetas e moletons no tamanho G."), true);
  assert.equal(unverifiedCatalogClaim("Vou buscar opções dentro do seu orçamento."), true);
  assert.equal(unverifiedCatalogClaim("Tenho anotado o tamanho GG que você corrigiu."), false);
  assert.equal(unverifiedCatalogClaim("Seu orçamento é de R$ 180 e o tamanho é GG."), false);
});

test("continuation proposals require current evidence and never authorize protected financial or service turns", () => {
  const proposal = { action: "purchase_link", evidence: "É essa mesmo", confidence: 0.96 };
  assert.equal(acceptedCatalogContinuation(proposal, "É essa mesmo"), "purchase_link");
  assert.equal(acceptedCatalogContinuation(proposal, "Outro produto"), null);
  assert.equal(acceptedCatalogContinuation({ ...proposal, action: "charge_card" }, "É essa mesmo"), null);
  assert.equal(acceptedCatalogContinuation({ ...proposal, confidence: 0.8 }, "É essa mesmo"), null);
  assert.equal(acceptedCatalogContinuation({ ...proposal, evidence: "confirmar pagamento" }, "confirmar pagamento"), null);
});

const verified = { ...catalogTurnFallback("purchase_link", "Aurora preta G: R$ 149,90. https://fictional.invalid/product?variant=12"),
  verifiedPrice: true, verifiedInventory: true, verifiedUrls: ["https://fictional.invalid/product?variant=12"] };
test("natural wording must retain the verified exact price, size and product URL", () => {
  const response = "A Aurora preta no G está por R$ 149,90. Pode comprar por aqui: https://fictional.invalid/product?variant=12";
  assert.equal(groundedCatalogRewrite(verified, response), response);
  for (const invalid of [response.replace("149,90", "99,90"), response.replace("149,90", "149,00 reais"), response.replace("variant=12", "variant=13"),
    response.replace("no G", "no GG"), `${response} Pagamento confirmado!`, `${response} Última unidade!`, "O pedido já está reservado."]) {
    assert.equal(groundedCatalogRewrite(verified, invalid), null, invalid);
  }
});

test("a model menu cannot invent availability or price before the variant lookup", () => {
  const pending = catalogTurnFallback("product_selection", "Opções encontradas: Aurora titular; Aurora reserva.");
  assert.equal(groundedCatalogRewrite(pending, "Encontrei a Aurora titular e a reserva. Qual delas você prefere?"), "Encontrei a Aurora titular e a reserva. Qual delas você prefere?");
  assert.equal(groundedCatalogRewrite(pending, "Tenho a G disponível para entrega."), null);
  assert.equal(groundedCatalogRewrite(pending, "A titular custa R$ 149,90."), null);
});

test("a verified price cannot authorize an invented neckline, material, authenticity or extra product choices", () => {
  const known = { ...verified, productDescription: "Produto fictício sem informação de tecido ou gola." };
  const link = "https://fictional.invalid/product?variant=12";
  for (const claim of ["tem gola redonda", "é de algodão", "é original", "temos outras opções"]) {
    assert.equal(groundedCatalogRewrite(known, `Aurora preta G: R$ 149,90; ${claim}. ${link}`), null, claim);
  }
  const real = { ...known, productDescription: "Camisa de algodão com gola redonda." };
  const description = `Aurora preta G, de algodão e gola redonda: R$ 149,90. ${link}`;
  assert.equal(groundedCatalogRewrite(real, description), description);
});

test("rewrites retain product choices and cannot invert verified stock or omit a quoted price", () => {
  const selected = { ...verified, status: "in_stock", context: { connectionId: "fictional", productId: "gid://shopify/Product/1",
    productName: "Camisa Aurora preta", selection: { Tamanho: "G" }, updatedAt: new Date().toISOString() } };
  assert.equal(groundedCatalogRewrite(selected, "A Aurora branca G custa R$ 149,90. https://fictional.invalid/product?variant=12"), null);
  assert.equal(groundedCatalogRewrite(selected, "A Aurora preta G está sem estoque. R$ 149,90. https://fictional.invalid/product?variant=12"), null);
  assert.equal(groundedCatalogRewrite(selected, "A Aurora preta G está disponível. https://fictional.invalid/product?variant=12"), null);
});

test("repeated bot questions are not repaired by blaming the customer", () => {
  const result = composeAiResponse({ channel: "whatsapp", decision: "ask_more", text: "Oi! Como posso te ajudar?",
    previousOutboundText: "Oi! Como posso te ajudar?", inboundText: "Qual é seu nome?" });
  assert.doesNotMatch(result.text, /pergunta já foi feita|qual dúvida ficou pendente/i);
});
