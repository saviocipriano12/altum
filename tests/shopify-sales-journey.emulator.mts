import assert from "node:assert/strict";
import { after, test } from "node:test";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-cyprian-sales-pilot");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8188");
assert.equal(process.env.FIREBASE_SERVICE_ACCOUNT_KEY, undefined);
process.env.SECRET_ENCRYPTION_KEY = "26".repeat(32);
process.env.SHOPIFY_LIVE_CATALOG_MODE = "live";
const { adminDb: db } = await import("../app/lib/server/firebase-admin.ts");
const { lookupConversationCatalog } = await import("../lib/server/commerce/conversation-catalog.ts");
const { storeCommerceCredentials } = await import("../lib/server/commerce/registry.ts");
const { allTenantModules } = await import("../lib/tenant-entitlements.ts");
const tenantId = "fictional_sales_tenant", connectionId = "fictional_sales_store", storeId = "fictional-sales.myshopify.com";
process.env.SHOPIFY_LIVE_CATALOG_STORES = storeId;
const originalLookup = dns.lookup, originalFetch = globalThis.fetch;
let calls = 0, price = "199.90";
dns.lookup = (async (host: string, options: { all?: boolean }) => host === storeId
  ? options?.all ? [{ address: "203.0.113.26", family: 4 }] : { address: "203.0.113.26", family: 4 }
  : Reflect.apply(originalLookup, dns, [host, options])) as typeof dns.lookup;
syncBuiltinESMExports();
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (["127.0.0.1", "localhost"].includes(url.hostname)) return originalFetch(input, init);
  assert.equal(url.hostname, storeId, "Only fictional provider calls are allowed");
  assert.equal(new Headers(init?.headers).get("x-shopify-access-token"), "FICTIONAL_TEST_TOKEN");
  const body = JSON.parse(String(init?.body)); assert.doesNotMatch(body.query, /\bmutation\b/); calls++;
  const products = [1, 2].map(id => ({ id: `gid://shopify/Product/${id}`, title: `Camisa Flamengo ${id === 1 ? "Titular" : "Reserva"}`,
    status: "ACTIVE", updatedAt: "2026-12-01T12:00:00Z", onlineStoreUrl: `https://fictional-store.invalid/products/${id}`,
    variants: { pageInfo: { hasNextPage: false }, nodes: ["M", "G"].map((size, index) => ({
      id: `gid://shopify/ProductVariant/${id * 10 + index}`, title: size, price,
      selectedOptions: [{ name: "Tamanho", value: size }], availableForSale: true, inventoryQuantity: 2, sellableOnlineQuantity: 2, inventoryPolicy: "DENY",
    })) } }));
  return Response.json({ data: { shop: { currencyCode: "BRL" }, ...(body.variables.id
    ? { product: products.find(p => p.id === body.variables.id) || null }
    : { products: { pageInfo: { hasNextPage: false }, nodes: products } }) } });
};

test("generic request to purchase uses real service/provider contracts, preserves size, and performs no CRM writes", async () => {
  await db.collection("tenants").doc(tenantId).set({ status: "active", billingStatus: "active" });
  await db.collection("tenant_entitlements").doc(tenantId).set({ tenantId, mode: "custom", modules: allTenantModules(true), limits: {} });
  await db.collection("ecommerce_connections").doc(connectionId).set({ tenantId, provider: "shopify", status: "active", storeId,
    apiCredentials: storeCommerceCredentials({ accessToken: "FICTIONAL_TEST_TOKEN" }) });
  let context: unknown = null;
  const turn = async (inboundText: string) => {
    const result = await lookupConversationCatalog({ tenantId, inboundText, context, allowedTools: ["knowledge_read"], preview: true, hasReplied: true });
    assert(result); context = result.context; return result;
  };
  assert.equal((await turn("Estou buscando uma camisa de time G")).status, "team_required");
  assert.equal(calls, 0, "A missing team needs no product lookup, semantic retry or alias lookup");
  assert.equal((await turn("Flamengo")).status, "product_selection");
  const selected = await turn("a primeira");
  assert.deepEqual(selected.context?.selection, { Tamanho: "G" });
  assert.equal(selected.context?.awaitingPurchaseLink, true);
  assert.doesNotMatch(selected.responseText, /qual tamanho/i);
  price = "219.90";
  const purchased = await turn("sim");
  assert.equal(purchased.reason, "shopify_live_purchase_link");
  assert.match(purchased.responseText, /219,90/);
  assert.deepEqual(purchased.verifiedUrls, ["https://fictional-store.invalid/products/1?variant=11"]);
  assert.doesNotMatch(purchased.responseText, /compra confirmada|pagamento confirmado|qual tamanho/i);
  for (const collection of ["chats", "leads", "messages", "chat_outbound_jobs"]) {
    assert.equal((await db.collection(collection).where("tenantId", "==", tenantId).get()).size, 0);
  }
  const denied = await lookupConversationCatalog({ tenantId: "another_fictional_tenant", inboundText: "camisa Flamengo", allowedTools: ["knowledge_read"], preview: true });
  assert.equal(denied, null);
});

after(async () => { globalThis.fetch = originalFetch; dns.lookup = originalLookup; syncBuiltinESMExports(); await db.terminate(); });
