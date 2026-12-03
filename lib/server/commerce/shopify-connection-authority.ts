import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizeShopifyStore } from "@/lib/shopify-connection";

type Row = Record<string, unknown>;
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stable(item)]));
  return value;
}
export function shopifyAuthorityDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
}
export function shopifyTopicCallbackToken(secret: string, topic: string) {
  return createHmac("sha256", secret).update(topic).digest("hex");
}
/** Security generation, not updatedAt/lastSyncAt: observation updates do not
 * revoke a worker, but explicit lifecycle/credential changes do. */
export function shopifyConnectionLease(connectionId: string, row: Row) {
  const shop = normalizeShopifyStore(row.storeId);
  if (row.provider !== "shopify" || row.status !== "active" || row.connectionStatus === "revoked" || !shop || typeof row.tenantId !== "string" || !row.tenantId) throw new Error("SHOPIFY_CONNECTION_REVOKED_OR_INVALID");
  return shopifyAuthorityDigest([connectionId, row.tenantId, shop, row.apiCredentials || null, row.webhookSecret || null,
    row.authorizationVersion || null, row.oauthManaged === true]);
}

export function matchesShopifyConnectionLease(connectionId: string, tenantId: string,
  row: Row | undefined, expected: string | undefined): boolean {
  if (!expected || row?.tenantId !== tenantId) return false;
  try { return shopifyConnectionLease(connectionId, row) === expected; }
  catch { return false; }
}
export async function assertShopifyConnectionLease(tx: FirebaseFirestore.Transaction, connectionId: string, tenantId: string, expected: string) {
  const row = (await tx.get(adminDb.collection("ecommerce_connections").doc(connectionId))).data();
  if (!row || row.tenantId !== tenantId || !expected || shopifyConnectionLease(connectionId, row) !== expected) throw new Error("SHOPIFY_CONNECTION_AUTHORIZATION_CHANGED");
  return row;
}
export function verifyShopifyCallbackBinding(connectionId: string, tenantId: string, connection: Row, req: Request) {
  try {
    const binding = connection.shopifyWebhookBinding as Row | undefined;
    const lease = shopifyConnectionLease(connectionId, connection), url = new URL(req.url);
    const token = url.searchParams.get("origin") || "", topic = req.headers.get("x-shopify-topic") || "";
    const topicKey = topic.toUpperCase().replaceAll("/", "_");
    const digests = binding?.topicTokenDigests as Row | undefined;
    const subscriptionIds = binding?.subscriptionIds as Row | undefined;
    if (!binding || binding.version !== 1 || binding.lease !== lease || binding.shopDomain !== normalizeShopifyStore(connection.storeId)
      || connection.tenantId !== tenantId || typeof binding.shopId !== "string" || !binding.shopId.startsWith("gid://shopify/Shop/")
      || !/^[a-f0-9]{64}$/.test(token) || typeof binding.tokenDigest !== "string" || !/^[a-f0-9]{64}$/.test(binding.tokenDigest)
      || !Array.isArray(binding.topics) || !binding.topics.includes(topicKey) || typeof digests?.[topicKey] !== "string"
      || typeof subscriptionIds?.[topicKey] !== "string" || !/^gid:\/\/shopify\/WebhookSubscription\/[^/?#\s]+$/.test(String(subscriptionIds[topicKey]))
      || req.headers.get("x-altum-event") || req.headers.get("x-altum-event-id")
      || req.headers.get("x-shopify-shop-domain") !== binding.shopDomain) return false;
    const expected = String(digests[topicKey]);
    return /^[a-f0-9]{64}$/.test(expected) && timingSafeEqual(Buffer.from(shopifyAuthorityDigest(token)), Buffer.from(expected));
  } catch { return false; }
}
