const invalid = () => new Error("COMMERCE_SHOPIFY_PRODUCT_ID_INVALID");

/** Normalize product identity only; other providers and legacy opaque IDs retain their contracts. */
export function canonicalShopifyProductId(value: unknown): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0)) throw invalid();
  const id = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!id || id.length > 180) throw invalid();
  const gid = /^gid:\/\/shopify\/Product\/([^/?#]+)$/.exec(id);
  const numeric = gid && /^[0-9]+$/.test(gid[1]) ? gid[1] : /^[0-9]+$/.test(id) ? id : null;
  if (numeric !== null) {
    const normalized = BigInt(numeric).toString();
    if (normalized === "0") throw invalid();
    return `gid://shopify/Product/${normalized}`;
  }
  // A GraphQL ID is opaque. Preserve a Product GID without a numeric
  // equivalent exactly; never infer an unrelated REST identifier from it.
  if (gid) return id;
  if (id.startsWith("gid:") || id.includes("/")) throw invalid();
  return id;
}

export function verifiedShopifyProductId(normalizedId: string, payload: unknown) {
  const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const root = record(payload), nested = record(root.data || root.payload || root.resource);
  const body = Object.keys(nested).length ? nested : root;
  const product = Object.keys(record(body.product)).length ? record(body.product) : body;
  if (typeof product.id === "number" && (!Number.isSafeInteger(product.id) || product.id <= 0)) throw invalid();
  const canonical = canonicalShopifyProductId(normalizedId);
  if (product.admin_graphql_api_id != null && canonicalShopifyProductId(product.admin_graphql_api_id) !== canonical) {
    throw new Error("COMMERCE_SHOPIFY_PRODUCT_ID_CONTRADICTION");
  }
  return canonical;
}

export function equivalentShopifyProductIds(left: string, right: string) {
  try { return canonicalShopifyProductId(left) === canonicalShopifyProductId(right); }
  catch { return false; }
}
