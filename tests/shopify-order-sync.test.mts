import test, { after } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { shopifyProvider } from "../lib/server/commerce/providers/shopify.ts";

const host = "fictional-orders.myshopify.com", originalFetch = globalThis.fetch, originalLookup = dns.lookup;
dns.lookup = (async (name: string, options: { all?: boolean }) => {
  assert.equal(name, host);
  return options?.all ? [{ address: "203.0.113.26", family: 4 }] : { address: "203.0.113.26", family: 4 };
}) as typeof dns.lookup;
syncBuiltinESMExports();
after(() => { globalThis.fetch = originalFetch; dns.lookup = originalLookup; syncBuiltinESMExports(); });

test("API order sync preserves cancellation independently of the financial status", async () => {
  const cancelledAt = "2026-12-01T12:30:00Z";
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).hostname, host);
    const { query } = JSON.parse(String(init?.body));
    assert.doesNotMatch(query, /\bmutation\b/);
    if (query.includes("AltumAbandonedCheckouts")) return Response.json({ data: { abandonedCheckouts: { nodes: [] } } });
    assert.match(query, /\bcancelledAt\b/, "Sync must request cancellation from Shopify");
    return Response.json({ data: { products: { nodes: [] }, orders: { nodes: [
      { id: "gid://shopify/Order/101", name: "#FICTITIOUS-101", cancelledAt, displayFinancialStatus: "PAID" },
      { id: "gid://shopify/Order/102", name: "#FICTITIOUS-102", cancelledAt: null, displayFinancialStatus: "PENDING" },
    ] } } });
  };
  const result = await shopifyProvider.sync({ connection: { id: "fixture", tenantId: "fictional", provider: "shopify", displayName: "Fictitious", storeId: host, storeUrl: `https://${host}` }, credentials: { accessToken: "FICTIONAL_ONLY" }, limit: 10 });
  assert.equal(result.orders, 2);
  assert.equal(result.events[0].payload.cancelled_at, cancelledAt);
  assert.equal(result.events[0].payload.financial_status, "PAID");
  assert.equal(result.events[1].payload.cancelled_at, null);
});
