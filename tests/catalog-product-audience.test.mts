import test from "node:test";
import assert from "node:assert/strict";
import { matchesCatalogAudience } from "../lib/catalog-product-audience.ts";
import { buildShopifyCatalogSearch, queryShopifyLiveCatalog } from "../lib/shopify-live-catalog.ts";
import { matchingMerchantTag } from "../lib/catalog-merchant-alias.ts";
import { fixtureShopifySearch } from "./fixtures/shopify-search-fixture.mts";
const request = "Quero uma camisa masculina do Clube Aurora";
const product = { id: "gid://shopify/Product/700", name: "Camisa Clube Aurora Titular", tags: ["masculina"], tagsComplete: true };
test("merchant audience tags are usable without inventing missing title attributes", () => {
  assert.equal(matchesCatalogAudience(product, request), true);
  assert.equal(matchesCatalogAudience({ ...product, tags:["masculina","infantil"] }, request),false);
  assert.equal(matchesCatalogAudience({ ...product, tags: ["feminina"] }, request), false);
  assert.equal(matchesCatalogAudience({ ...product, tags: [] }, request), false);
  assert.equal(matchesCatalogAudience({ ...product, tagsComplete: false }, request), false);
  assert.equal(matchesCatalogAudience({ ...product, name: "Camisa Clube Aurora Feminina" }, request), false);
  assert.equal(matchesCatalogAudience({ ...product, tags: ["masculina", "feminina"] }, request), false);
  assert.equal(matchesCatalogAudience({ ...product, tags: ["unissex"] }, request), true);
  assert.equal(matchesCatalogAudience({ ...product, name: "Camisa Clube Aurora Masculina", tags: [] }, request), true);
  assert.equal(matchesCatalogAudience(product, "Quero uma camisa feminina do Clube Aurora"), false);
  assert.equal(matchesCatalogAudience({ ...product, tags: ["feminina"] }, "Quero uma camisa feminina do Clube Aurora"), true);
});
test("the actual compiled search finds tag-only classification and retains the requested club", () => {
  const query = buildShopifyCatalogSearch("camisa Clube Aurora masculina");
  assert.match(query, /title:Clube\* AND title:Aurora\*/); assert.match(query, /tag:masculina\b/); assert.doesNotMatch(query, /tag:\w+\*/);
  assert.equal(fixtureShopifySearch(query, { title: product.name, tags: product.tags, status: "ACTIVE" }), true);
  assert.equal(fixtureShopifySearch(query, { title: product.name, tags: ["feminina"], status: "ACTIVE" }), false);
  assert.equal(fixtureShopifySearch(query, { title: "Camisa Clube Boreal", tags: product.tags, status: "ACTIVE" }), false);
  assert.equal(fixtureShopifySearch(query, { title: product.name, tags: product.tags, status: "DRAFT" }), false);
});
test("even an overbroad provider result cannot present an opposite or ambiguous audience", async () => {
  const result = await queryShopifyLiveCatalog({ connectionId: "fixture", query: "camisa Clube Aurora masculina" }, async () => ({
    shop: { currencyCode: "BRL" }, products: { pageInfo: { hasNextPage: false }, nodes: [
      { id: "gid://shopify/Product/700", title: product.name, tags: ["masculina"], status: "ACTIVE" },
      { id: "gid://shopify/Product/701", title: product.name + " Feminina", tags: ["masculina"], status: "ACTIVE" },
      { id: "gid://shopify/Product/702", title: product.name, tags: ["feminina"], status: "ACTIVE" },
    ] } }));
  assert.deepEqual(result.products.map(item => item.id), [product.id]);
});
test("merchant nickname resolution checks audience from current merchant tags as well", () => {
  const aliased = { ...product, status: "ACTIVE", description: "", imageUrl: null, onlineStoreUrl: null, variants: [], variantsComplete: true, tags: ["Estrela", "masculina"] };
  assert.equal(matchingMerchantTag(aliased, "Quero camisa do Estrela masculina"), "Estrela");
  assert.equal(matchingMerchantTag({ ...aliased, name: aliased.name + " Feminina" }, "Quero camisa do Estrela masculina"), null);
});
