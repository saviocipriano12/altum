import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogEvidenceFromLive } from "../lib/server/commercial-os/catalog-specialist.ts";
import { catalogOptionReplyMatches, explicitCatalogSize, uniqueCatalogVariantInSize } from "../lib/server/commercial-os/catalog-selection.ts";
import type { LiveCatalogResult } from "../lib/shopify-live-catalog.ts";

function catalog(overrides: Partial<LiveCatalogResult> = {}): LiveCatalogResult {
  return { source: "shopify_live", connectionId: "shop-1", checkedAt: "2026-11-17T15:00:00.000Z",
    currency: "BRL", productsComplete: true, products: [{ id: "product-1", name: "Camisa Atlético",
      status: "ACTIVE", description: "", imageUrl: "https://store.example/product.jpg",
      onlineStoreUrl: "https://store.example/products/atletico", variantsComplete: true,
      variants: [{ id: "variant-p", title: "P", sku: "", price: "199.90", options: [{ name: "Tamanho", value: "P" }],
        availableForSale: true, inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY",
        availability: "in_stock" },
      { id: "variant-g", title: "G", sku: "", price: "209.90", options: [{ name: "Tamanho", value: "G" }],
        availableForSale: false, inventoryQuantity: 0, sellableOnlineQuantity: 0, inventoryPolicy: "DENY",
        availability: "out_of_stock" }] }], ...overrides };
}

test("catalog evidence keeps price and stock per variant and never labels product photo as a variant photo", () => {
  const result = catalogEvidenceFromLive({ catalog: catalog(), connectionId: "shop-1", searchQuery: "Atlético" });
  assert.equal(result.searchState, "candidates");
  assert.deepEqual(result.candidates[0].productImage, { url: "https://store.example/product.jpg", scope: "product" });
  assert.deepEqual(result.candidates[0].variants.map((item) => [item.variantId, item.price, item.availability]),
    [["variant-p", "199.90", "in_stock"], ["variant-g", "209.90", "out_of_stock"]]);
  assert.equal("variantImage" in result.candidates[0].variants[0], false);
});

test("incomplete or empty search cannot become a confident no-results answer", () => {
  const incomplete = catalogEvidenceFromLive({ catalog: catalog({ products: [], productsComplete: false }),
    connectionId: "shop-1", searchQuery: "galo" });
  assert.equal(incomplete.searchState, "incomplete");
  const empty = catalogEvidenceFromLive({ catalog: catalog({ products: [], productsComplete: true }),
    connectionId: "shop-1", searchQuery: "galo" });
  assert.equal(empty.searchState, "no_results");
});

test("catalog result must come from the selected live connection", () => {
  assert.throws(() => catalogEvidenceFromLive({ catalog: catalog(), connectionId: "other-shop", searchQuery: "camisa" }),
    /invalid_catalog_source/);
});

test("only an unambiguous size stated by the customer qualifies the product search", () => {
  for (const [text, expected] of [["Camisa do Galo no G", "g"], ["Quero a titular, mas no tamanho 3GG", "3gg"],
    ["Tem chuteira na numeração 42?", "42"], ["Tem tamanho G ou GG?", null],
    ["Não quero tamanho G", null], ["Camisa titular 26/27", null]] as const) {
    assert.equal(explicitCatalogSize(text), expected);
  }
  const result = catalogEvidenceFromLive({ catalog: catalog(), connectionId: "shop-1", searchQuery: "camisa" });
  const [product] = result.candidates;
  assert.equal(uniqueCatalogVariantInSize(product, "g")?.variantId, "variant-g");
  assert.equal(uniqueCatalogVariantInSize({ ...product, variantsComplete: false }, "g"), undefined);
  const duplicate = { ...product, variants: [...product.variants, { ...product.variants[1], options: [{ name: "Tamanho", value: "M" }] }] };
  assert.equal(uniqueCatalogVariantInSize(duplicate, "g"), undefined);
});

test("a named option matches only its offered color and size and can remain ambiguous", () => {
  const variant = (variantId: string, color: string, size: string) => ({ variantId,
    options: [{ name: "Tamanho", value: size }, { name: "Cor", value: color }] });
  const offered = [variant("black-g", "Preta", "G"), variant("black-m", "Preta", "M"), variant("white-g", "Branca", "G"),
    variant("blue", "Azul-bebê", "G")];
  for (const [reply, ids] of [
    ["Quero a preta, por favor!", ["black-g", "black-m"]],
    ["A preta, no tamanho G", ["black-g"]],
    ["Prefiro G preto", ["black-g"]],
    ["pode ser a cor branca", ["white-g"]],
    ["azul-bebe", ["blue"]],
    ["azul", []],
    ["a preta P", []],
    ["a preta ou a branca", []],
    ["não quero a preta", []],
    ["quero outra camisa preta", []],
  ] as const) {
    assert.deepEqual(catalogOptionReplyMatches(offered, reply).map(({ variantId }) => variantId), ids, reply);
  }
});
