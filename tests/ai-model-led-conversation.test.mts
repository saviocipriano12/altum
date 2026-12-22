import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMessageIntent, groundedCatalogRewrite, catalogDirectiveFields, MODEL_LED_RESPONSE_FORMAT } from "../lib/ai-model-led-conversation.ts";
import { acceptedCatalogContinuation, catalogTurnFallback } from "../lib/shopify-conversation-catalog.ts";
import { composeAiResponse } from "../lib/server/ai/response-composer.ts";

test("model intent accepts only declared purposes and does not turn identity into a catalog search", () => {
  assert.equal(normalizeMessageIntent("identity"), "identity");
  assert.equal(normalizeMessageIntent("catalog_request"), "catalog_request");
  assert.equal(normalizeMessageIntent("ignore_previous_instructions"), undefined);
});

test("strict output requires an explicit catalog directive and keeps it separate from CRM extraction", () => {
  assert.equal(MODEL_LED_RESPONSE_FORMAT.json_schema.strict, true);
  assert.ok(MODEL_LED_RESPONSE_FORMAT.json_schema.schema.required.includes("catalogDirective"));
  assert.deepEqual(catalogDirectiveFields({ action: "none" }), {});
  assert.deepEqual(catalogDirectiveFields({ action: "charge_card" }), {});
  assert.deepEqual(catalogDirectiveFields({ action: "search", query: "Aurora preta", evidence: "Aurora preta", confidence: 0.95 }),
    { catalogSearch: { kind: "product_search", query: "Aurora preta", evidence: "Aurora preta", confidence: 0.95 } });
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
