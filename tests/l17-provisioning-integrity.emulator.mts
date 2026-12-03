import assert from "node:assert/strict";
import { test, after } from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile } from "node:fs/promises";
import { createHmac } from "node:crypto";
assert.equal(process.env.FIREBASE_PROJECT_ID, "demo-altum-qa-lab");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
process.env.SECRET_ENCRYPTION_KEY = "16".repeat(32);
process.env.SHOPIFY_CLIENT_SECRET = "FICTITIOUS_PROVISIONING_SECRET";
const { adminDb } = await import("../app/lib/server/firebase-admin");
const { ensureShopifyWebhookSubscriptions } = await import("../lib/server/commerce/shopify-webhooks");
const { storeCommerceCredentials } = await import("../lib/server/commerce/registry");
const { verifyEcommerceWebhookSecret } = await import("../lib/server/ecommerce");
const { POST: uninstall } = await import("../app/api/integrations/commerce/shopify/uninstall/route");
type Sub = { id: string; topic: string; uri: string };
const context = new AsyncLocalStorage<string>(), subscriptions = new Map<string, Sub[]>(), transport: Array<{ host: string; operation: string; label: string }> = [];
const originalFetch = globalThis.fetch;
let sequence = 0, intercept: ((host: string, query: string, variables: Record<string, unknown>) => Promise<Response | null>) | null = null;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!url.hostname.startsWith("fictitious-l17-prov-")) return originalFetch(input, init);
  assert.equal(url.protocol, "https:"); assert.equal(url.pathname, "/admin/api/2026-07/graphql.json");
  const body = JSON.parse(String(init?.body || "{}")), query = String(body.query), label = context.getStore() || "default";
  transport.push({ host: url.hostname, operation: query.split("{")[0], label });
  const intercepted = await intercept?.(url.hostname, query, body.variables || {});
  if (intercepted) return intercepted;
  if (query.includes("AltumShopIdentity")) return Response.json({ data: { shop: { id: "gid://shopify/Shop/" + url.hostname, myshopifyDomain: url.hostname } } });
  if (query.includes("AltumWebhookSubscriptions")) return Response.json({ data: { webhookSubscriptions: { nodes: subscriptions.get(url.hostname) || [] } } });
  assert(query.includes("AltumWebhookSubscriptionCreate"));
  const rows = subscriptions.get(url.hostname) || [], row = { id: "gid://shopify/WebhookSubscription/" + url.hostname + "_" + rows.length, topic: body.variables.topic, uri: body.variables.subscription.uri };
  rows.push(row); subscriptions.set(url.hostname, rows);
  return Response.json({ data: { webhookSubscriptionCreate: { webhookSubscription: row, userErrors: [] } } });
};
const run = process.env.L17_RUN_ID || Date.now().toString(36);
async function fixture(name: string) {
  const key = `l17_prov_${run}_${name}`, input = { tenantId: key + "_tenant", connectionId: key + "_connection", shopDomain: `fictitious-l17-prov-${++sequence}.myshopify.com`, accessToken: "FICTITIOUS_PROVISIONING_ACCESS_" + key, appBaseUrl: "https://altum-fixture.invalid" };
  const ref = adminDb.collection("ecommerce_connections").doc(input.connectionId);
  await ref.set({ tenantId: input.tenantId, provider: "shopify", storeId: input.shopDomain, storeUrl: "https://" + input.shopDomain,
    status: "active", oauthManaged: true, webhookSecret: "FICTITIOUS_PER_CONNECTION_" + key, apiCredentials: storeCommerceCredentials({ accessToken: input.accessToken }) });
  return { input, ref };
}
async function evidence(name: string, fn: (detail: Record<string, unknown>) => Promise<void>) {
  const detail: Record<string, unknown> = {}; let error: string | null = null;
  try { await fn(detail); } catch (e) { error = String(e); throw e; }
  finally { intercept = null; await appendFile(process.env.L01_EVIDENCE! + "/lab/l17-provisioning.jsonl", JSON.stringify({ run, name, detail, pass: !error, error }) + "\n"); }
}
function callback(host: string, topic = "PRODUCTS_CREATE") { const sub = (subscriptions.get(host) || []).findLast(row => row.topic === topic); assert(sub); return sub.uri; }
async function admitted(f: Awaited<ReturnType<typeof fixture>>, uri = callback(f.input.shopDomain)) {
  const raw = JSON.stringify({ id: "fictitious-product", title: "Fictitious" });
  return verifyEcommerceWebhookSecret((await f.ref.get()).data()!, new Request(uri, { method: "POST", body: raw,
    headers: { "x-shopify-topic": "products/create", "x-shopify-shop-domain": f.input.shopDomain,
      "x-shopify-hmac-sha256": createHmac("sha256", process.env.SHOPIFY_CLIENT_SECRET!).update(raw).digest("base64") } }), "shopify", raw);
}
test("L17 valid per-topic subscription proof admits the registered store", () => evidence("positive-proof", async d => {
  const f = await fixture("positive"), result = await ensureShopifyWebhookSubscriptions(f.input), row = (await f.ref.get()).data()!;
  Object.assign(d, { result, bindingTopics: row.shopifyWebhookBinding.topics, hasPrivateCipher: Boolean(row.shopifyWebhookBinding.tokenCipher) });
  assert.equal(result.failed.length, 0); assert.equal(result.active, 12); assert.equal(await admitted(f), true);
}));
test("L17 wrong tenant, domain or credential cannot initiate provisioning", () => evidence("identity-credential-refused", async d => {
  const f = await fixture("wrong_input"), before = await f.ref.get(), callsBefore = transport.length;
  for (const change of [{ tenantId: "fictitious-other-tenant" }, { shopDomain: "fictitious-other-shop.myshopify.com" }, { accessToken: "FICTITIOUS_OTHER_ACCESS" }]) await assert.rejects(ensureShopifyWebhookSubscriptions({ ...f.input, ...change }), /mismatch/i);
  Object.assign(d, { providerCalls: transport.length - callsBefore }); assert.equal(transport.length, callsBefore); assert.ok((await f.ref.get()).updateTime!.isEqual(before.updateTime!));
}));
test("L17 paused and credentialless connections cannot provision callbacks", () => evidence("paused-credentialless", async d => {
  const f = await fixture("paused"), calls = transport.length; await f.ref.update({ status: "paused" });
  await assert.rejects(ensureShopifyWebhookSubscriptions(f.input), /REVOKED_OR_INVALID/);
  const { FieldValue } = await import("firebase-admin/firestore"); await f.ref.update({ status: "active", apiCredentials: FieldValue.delete() });
  await assert.rejects(ensureShopifyWebhookSubscriptions(f.input), /credentials_mismatch/);
  Object.assign(d, { providerCalls: transport.length - calls }); assert.equal(transport.length, calls);
}));
test("L17 partial provider failure exposes no private callback and admits only confirmed topics", () => evidence("partial-failure-redaction", async d => {
  const f = await fixture("partial"); let privateUri = "";
  intercept = async (host, query, variables) => {
    if (host !== f.input.shopDomain || !query.includes("AltumWebhookSubscriptionCreate") || variables.topic !== "PRODUCTS_CREATE") return null;
    privateUri = String((variables.subscription as { uri: string }).uri);
    return Response.json({ data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ message: "FICTITIOUS echo " + privateUri }] } } });
  };
  const result = await ensureShopifyWebhookSubscriptions(f.input), row = (await f.ref.get()).data()!, token = new URL(privateUri).searchParams.get("origin")!;
  Object.assign(d, { result, topics: row.shopifyWebhookBinding.topics });
  assert.equal(result.failed.length, 1); assert.equal(result.active, 11); assert(!JSON.stringify(result).includes(token)); assert(!JSON.stringify(row.webhookProvisioning).includes(token));
  assert.equal(await admitted(f, privateUri), false);
  intercept = null; const recovered = await ensureShopifyWebhookSubscriptions(f.input); assert.equal(recovered.failed.length, 0); assert.equal(await admitted(f), true);
}));
test("L17 concurrent stale listing plus transient create failures cannot erase another confirmed callback", () => evidence("concurrent-provisioning", async d => {
  const f = await fixture("concurrent"); let releaseSlow!: () => void, bothLists!: () => void, lists = 0, deadline = false;
  const slowGate = new Promise<void>(r => { releaseSlow = r; }), ready = new Promise<void>(r => { bothLists = r; }), timer = setTimeout(() => { deadline = true; releaseSlow(); bothLists(); }, 10000);
  intercept = async (host, query) => {
    if (host !== f.input.shopDomain) return null;
    if (query.includes("AltumWebhookSubscriptions")) {
      const snapshot = structuredClone(subscriptions.get(host) || []); if (++lists === 2) bothLists(); await ready;
      if (context.getStore() === "slow") await slowGate;
      return Response.json({ data: { webhookSubscriptions: { nodes: snapshot } } });
    }
    if (query.includes("AltumWebhookSubscriptionCreate") && context.getStore() === "slow") return Response.json({ error: "FICTITIOUS transient provider error" }, { status: 503 });
    return null;
  };
  try {
    const fast = context.run("fast", () => ensureShopifyWebhookSubscriptions(f.input)), slow = context.run("slow", () => ensureShopifyWebhookSubscriptions(f.input));
    const first = await fast, before = await admitted(f); releaseSlow(); const second = await slow, after = await admitted(f);
    Object.assign(d, { first, second, before, after, lists, deadline }); assert(!deadline); assert.equal(lists, 2); assert.equal(before, true); assert.equal(second.failed.length, 12); assert.equal(after, true);
  } finally { clearTimeout(timer); releaseSlow(); bothLists(); }
}));
test("L17 malformed registration response cannot authorize a topic", () => evidence("malformed-registration", async d => {
  const f = await fixture("malformed"); let privateUri = "";
  intercept = async (host, query, variables) => {
    if (host !== f.input.shopDomain || !query.includes("AltumWebhookSubscriptionCreate")) return null;
    const uri = String((variables.subscription as { uri: string }).uri); if (variables.topic === "PRODUCTS_CREATE") privateUri = uri;
    return Response.json({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: "not-a-subscription-id", topic: variables.topic, uri }, userErrors: [] } } });
  };
  const result = await ensureShopifyWebhookSubscriptions(f.input); Object.assign(d, { result }); assert.equal(result.active, 0); assert.equal(await admitted(f, privateUri), false);
}));
test("L17 unavailable encryption key refuses provisioning without external calls or binding", () => evidence("key-unavailable", async d => {
  const f = await fixture("key"), calls = transport.length, previous = process.env.SECRET_ENCRYPTION_KEY;
  delete process.env.SECRET_ENCRYPTION_KEY;
  try { await assert.rejects(ensureShopifyWebhookSubscriptions(f.input), /secret_encryption_key_missing/); }
  finally { process.env.SECRET_ENCRYPTION_KEY = previous; }
  Object.assign(d, { providerCalls: transport.length - calls }); assert.equal(transport.length, calls); assert.equal((await f.ref.get()).data()?.shopifyWebhookBinding, undefined);
}));
test("L17 revocation after registration but before final proof commit does not restore binding", () => evidence("revoke-at-proof-commit", async d => {
  const f = await fixture("proof_revoke"); let once = false;
  intercept = async (host, query) => {
    if (host !== f.input.shopDomain || !query.includes("AltumWebhookSubscriptionCreate") || once) return null;
    once = true; const raw = JSON.stringify({ myshopify_domain: host }), response = await uninstall(new Request("https://altum-fixture.invalid/api/integrations/commerce/shopify/uninstall", { method: "POST", body: raw,
      headers: { "x-shopify-topic": "app/uninstalled", "x-shopify-hmac-sha256": createHmac("sha256", process.env.SHOPIFY_CLIENT_SECRET!).update(raw).digest("base64") } }));
    assert.equal(response.status, 200); return null;
  };
  await assert.rejects(ensureShopifyWebhookSubscriptions(f.input), /REVOKED|AUTHORIZATION_CHANGED/); const row = (await f.ref.get()).data()!;
  Object.assign(d, { once, status: row.status, connectionStatus: row.connectionStatus, bindingPresent: Boolean(row.shopifyWebhookBinding) });
  assert(once); assert.equal(row.status, "paused"); assert.equal(row.connectionStatus, "revoked"); assert.equal(row.shopifyWebhookBinding, undefined); assert.equal(row.apiCredentials, undefined);
}));
after(async () => { globalThis.fetch = originalFetch; await appendFile(process.env.L01_EVIDENCE! + "/lab/l17-provisioning-transport.jsonl", JSON.stringify({ run, transport, allProviderCallsFictitious: true }) + "\n"); await adminDb.terminate(); });
