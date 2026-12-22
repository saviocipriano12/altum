import test from "node:test";
import assert from "node:assert/strict";
import { catalogDiscoveryTurn, catalogRequestText, catalogSearchPhrase, catalogFollowup, requestsSelectedPurchaseLink,
  resolveCatalogConversation, usableCommerceContext } from "../lib/shopify-conversation-catalog.ts";
import { normalizeShopifyLiveCatalog } from "../lib/shopify-live-catalog.ts";

const now = Date.now();
function catalog() {
  return normalizeShopifyLiveCatalog({ shop: { currencyCode: "BRL" }, products: { pageInfo: { hasNextPage: false }, nodes: [{
    id: "gid://shopify/Product/1", title: "Camisa Flamengo Titular", status: "ACTIVE", onlineStoreUrl: "https://example.com/products/flamengo",
    variants: { pageInfo: { hasNextPage: false }, nodes: ["M", "G"].map((size, index) => ({
      id: `gid://shopify/ProductVariant/${10 + index}`, title: size, price: "199.90", selectedOptions: [{ name: "Tamanho", value: size }],
      availableForSale: true, sellableOnlineQuantity: 2, inventoryQuantity: 2, inventoryPolicy: "DENY",
    })) },
  }] } }, "store", new Date(now).toISOString());
}

test("generic shirt request asks only for team, keeps size, and never claims a failed search", () => {
  for (const text of ["Estou buscando uma camisa de time", "Quero uma camisa de futebol G", "Quero ver camisas", "Tem camiseta infantil?"]) {
    const turn = catalogDiscoveryTurn(text, null, "store")!;
    assert.equal(turn.status, "team_required", text);
    assert.match(turn.responseText, /qual time/i);
    assert.equal(turn.responseText.match(/\?/g)?.length, 1);
    assert.doesNotMatch(turn.responseText, /nome.*catálogo|vendedor|não encontrei/i);
    assert.equal(turn.verifiedPrice, false); assert.equal(turn.verifiedInventory, false);
    assert.equal(usableCommerceContext(turn.context)?.awaitingTeam, true);
  }
  const first = catalogDiscoveryTurn("Quero uma camisa de time G", null, "store")!;
  const request = catalogRequestText("Flamengo", first.context);
  assert.equal(catalogSearchPhrase(request), "camisa flamengo");
  const found = resolveCatalogConversation({ catalog: catalog(), inboundText: request, now });
  assert.deepEqual(found.context?.selection, { Tamanho: "G" });
  assert.match(found.responseText, /199,90/); assert.doesNotMatch(found.responseText, /qual tamanho/i);
});

test("specific products and protected subjects do not become team discovery", () => {
  for (const text of ["Camisa Flamengo G", "Camisa Real Madrid 24/25", "Camisa do Galo M", "quero cancelar meu pedido", "quero falar com um atendente"]) {
    assert.equal(catalogDiscoveryTurn(text, null, "store"), null, text);
  }
  const selected = resolveCatalogConversation({ catalog: catalog(), inboundText: "G", now }).context;
  assert.equal(catalogDiscoveryTurn("camisa", selected, "store"), null);
});

test("size correction in discovery replaces the old size instead of asking it again", () => {
  const first = catalogDiscoveryTurn("camisa de time G", null, "store")!;
  const corrected = catalogDiscoveryTurn("M", first.context, "store")!;
  const request = catalogRequestText("M", first.context);
  assert.doesNotMatch(request, /\bG\b/); assert.match(request, /\bM\b/);
  assert.equal(corrected.context?.awaitingTeam, true);
  assert.doesNotMatch(corrected.context!.requestedText!, /\bG\b/);
  const found = resolveCatalogConversation({ catalog: catalog(), inboundText: catalogRequestText("Flamengo", corrected.context), now });
  assert.deepEqual(found.context?.selection, { Tamanho: "M" });
});

test("ready buyer gets an exact freshly checked purchase link without another question", () => {
  const previous = resolveCatalogConversation({ catalog: catalog(), inboundText: "G", now }).context!;
  for (const text of ["Quero comprar", "Pode fechar", "Vou levar essa", "sim", "pode mandar"]) {
    assert.equal(requestsSelectedPurchaseLink(text, previous), true, text);
    assert.equal(catalogFollowup(text, previous).productId, previous.productId);
    const fresh = catalog(); fresh.products[0].variants[1].price = "219.90";
    const turn = resolveCatalogConversation({ catalog: fresh, inboundText: text, previous, now, purchaseLinkRequested: true });
    assert.match(turn.responseText, /219,90/); assert.match(turn.responseText, /variant=11/);
    assert.equal(turn.responseText.replace(/https:\/\/\S+/g, "").includes("?"), false);
    assert.doesNotMatch(turn.responseText, /Qual tamanho|Qual modelo|Quer que|compra confirmada/i);
  }
  assert.equal(requestsSelectedPurchaseLink("sim", { ...previous, awaitingPurchaseLink: false }), false);
  assert.equal(requestsSelectedPurchaseLink("o preço continua o mesmo?", previous), false);
});

test("buying intent cannot invent stock, skip model selection or ignore a declined offer", () => {
  const data = catalog(), previous = resolveCatalogConversation({ catalog: data, inboundText: "G", now }).context!;
  data.products[0].variants[1].availability = "out_of_stock";
  const turn = resolveCatalogConversation({ catalog: data, inboundText: "quero comprar", previous, now, purchaseLinkRequested: true });
  assert.equal(turn.verifiedUrls, undefined); assert.match(turn.responseText, /sem estoque/);
  const unknown = resolveCatalogConversation({ catalog: catalog(), inboundText: "quero comprar", now, purchaseLinkRequested: true });
  assert.equal(unknown.verifiedUrls, undefined);
  const decline = catalogFollowup("não obrigado", previous).turn!;
  assert.equal(decline.context?.awaitingPurchaseLink, false); assert.equal(decline.responseText.includes("?"), false);
});
