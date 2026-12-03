import assert from "node:assert/strict";
import { test } from "node:test";
import { alternativesEvidenceFromLive } from "../lib/server/commercial-os/catalog-alternatives-specialist.ts";
import type { LiveCatalogResult, LiveCatalogVariant } from "../lib/shopify-live-catalog.ts";

const productScope = { connectionId: "shop-1", productId: "gid://shopify/Product/2",
  customerSourceId: "reply-sold-out" };
const selection = { ...productScope, variantId: "gid://shopify/ProductVariant/20" };

function variant(id: string, title: string,
  availability: LiveCatalogVariant["availability"]): LiveCatalogVariant {
  return { id, title, sku: title, price: "199.90", options: [{ name: "Tamanho", value: title }],
    availableForSale: availability !== "out_of_stock", inventoryQuantity: 1,
    sellableOnlineQuantity: availability === "in_stock" ? 1 : 0,
    inventoryPolicy: availability === "backorder_possible" ? "CONTINUE" : "DENY", availability };
}

function catalog(variantsComplete = true): LiveCatalogResult {
  return { source: "shopify_live", connectionId: selection.connectionId,
    checkedAt: "2026-11-26T12:00:00.000Z", currency: "BRL", productsComplete: true,
    products: [{ id: selection.productId, name: "Camisa Atlético Mineiro", status: "ACTIVE",
      description: "", imageUrl: null, onlineStoreUrl: "https://loja.example.com/camisa",
      variantsComplete, variants: [
        variant(selection.variantId, "M", "out_of_stock"),
        variant("gid://shopify/ProductVariant/21", "G", "backorder_possible"),
        variant("gid://shopify/ProductVariant/22", "P", "in_stock"),
        variant("gid://shopify/ProductVariant/23", "GG", "unknown"),
      ] }],
  };
}

test("returns only other purchasable variants and prioritizes immediate stock", () => {
  const evidence = alternativesEvidenceFromLive({ catalog: catalog(), selection });
  assert.equal(evidence.alternativesState, "available");
  assert.deepEqual(evidence.requestedVariant, { title: "M", availability: "out_of_stock", price: "199.90" });
  assert.deepEqual(evidence.alternatives.map((item) => [item.variantId, item.availability]), [
    ["gid://shopify/ProductVariant/22", "in_stock"],
    ["gid://shopify/ProductVariant/21", "backorder_possible"],
  ]);
  assert.ok(evidence.alternatives.every((item) => item.variantId !== selection.variantId));
});

test("an unlisted size uses the exact product and ranks verified nearby sizes without choosing one", () => {
  const live = catalog();
  live.products[0].variants = [
    variant("gid://shopify/ProductVariant/30", "36", "in_stock"),
    variant("gid://shopify/ProductVariant/31", "41", "out_of_stock"),
    variant("gid://shopify/ProductVariant/32", "42", "in_stock"),
    variant("gid://shopify/ProductVariant/33", "44", "backorder_possible"),
  ];
  const evidence = alternativesEvidenceFromLive({ catalog: live, selection: { ...productScope, requestedSize: "43" } });
  assert.equal(evidence.excludedVariantId, null);
  assert.equal(evidence.sizeState, "not_listed");
  assert.equal(evidence.requestedVariant, undefined);
  assert.deepEqual(evidence.alternatives.map(({ title }) => title), ["42", "36", "44"]);
  assert.equal(alternativesEvidenceFromLive({ catalog: catalog(false),
    selection: { ...productScope, requestedSize: "43" } }).sizeState, "unknown");
});

test("when the store adds the requested size during the conversation, only options of that size are offered", () => {
  const live = catalog();
  live.products[0].variants.push(variant("gid://shopify/ProductVariant/24", "P", "backorder_possible"));
  const result = alternativesEvidenceFromLive({ catalog: live, selection: { ...productScope, requestedSize: "p" } });
  assert.equal(result.sizeState, "listed");
  assert.deepEqual(result.alternatives.map(({ variantId }) => variantId), [
    "gid://shopify/ProductVariant/22", "gid://shopify/ProductVariant/24",
  ]);
});

test("an incomplete variant list is never treated as no alternatives", () => {
  const evidence = alternativesEvidenceFromLive({ catalog: catalog(false), selection });
  assert.equal(evidence.alternativesState, "incomplete");
  assert.deepEqual(evidence.alternatives, []);
});

test("ranks nearby sizes of the same color before more distant or different-color options", () => {
  const value = catalog(), product = value.products[0];
  const colored = (id: string, size: string, color: string, availability: LiveCatalogVariant["availability"]) => {
    const item = variant(id, size, availability);
    return { ...item, options: [...item.options, { name: "Cor", value: color }] };
  };
  product.variants = [colored(selection.variantId, "M", "Preta", "out_of_stock"),
    colored("far", "GG", "Preta", "in_stock"), colored("different-color", "M", "Branca", "in_stock"),
    colored("near", "G", "Preta", "in_stock")];
  const evidence = alternativesEvidenceFromLive({ catalog: value, selection });
  assert.deepEqual(evidence.alternatives.map(({ variantId }) => variantId), ["near", "far", "different-color"]);
});

test("a complete product without another purchasable variant reports none", () => {
  const value = catalog();
  value.products[0].variants = [variant(selection.variantId, "M", "out_of_stock"),
    variant("gid://shopify/ProductVariant/23", "GG", "out_of_stock")];
  const evidence = alternativesEvidenceFromLive({ catalog: value, selection });
  assert.equal(evidence.alternativesState, "none");
  assert.deepEqual(evidence.alternatives, []);
});

test("nearby extended sizes are prioritized when 4GG is unavailable", () => {
  const value = catalog();
  value.products[0].variants = [variant(selection.variantId, "4GG", "out_of_stock"),
    variant("p", "P", "in_stock"), variant("2gg", "2GG", "in_stock"), variant("3gg", "3GG", "in_stock")];
  const evidence = alternativesEvidenceFromLive({ catalog: value, selection });
  assert.deepEqual(evidence.alternatives.map(({ title }) => title), ["3GG", "2GG", "P"]);
});

test("an unknown alternative is not reported as definitively unavailable", () => {
  const value = catalog();
  value.products[0].variants = [variant(selection.variantId, "M", "out_of_stock"),
    variant("gid://shopify/ProductVariant/23", "GG", "unknown")];
  const evidence = alternativesEvidenceFromLive({ catalog: value, selection });
  assert.equal(evidence.alternativesState, "incomplete");
  assert.deepEqual(evidence.alternatives, []);
});

test("store and product scope mismatches are rejected", () => {
  const wrongStore = catalog(); wrongStore.connectionId = "shop-2";
  assert.throws(() => alternativesEvidenceFromLive({ catalog: wrongStore, selection }),
    /alternatives_catalog_source_mismatch/);
  const wrongProduct = catalog(); wrongProduct.products[0].id = "gid://shopify/Product/99";
  assert.throws(() => alternativesEvidenceFromLive({ catalog: wrongProduct, selection }),
    /alternatives_catalog_product_mismatch/);
});
