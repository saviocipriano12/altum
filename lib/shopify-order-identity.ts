type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const invalid = () => new Error("COMMERCE_SHOPIFY_ORDER_RESOURCE_ID_INVALID");
type Resource = "Order" | "Refund" | "Fulfillment" | "Customer";

/** REST and GraphQL representations of one resource have one identity. Never
 * infer an Order from the identifier of a Refund or Fulfillment. */
export function canonicalShopifyResourceId(value: unknown, resource: Resource): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0)) throw invalid();
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!text || text.length > 180) throw invalid();
  const gid = /^gid:\/\/shopify\/([^/]+)\/([^\s/?#]+)$/.exec(text);
  if (gid && gid[1] !== resource) throw invalid();
  const suffix = gid ? gid[2] : text;
  if (!gid && !/^[0-9]+$/.test(suffix)) throw invalid();
  if (/^[0-9]+$/.test(suffix)) {
    const numeric = BigInt(suffix).toString();
    if (numeric === "0") throw invalid();
    return `gid://shopify/${resource}/${numeric}`;
  }
  return text;
}

/** Preserve the existing numeric REST storage contract while unifying new
 * GraphQL observations. An opaque Order GID never gets a fabricated REST ID. */
export function shopifyOrderStorageId(value: unknown): string {
  const canonical = canonicalShopifyResourceId(value, "Order");
  return /^gid:\/\/shopify\/Order\/([0-9]+)$/.exec(canonical)?.[1] || canonical;
}

function comparableResourceId(value: unknown, resource: Resource) {
  try { return canonicalShopifyResourceId(value, resource); }
  catch {
    // Preexisting connector/test records can have exact opaque identifiers.
    // Keep equality only; never infer a GID or a different resource from them.
    if (typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,179}$/.test(value)
      && !value.startsWith("gid:") && !/^[0-9]+$/.test(value)) return `legacy:${resource}:${value}`;
    throw invalid();
  }
}

export function equivalentShopifyOrderIds(first: unknown, second: unknown): boolean {
  try { return comparableResourceId(first, "Order") === comparableResourceId(second, "Order"); }
  catch { return false; }
}

export function equivalentShopifyCustomerIds(first: unknown, second: unknown): boolean {
  if (first === "" && second === "") return true;
  try { return comparableResourceId(first, "Customer") === comparableResourceId(second, "Customer"); }
  catch { return false; }
}

function storageCandidates(value: unknown, resource: "Order" | "Customer"): string[] {
  const canonical = comparableResourceId(value, resource);
  if (canonical.startsWith("legacy:")) return [String(value)];
  const numeric = /^gid:\/\/shopify\/[^/]+\/([0-9]+)$/.exec(canonical)?.[1];
  return [...new Set([numeric || canonical, canonical])];
}
export const shopifyOrderStorageCandidates = (value: unknown) => storageCandidates(value, "Order");
export const shopifyCustomerStorageCandidates = (value: unknown) => value === "" ? [] : storageCandidates(value, "Customer");

function childOrderKind(topic: unknown): "Refund" | "Fulfillment" | null {
  const canonical = String(topic).trim().toLowerCase().replace(/^(refunds|fulfillments)_(create|update)$/, "$1/$2");
  return canonical === "refunds/create" ? "Refund" : ["fulfillments/create", "fulfillments/update"].includes(canonical) ? "Fulfillment" : null;
}
export function isShopifyChildOrderTopic(topic: unknown) {
  return childOrderKind(topic) !== null;
}

/** Historical admitted normalization is immutable. Its legacy child-as-order
 * field must never become authority for a financial or commercial operation. */
export function readBusinessShopifyOrder(source: { topic?: unknown; normalized?: { order?: Row | null } }) {
  return isShopifyChildOrderTopic(source.topic) ? null : source.normalized?.order || null;
}

function uniqueIdentity(values: unknown[], resource: Resource) {
  const present = values.filter(value => value !== undefined && value !== null);
  if (!present.length) throw invalid();
  const ids = present.map(value => canonicalShopifyResourceId(value, resource));
  if (new Set(ids).size !== 1) throw new Error("COMMERCE_SHOPIFY_ORDER_RESOURCE_ID_CONTRADICTION");
  return ids[0];
}

export type ShopifyChildOrderReference = { kind: "Refund" | "Fulfillment"; childId: string; orderId: string; storageOrderId: string };
export function shopifyChildOrderReference(topic: string, payload: unknown): ShopifyChildOrderReference | null {
  const kind = childOrderKind(topic);
  if (!kind) return null;
  const envelope = row(payload), inner = row(envelope.data || envelope.payload || envelope.resource);
  const body = Object.keys(inner).length ? inner : envelope;
  const nested = row(kind === "Refund" ? body.refund : body.fulfillment), child = Object.keys(nested).length ? nested : body;
  const parent = row(child.order);
  const childId = uniqueIdentity([child.id, child.admin_graphql_api_id], kind);
  const orderId = uniqueIdentity([child.order_id, child.orderId, parent.id, parent.admin_graphql_api_id], "Order");
  return { kind, childId, orderId, storageOrderId: shopifyOrderStorageId(orderId) };
}

/** Provider hydration must prove both resource type and the child's parent;
 * the claimed order_id and a body HMAC alone do not prove that relationship. */
export function assertShopifyChildOrderBinding(reference: ShopifyChildOrderReference, child: unknown, order: unknown) {
  const c = row(child), o = row(order);
  if (c.__typename !== reference.kind || uniqueIdentity([c.id], reference.kind) !== reference.childId
    || uniqueIdentity([row(c.order).id], "Order") !== reference.orderId
    || uniqueIdentity([o.id, o.legacyResourceId], "Order") !== reference.orderId) throw new Error("COMMERCE_SHOPIFY_CHILD_ORDER_BINDING_MISMATCH");
}
