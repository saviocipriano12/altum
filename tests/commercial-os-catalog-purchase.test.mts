import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseEvidenceFromLive } from "../lib/server/commercial-os/catalog-purchase-specialist.ts";
import type { LiveCatalogResult } from "../lib/shopify-live-catalog.ts";

const selection = { connectionId: "shop-1", productId: "gid://shopify/Product/2",
  variantId: "gid://shopify/ProductVariant/20", customerSourceId: "reply-1" };

function catalog(availability: "in_stock" | "backorder_possible" | "out_of_stock" | "unknown",
  changes: Partial<LiveCatalogResult> = {}): LiveCatalogResult {
  return { source: "shopify_live", connectionId: "shop-1", checkedAt: new Date().toISOString(),
    currency: "BRL", productsComplete: true, products: [{ id: selection.productId,
      name: "Camisa Atlético Mineiro", status: "ACTIVE", description: "", imageUrl: null,
      onlineStoreUrl: "https://loja.example.com/products/camisa?ref=altum#detalhes",
      variantsComplete: true, variants: [{ id: selection.variantId, title: "Tamanho M", sku: "CAM-M",
        price: "199.90", options: [{ name: "Tamanho", value: "M" }], availableForSale: true,
        inventoryQuantity: 3, sellableOnlineQuantity: 3, inventoryPolicy: "DENY", availability }] }],
    ...changes };
}

test("a fresh exact Shopify variant becomes the official purchase link", () => {
  const evidence = purchaseEvidenceFromLive({ catalog: catalog("in_stock"), selection });
  assert.equal(evidence.purchaseState, "ready");
  assert.equal(evidence.selectionSourceId, "reply-1");
  assert.equal(evidence.purchaseUrl,
    "https://loja.example.com/products/camisa?ref=altum&variant=20");
});

test("sold-out, unknown and incomplete catalog data never become a purchase link", () => {
  const soldOut = purchaseEvidenceFromLive({ catalog: catalog("out_of_stock"), selection });
  assert.equal(soldOut.purchaseState, "unavailable");
  assert.equal(soldOut.purchaseUrl, null);
  const unknown = purchaseEvidenceFromLive({ catalog: catalog("unknown"), selection });
  assert.equal(unknown.purchaseState, "incomplete");
  assert.equal(unknown.purchaseUrl, null);
  const incomplete = catalog("in_stock");
  incomplete.products[0].variantsComplete = false;
  assert.equal(purchaseEvidenceFromLive({ catalog: incomplete, selection }).purchaseState, "incomplete");
});

test("a different store, product or non-public product URL is rejected", () => {
  assert.throws(() => purchaseEvidenceFromLive({ catalog: catalog("in_stock", { connectionId: "other" }),
    selection }), /purchase_catalog_source_mismatch/);
  const wrongProduct = catalog("in_stock");
  wrongProduct.products[0].id = "gid://shopify/Product/3";
  assert.throws(() => purchaseEvidenceFromLive({ catalog: wrongProduct, selection }),
    /purchase_catalog_product_mismatch/);
  const unsafe = catalog("in_stock");
  unsafe.products[0].onlineStoreUrl = "http://loja.example.com/products/camisa";
  assert.equal(purchaseEvidenceFromLive({ catalog: unsafe, selection }).purchaseState, "incomplete");
});
