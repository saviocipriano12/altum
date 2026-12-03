import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { adminDb } from "../../app/lib/server/firebase-admin";
import { ensureShopifyWebhookSubscriptions } from "../../lib/server/commerce/shopify-webhooks";
import { shopifyConnectionLease } from "../../lib/server/commerce/shopify-connection-authority";
import { readCommerceCredentials, storeCommerceCredentials } from "../../lib/server/commerce/registry";

assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.SECRET_ENCRYPTION_KEY ||= "16".repeat(32);
type Subscription = { id: string; topic: string; uri: string };
const subscriptions = new Map<string, Subscription[]>(), allowedTokens = new Map<string, Set<string>>();
const inflight = new Map<string, Promise<void>>(), cache = new Map<string, { lease: string; uris: Map<string, string> }>();
let users = 0, previousFetch: typeof fetch;
function beginTransport() {
  if (users++ > 0) return;
  previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!allowedTokens.has(url.hostname)) return previousFetch(input, init);
    assert.equal(url.protocol, "https:"); assert.equal(url.pathname, "/admin/api/2026-07/graphql.json");
    const token = new Headers(init?.headers).get("x-shopify-access-token") || "";
    assert(allowedTokens.get(url.hostname)!.has(token) && token.startsWith("FICTITIOUS_"));
    const body = JSON.parse(String(init?.body || "{}")), query = String(body.query);
    if (query.includes("AltumShopIdentity")) return Response.json({ data: { shop: { id: "gid://shopify/Shop/" + createHash("sha256").update(url.hostname).digest("hex"), myshopifyDomain: url.hostname } } });
    if (query.includes("AltumWebhookSubscriptions")) return Response.json({ data: { webhookSubscriptions: { nodes: (subscriptions.get(url.hostname) || []).slice(0, 100) } } });
    assert(query.includes("AltumWebhookSubscriptionCreate"));
    const rows = subscriptions.get(url.hostname) || [], row = { id: "gid://shopify/WebhookSubscription/" + url.hostname + "_" + rows.length, topic: body.variables.topic, uri: body.variables.subscription.uri };
    rows.push(row); subscriptions.set(url.hostname, rows);
    return Response.json({ data: { webhookSubscriptionCreate: { webhookSubscription: row, userErrors: [] } } });
  };
}
function endTransport() { if (--users === 0) globalThis.fetch = previousFetch; }

/** Runs original provisioner, not a fabricated admission policy. Only the
 * provider transport and demo credential/identity are fixtures. */
async function ensureFixture(input: { tenantId: string; connectionId: string; storeId: string }) {
  const ref = adminDb.collection("ecommerce_connections").doc(input.connectionId);
  let row = (await ref.get()).data()!;
  assert.equal(row.tenantId, input.tenantId); assert.equal(row.provider, "shopify"); assert.equal(row.storeId, input.storeId);
  if (!row.apiCredentials) {
    await ref.update({ apiCredentials: storeCommerceCredentials({ accessToken: "FICTITIOUS_CALLBACK_" + input.connectionId }) });
    row = (await ref.get()).data()!;
  }
  const lease = shopifyConnectionLease(input.connectionId, row);
  if (cache.get(input.connectionId)?.lease === lease) return;
  const token = readCommerceCredentials(row.apiCredentials).accessToken!;
  assert(token.startsWith("FICTITIOUS_"));
  const tokens = allowedTokens.get(input.storeId) || new Set<string>(); tokens.add(token); allowedTokens.set(input.storeId, tokens);
  beginTransport();
  try {
    const result = await ensureShopifyWebhookSubscriptions({ tenantId: input.tenantId, connectionId: input.connectionId,
      shopDomain: input.storeId, accessToken: token, appBaseUrl: "https://altum-fixture.invalid" });
    assert.equal(result.failed.length, 0);
    const uris = new Map<string, string>();
    for (const sub of subscriptions.get(input.storeId) || []) {
      const url = new URL(sub.uri);
      if (url.searchParams.get("connectionId") === input.connectionId) uris.set(sub.topic, sub.uri);
    }
    cache.set(input.connectionId, { lease, uris });
  } finally { endTransport(); }
}
export async function fictitiousShopifyCallback(input: { tenantId: string; connectionId: string; storeId: string }, topic: string) {
  if (!inflight.has(input.connectionId)) {
    const task = ensureFixture(input).finally(() => { inflight.delete(input.connectionId); });
    inflight.set(input.connectionId, task);
  }
  await inflight.get(input.connectionId);
  const uri = cache.get(input.connectionId)?.uris.get(topic.toUpperCase().replaceAll("/", "_"));
  assert(uri, "Fixture requested an unprovisioned Shopify topic: " + topic);
  return uri;
}
