/** Derive storage facts from the admitted payload without rewriting a frozen
 * occurrence's legacy normalization during recovery. */
type Row = Record<string, unknown>;
function row(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}; }
function present(value: Row, names: string[]) { return names.find(name => Object.hasOwn(value, name)); }
function number(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const parsed = Number(value); return Number.isFinite(parsed) ? parsed : null;
}
function quantity(value: unknown) { const parsed = number(value); return parsed !== null && Number.isSafeInteger(parsed) ? parsed : null; }
function values(value: unknown) { return Array.isArray(value) ? value.map(row) : Array.isArray(row(value).nodes) ? (row(value).nodes as unknown[]).map(row) : []; }
export function commerceProductFacts(payload: unknown, topic: string, provider: string, previousStatus?: string) {
  const outer = row(payload), nested = row(outer.data || outer.payload || outer.resource);
  const body = Object.keys(nested).length ? nested : outer;
  const product = Object.keys(row(body.product)).length ? row(body.product) : body;
  const deleted = /(?:^|[/.])(delete|deleted|removed)$/.test(topic.toLowerCase());
  const variantsValue = product.variants ?? product.skus ?? product.variations, variants = values(variantsValue);
  const named = [product.title, product.name, product.productName].some(value => typeof value === "string" && value.trim().length > 0);
  const described = present(product, ["body_html", "description", "short_description"]) !== undefined;
  const priced = [product, ...variants].some(value => ["price", "sale_price", "regular_price"].some(key => number(value[key]) !== null));
  const identified = present(product, ["id", "product_id", "productId", "admin_graphql_api_id"]) !== undefined;
  const kind = deleted ? "deleted" : named && priced && identified ? described ? "snapshot" : "patch" : "reduced";
  const status = typeof product.status === "string" ? product.status.toLowerCase() : previousStatus || "active";
  const active = ["active", "publish", "published", "available", "enabled"].includes(status) && product.published !== false &&
    product.stock_status !== "outofstock" && !(variants.length === 1 && variants[0].available_for_sale === false);
  const incomplete = product.variantsComplete === false || product.variants_complete === false || row(row(variantsValue).pageInfo).hasNextPage === true;
  const locationSpecific = ["inventory_levels", "inventoryLevels", "locations", "stock_locations"].some(key => Object.hasOwn(product, key)) ||
    variants.some(value => ["inventory_levels", "locations", "stock_locations"].some(key => Object.hasOwn(value, key)));
  const directKey = present(product, ["inventory_quantity", "stock_quantity", "stock"]);
  const variantKey = variants.length === 1 ? present(variants[0], ["sellable_online_quantity", "sellableOnlineQuantity", "inventory_quantity", "inventoryQuantity", "stock_quantity", "stock"]) : undefined;
  const direct = directKey ? quantity(product[directKey]) : null, variant = variantKey ? quantity(variants[0][variantKey]) : null;
  const contradictory = direct !== null && variant !== null && direct !== variant;
  const known = !incomplete && !locationSpecific && !contradictory && variants.length <= 1;
  const inventoryQuantity = known ? directKey ? direct : variant : null;
  const basis = inventoryQuantity === null ? "unknown" : directKey ? "product" : "single_variant";
  const first = variants[0] || {};
  const backorderConfirmed = inventoryQuantity !== null && inventoryQuantity <= 0 && active && (
    provider === "shopify" && first.inventory_policy === "continue" && first.available_for_sale === true ||
    provider === "woocommerce" && product.backorders_allowed === true && product.stock_status === "onbackorder");
  const availability = kind === "deleted" || !active ? "unavailable" : inventoryQuantity === null ? "unknown"
    : inventoryQuantity > 0 ? "available" : backorderConfirmed ? "backorder" : "unavailable";
  const fields = { name: ["title", "name", "productName"], description: ["body_html", "description", "short_description"],
    sku: ["sku"], category: ["product_type", "categoryName", "category", "vendor"], tags: ["tags"],
    imageUrl: ["image", "images", "pictures"], currency: ["currency"], status: ["status", "published_scope", "state", "published"] };
  const providedFields = Object.entries(fields).filter(([field, keys]) => present(product, keys) !== undefined ||
    ["sku", "currency"].includes(field) && variants.some(value => present(value, field === "sku" ? ["sku", "barcode"] : ["currency"]) !== undefined)).map(([field]) => field);
  return { kind, providedFields, inventoryQuantity, active, automaticOfferEligible: availability === "available" || availability === "backorder",
    inventoryFacts: { protocolVersion: 1, quantity: inventoryQuantity, basis, availability, backorderConfirmed,
      reason: incomplete ? "incomplete_variants" : locationSpecific ? "noncomparable_locations" : contradictory ? "contradictory_quantity"
        : variants.length > 1 ? "multiple_variants_require_selection" : inventoryQuantity === null ? "quantity_unknown" : "provider_quantity" } };
}

export function importedBackorderConfirmed(value: unknown) {
  const data = row(value), facts = row(data.inventoryFacts);
  return data.source === "ecommerce" && typeof data.sourceConnectionId === "string" && Boolean(data.sourceConnectionId) &&
    facts.protocolVersion === 1 && facts.backorderConfirmed === true && facts.availability === "backorder" &&
    typeof facts.quantity === "number" && facts.quantity <= 0 && facts.quantity === data.inventoryQuantity;
}
