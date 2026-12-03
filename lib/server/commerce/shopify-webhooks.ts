import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { randomBytes } from "node:crypto";
import { encryptSecret, decryptSecret } from "@/app/lib/server/secret-crypto";
import { normalizeShopifyStore } from "@/lib/shopify-connection";
import { readCommerceCredentials } from "@/lib/server/commerce/registry";
import { assertShopifyConnectionLease, shopifyAuthorityDigest, shopifyConnectionLease, shopifyTopicCallbackToken } from "@/lib/server/commerce/shopify-connection-authority";

const SHOPIFY_COMMERCE_TOPICS = [
  "APP_UNINSTALLED",
  "PRODUCTS_CREATE",
  "PRODUCTS_UPDATE",
  "PRODUCTS_DELETE",
  "CHECKOUTS_CREATE",
  "CHECKOUTS_UPDATE",
  "ORDERS_CREATE",
  "ORDERS_PAID",
  "ORDERS_CANCELLED",
  "ORDERS_UPDATED",
  "FULFILLMENTS_CREATE",
  "FULFILLMENTS_UPDATE",
  "REFUNDS_CREATE",
] as const;

type ShopifyTopic = (typeof SHOPIFY_COMMERCE_TOPICS)[number];
type GraphqlPayload = {
  data?: Record<string, unknown>;
  errors?: Array<{ message?: string }>;
};

function clean(value: unknown, max = 1000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function subscriptionId(value: unknown) {
  const id = clean(value, 300);
  return /^gid:\/\/shopify\/WebhookSubscription\/[^/?#\s]+$/.test(id) ? id : "";
}

async function graphql(input: {
  shopDomain: string;
  accessToken: string;
  query: string;
  variables?: Record<string, unknown>;
}) {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(input.shopDomain)) throw new Error("shopify_webhook_domain_invalid");
  const apiVersion = clean(process.env.SHOPIFY_ADMIN_API_VERSION, 20) || "2026-07";
  const response = await fetch(`https://${input.shopDomain}/admin/api/${apiVersion}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": input.accessToken,
    },
    body: JSON.stringify({ query: input.query, variables: input.variables || {} }),
    cache: "no-store",
    redirect: "error",
  });
  const payload = (await response.json().catch(() => ({}))) as GraphqlPayload;
  if (!response.ok) throw new Error(`shopify_webhook_http_${response.status}`);
  if (payload.errors?.length) throw new Error("shopify_webhook_graphql_rejected");
  return payload.data || {};
}

export async function ensureShopifyWebhookSubscriptions(input: {
  tenantId: string;
  connectionId: string;
  shopDomain: string;
  accessToken: string;
  appBaseUrl: string;
}) {
  const ref = adminDb.collection("ecommerce_connections").doc(input.connectionId);
  const connection = (await ref.get()).data();
  if (!connection || connection.tenantId !== input.tenantId) throw new Error("shopify_webhook_connection_mismatch");
  const lease = shopifyConnectionLease(input.connectionId, connection);
  if (input.shopDomain !== normalizeShopifyStore(connection.storeId)
    || readCommerceCredentials(connection.apiCredentials).accessToken !== input.accessToken || !input.accessToken) throw new Error("shopify_webhook_credentials_mismatch");
  const identity = record((await graphql({ ...input, query: `query AltumShopIdentity { shop { id myshopifyDomain } }` })).shop);
  if (identity.myshopifyDomain !== input.shopDomain || !clean(identity.id).startsWith("gid://shopify/Shop/")) throw new Error("shopify_webhook_shop_identity_mismatch");
  const binding = await adminDb.runTransaction(async tx => {
    const current = await assertShopifyConnectionLease(tx, input.connectionId, input.tenantId, lease);
    const existing = record(current.shopifyWebhookBinding);
    if (existing.version === 1 && existing.lease === lease && existing.shopId === identity.id && existing.shopDomain === input.shopDomain) {
      const token = decryptSecret(existing.tokenCipher);
      if (/^[a-f0-9]{64}$/.test(token) && shopifyAuthorityDigest(token) === existing.tokenDigest) return { token, tokenDigest: shopifyAuthorityDigest(token) };
    }
    const token = randomBytes(32).toString("hex");
    const row = { version: 1, lease, shopId: identity.id, shopDomain: input.shopDomain, tokenCipher: encryptSecret(token), tokenDigest: shopifyAuthorityDigest(token), topics: [] };
    tx.update(ref, { shopifyWebhookBinding: row });
    return { ...row, token };
  });
  const callback = new URL(`/api/webhooks/ecommerce/shopify`, input.appBaseUrl);
  if (callback.protocol !== "https:" || callback.username || callback.password) throw new Error("shopify_webhook_callback_invalid");
  callback.searchParams.set("tenantId", input.tenantId);
  callback.searchParams.set("connectionId", input.connectionId);
  const publicUri = callback.toString();
  const uninstallUri = new URL("/api/integrations/commerce/shopify/uninstall", input.appBaseUrl).toString();

  const listed = await graphql({
    shopDomain: input.shopDomain,
    accessToken: input.accessToken,
    query: `query AltumWebhookSubscriptions($topics: [WebhookSubscriptionTopic!]) {
      webhookSubscriptions(first: 100, topics: $topics) { nodes { id topic uri } }
    }`,
    variables: { topics: SHOPIFY_COMMERCE_TOPICS },
  });
  const nodes = Array.isArray(record(listed.webhookSubscriptions).nodes)
    ? record(listed.webhookSubscriptions).nodes as Array<Record<string, unknown>>
    : [];
  const existing = new Map(
    nodes
      .filter(node => subscriptionId(node.id))
      .map((node) => [`${clean(node.topic, 100)}|${clean(node.uri, 2000)}`, subscriptionId(node.id)])
  );

  const created: ShopifyTopic[] = [];
  const alreadyPresent: ShopifyTopic[] = [];
  const failed: Array<{ topic: ShopifyTopic; error: string }> = [];
  const confirmed: Record<string, string> = {};
  for (const topic of SHOPIFY_COMMERCE_TOPICS) {
    await adminDb.runTransaction(tx => assertShopifyConnectionLease(tx, input.connectionId, input.tenantId, lease));
    const topicCallback = new URL(callback);
    topicCallback.searchParams.set("origin", shopifyTopicCallbackToken(binding.token, topic));
    const topicUri = topic === "APP_UNINSTALLED" ? uninstallUri : topicCallback.toString();
    if (existing.has(`${topic}|${topicUri}`)) {
      confirmed[topic] = existing.get(`${topic}|${topicUri}`)!;
      alreadyPresent.push(topic);
      continue;
    }
    try {
      const data = await graphql({
        shopDomain: input.shopDomain,
        accessToken: input.accessToken,
        query: `mutation AltumWebhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
            webhookSubscription { id topic uri }
            userErrors { field message }
          }
        }`,
        variables: { topic, subscription: { uri: topicUri } },
      });
      const mutation = record(data.webhookSubscriptionCreate);
      const userErrors = Array.isArray(mutation.userErrors) ? mutation.userErrors as Array<Record<string, unknown>> : [];
      if (userErrors.length) throw new Error("shopify_webhook_create_rejected");
      const subscription = record(mutation.webhookSubscription);
      if (!subscriptionId(subscription.id) || subscription.topic !== topic || subscription.uri !== topicUri) throw new Error("shopify_webhook_create_response_mismatch");
      confirmed[topic] = subscriptionId(subscription.id);
      created.push(topic);
    } catch {
      // Provider errors can echo the callback credential. Persist a stable code.
      failed.push({ topic, error: "shopify_webhook_create_failed" });
    }
  }

  const attempt = {
    uri: publicUri,
    requested: SHOPIFY_COMMERCE_TOPICS.length,
    attemptActive: created.length + alreadyPresent.length,
    created,
    alreadyPresent,
    failed,
  };
  return adminDb.runTransaction(async tx => {
    const current = await assertShopifyConnectionLease(tx, input.connectionId, input.tenantId, lease);
    if (record(current.shopifyWebhookBinding).tokenDigest !== binding.tokenDigest) throw new Error("shopify_webhook_binding_changed");
    // A transient failure is not evidence that a peer's confirmed registration
    // vanished. Merge confirmations only within the same nonce/lease generation.
    const prior = record(record(current.shopifyWebhookBinding).subscriptionIds);
    const subscriptionIds = Object.fromEntries(Object.entries({ ...prior, ...confirmed }).filter(([topic, id]) =>
      SHOPIFY_COMMERCE_TOPICS.includes(topic as ShopifyTopic) && subscriptionId(id)));
    const activeTopics = Object.keys(subscriptionIds).filter(topic => topic !== "APP_UNINSTALLED");
    const result = { ...attempt, active: Object.keys(subscriptionIds).length };
    tx.update(ref, { "shopifyWebhookBinding.topics": activeTopics,
      "shopifyWebhookBinding.subscriptionIds": subscriptionIds,
      "shopifyWebhookBinding.topicTokenDigests": Object.fromEntries(activeTopics.map(topic => [topic, shopifyAuthorityDigest(shopifyTopicCallbackToken(binding.token, topic))])),
      webhookProvisioning: result, webhookProvisionedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return result;
  });
}
