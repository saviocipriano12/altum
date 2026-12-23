import { assertSafeCommerceUrl, cleanCommerceText, commerceFetchJson, CommerceProviderHttpError } from "@/lib/server/commerce/http";
import { CommerceReadDeferred } from "@/lib/commerce-resource-deferred";
import type { CommerceProvider, CommerceSyncEvent } from "@/lib/server/commerce/types";
import { commerceJsonPayload } from "@/lib/commerce-payload";
import { queryShopifyLiveCatalog, queryShopifyCatalogAliases } from "@/lib/shopify-live-catalog";
import { canonicalShopifyProductId } from "@/lib/shopify-product-identity";
import { assertShopifyChildOrderBinding, canonicalShopifyResourceId, type ShopifyChildOrderReference } from "@/lib/shopify-order-identity";
import { queryShopifyVariantMedia } from "@/lib/shopify-variant-media";

type GraphqlResponse = { data?: Record<string, unknown>; errors?: Array<{ message?: string }> };

function shopDomain(storeUrl: string, storeId: string) {
  const raw = cleanCommerceText(storeId, 180) || cleanCommerceText(storeUrl, 400);
  if (!raw) throw new Error("commerce_shopify_domain_required");
  if (!raw.includes(".") && !raw.includes("/")) return `${raw}.myshopify.com`;
  return raw;
}

async function shopifyRequest(connection: Parameters<CommerceProvider["sync"]>[0]["connection"], accessToken: string, query: string, variables?: Record<string, unknown>, retryRead = false) {
  if (!accessToken) throw new Error("commerce_credentials_missing");
  const base = await assertSafeCommerceUrl(shopDomain(connection.storeUrl, connection.storeId), "myshopify.com").catch(error => {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (retryRead && ["EAI_AGAIN", "ENOTFOUND", "ECONNRESET", "ETIMEDOUT"].includes(code)) throw new CommerceReadDeferred();
    throw error;
  });
  const version = cleanCommerceText(process.env.SHOPIFY_ADMIN_API_VERSION, 20) || "2026-07";
  const url = new URL(`/admin/api/${version}/graphql.json`, base);
  const { data } = await commerceFetchJson<GraphqlResponse>(url, {
    method: "POST",
    ...(retryRead ? { redirect: "error" as const } : {}),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
    body: JSON.stringify({ query, ...(variables ? { variables } : {}) }),
  }).catch(error => {
    const transportFailure = error instanceof TypeError || error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    if (retryRead && (transportFailure || error instanceof CommerceProviderHttpError
      && [408, 425, 429, 500, 502, 503, 504].includes(error.providerStatus))) throw new CommerceReadDeferred();
    throw error;
  });
  if (data.errors?.length) throw new Error(`commerce_provider_request_failed:${data.errors[0]?.message || "GraphQL error"}`);
  return data.data || {};
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nodes(value: unknown) {
  if (Array.isArray(value)) return value.map(record);
  const source = record(value);
  return Array.isArray(source.nodes) ? source.nodes.map(record) : [];
}

function productPayload(product: Record<string, unknown>) {
  const variants = nodes(product.variants);
  const image = record(record(record(product.featuredMedia).preview).image);
  return {
    id: product.id,
    title: product.title,
    updated_at: product.updatedAt,
    body_html: product.descriptionHtml,
    product_type: product.productType,
    tags: product.tags,
    status: cleanCommerceText(product.status, 60).toLowerCase(),
    variants_complete: record(record(product.variants).pageInfo).hasNextPage === false,
    image: image.url || "",
    variants: variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      price: variant.price,
      inventory_quantity: variant.inventoryQuantity,
      sellable_online_quantity: variant.sellableOnlineQuantity,
      inventory_policy: cleanCommerceText(variant.inventoryPolicy).toLowerCase(),
      available_for_sale: variant.availableForSale,
    })),
  };
}

/** Hydration returns a fresh authoritative snapshot. The caller records it as
 * a separate sync occurrence, never under the notification's older clock. */
export async function fetchShopifyProductSnapshot(input: {
  connection: Parameters<CommerceProvider["sync"]>[0]["connection"];
  credentials: Parameters<CommerceProvider["sync"]>[0]["credentials"];
  productId: string;
}) {
  const id = canonicalShopifyProductId(input.productId);
  if (!id.startsWith("gid://shopify/Product/")) throw new Error("commerce_shopify_product_gid_required");
  const data = await shopifyRequest(input.connection, input.credentials.accessToken || "", `query AltumProductSnapshot($id: ID!) {
    product(id: $id) { id updatedAt title descriptionHtml productType tags status
      featuredMedia { preview { image { url } } }
      variants(first: 50) { pageInfo { hasNextPage } nodes { id sku price inventoryQuantity sellableOnlineQuantity inventoryPolicy availableForSale } }
    }
  }`, { id });
  const product = record(data.product);
  if (!product.id || canonicalShopifyProductId(product.id) !== id) throw new Error("commerce_shopify_product_snapshot_missing_or_mismatch");
  return commerceJsonPayload(record(productPayload(product)));
}

function orderPayload(order: Record<string, unknown>) {
  const customer = record(order.customer);
  const shipping = record(order.shippingAddress);
  const money = record(record(order.totalPriceSet).shopMoney);
  const fulfillment = nodes(order.fulfillments)[0] || {};
  const tracking = nodes(fulfillment.trackingInfo)[0] || {};
  const journey = record(order.customerJourneySummary);
  const lastVisit = record(journey.lastVisit);
  const firstVisit = record(journey.firstVisit);
  const visit = Object.keys(lastVisit).length ? lastVisit : firstVisit;
  const utm = record(visit.utmParameters);
  const items = nodes(order.lineItems).map((item) => ({
    id: record(item.product).id,
    product_id: record(item.product).id,
    name: item.name,
    quantity: item.quantity,
    sku: item.sku,
    price: record(record(item.originalUnitPriceSet).shopMoney).amount,
  }));
  return {
    id: order.id,
    name: order.name,
    created_at: order.createdAt,
    updated_at: order.updatedAt,
    cancelled_at: order.cancelledAt || null,
    financial_status: order.displayFinancialStatus,
    fulfillment_status: order.displayFulfillmentStatus,
    total_price: money.amount,
    currency: money.currencyCode,
    customer: { id: customer.id, name: customer.displayName, email: customer.email, phone: customer.phone || shipping.phone },
    line_items: items,
    tracking_number: tracking.number,
    tracking_url: tracking.url,
    attribution: {
      source: utm.source || visit.source || "",
      medium: utm.medium || "",
      campaign: utm.campaign || "",
      content: utm.content || "",
      term: utm.term || "",
      landing_page: visit.landingPage || "",
      referrer: visit.referrerUrl || "",
    },
  };
}

export const SHOPIFY_ORDER_DELIVERY_QUERY = `query AltumOrderDelivery($id: ID!) {
  order(id: $id) {
    id cancelledAt displayFinancialStatus displayFulfillmentStatus
    fulfillmentsCount { count precision }
    fulfillments(first: 100) { id status displayStatus requiresShipping deliveredAt }
  }
}`;

export type ShopifyOrderDelivery =
  | { status: "delivered"; deliveredAtMs: number; fulfillmentIds: string[] }
  | { status: "awaiting_delivery" | "ineligible" | "unverified" };

export async function readShopifyOrderDelivery(input: {
  connection: Parameters<CommerceProvider["sync"]>[0]["connection"];
  credentials: Parameters<CommerceProvider["sync"]>[0]["credentials"];
  externalOrderId: string;
}): Promise<ShopifyOrderDelivery> {
  const id = canonicalShopifyResourceId(input.externalOrderId, "Order");
  const payload = await shopifyRequest(input.connection, input.credentials.accessToken || "",
    SHOPIFY_ORDER_DELIVERY_QUERY, { id }, true);
  const order = record(payload.order);
  if (order.id !== id || !("cancelledAt" in order) || !order.displayFinancialStatus || !order.displayFulfillmentStatus) {
    return { status: "unverified" };
  }
  if (order.cancelledAt || ["REFUNDED", "PARTIALLY_REFUNDED", "VOIDED"].includes(String(order.displayFinancialStatus))) {
    return { status: "ineligible" };
  }
  if (order.displayFinancialStatus !== "PAID" || order.displayFulfillmentStatus !== "FULFILLED") {
    return { status: "awaiting_delivery" };
  }
  const count = record(order.fulfillmentsCount);
  const fulfillments = nodes(order.fulfillments);
  if (!Array.isArray(order.fulfillments) || count.precision !== "EXACT" || count.count !== fulfillments.length ||
      !fulfillments.length || new Set(fulfillments.map((item) => item.id)).size !== fulfillments.length ||
      fulfillments.some((item) => !/^gid:\/\/shopify\/Fulfillment\/[^/?#\s]+$/.test(String(item.id)) ||
        typeof item.requiresShipping !== "boolean" || typeof item.status !== "string")) {
    return { status: "unverified" };
  }
  const shipments = fulfillments.filter((item) => item.status !== "CANCELLED" && item.requiresShipping === true);
  if (!shipments.length) return { status: "ineligible" };
  if (shipments.some((item) => item.status !== "SUCCESS" || item.displayStatus !== "DELIVERED")) {
    return { status: "awaiting_delivery" };
  }
  const dates = shipments.map((item) => typeof item.deliveredAt === "string" ? Date.parse(item.deliveredAt) : NaN);
  if (dates.some((value) => !Number.isFinite(value) || value <= 0)) return { status: "unverified" };
  return { status: "delivered", deliveredAtMs: Math.max(...dates), fulfillmentIds: shipments.map((item) => String(item.id)).sort() };
}

/** A child notification is not an order snapshot or proof of a money movement.
 * Read the current order and prove the child's parent on the same store. */
export async function fetchShopifyChildOrderSnapshot(input: {
  connection: Parameters<CommerceProvider["sync"]>[0]["connection"];
  credentials: Parameters<CommerceProvider["sync"]>[0]["credentials"];
  reference: ShopifyChildOrderReference;
}) {
  const data = await shopifyRequest(input.connection, input.credentials.accessToken || "", `query AltumChildOrderSnapshot($childId: ID!, $orderId: ID!) {
    node(id: $childId) { __typename
      ... on Refund { id order { id } }
      ... on Fulfillment { id order { id } }
    }
    order(id: $orderId) { id legacyResourceId name createdAt updatedAt cancelledAt
      displayFinancialStatus displayFulfillmentStatus totalPriceSet { shopMoney { amount currencyCode } }
      customer { id displayName email phone } shippingAddress { phone }
      customerJourneySummary { firstVisit { source landingPage referrerUrl utmParameters { source medium campaign content term } }
        lastVisit { source landingPage referrerUrl utmParameters { source medium campaign content term } } }
      fulfillments(first: 100) { id trackingInfo(first: 10) { number url } }
      fulfillmentsCount { count precision }
      lineItems(first: 50) { pageInfo { hasNextPage } nodes { name quantity sku product { id } originalUnitPriceSet { shopMoney { amount } } } }
    }
  }`, { childId: input.reference.childId, orderId: input.reference.orderId }, true);
  const order = record(data.order);
  assertShopifyChildOrderBinding(input.reference, data.node, order);
  const count = record(order.fulfillmentsCount).count;
  const fulfillments = nodes(order.fulfillments);
  if (record(record(order.lineItems).pageInfo).hasNextPage !== false || !Number.isSafeInteger(count)
    || record(order.fulfillmentsCount).precision !== "EXACT"
    || Number(count) < 0 || Number(count) !== fulfillments.length
    || fulfillments.some(item => !Array.isArray(item.trackingInfo) || item.trackingInfo.length >= 10)
    || !["AUTHORIZED", "EXPIRED", "PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED", "PENDING", "REFUNDED", "VOIDED"].includes(String(order.displayFinancialStatus))
    || typeof order.updatedAt !== "string" || !Number.isFinite(Date.parse(order.updatedAt))) {
    throw new Error("commerce_shopify_parent_order_snapshot_incomplete");
  }
  // Keep cancellation visible: a later payment observation cannot reopen it.
  return commerceJsonPayload({ ...orderPayload(order), cancelled_at: order.cancelledAt || null });
}

function abandonedCheckoutPayload(checkout: Record<string, unknown>) {
  const customer = record(checkout.customer);
  return {
    id: checkout.id,
    completed_at: checkout.completedAt,
    created_at: checkout.createdAt,
    updated_at: checkout.updatedAt,
    abandoned_checkout_url: checkout.abandonedCheckoutUrl,
    customer: {
      id: customer.id,
      first_name: customer.firstName,
      last_name: customer.lastName,
      email: customer.email,
    },
  };
}

export const shopifyProvider: CommerceProvider = {
  id: "shopify",
  label: "Shopify",
  capabilities: ["products", "orders", "carts", "tracking"],
  capabilityMatrix: {
    catalog_products: "available",
    product_variants: "partial",
    inventory_aggregate: "partial",
    inventory_by_location: "planned",
    customers: "partial",
    orders: "partial",
    payments: "partial",
    fulfillments: "partial",
    tracking: "available",
    // A refund is emitted by REFUNDS_CREATE and is normalized into the order
    // lifecycle. Returns remain separate because Shopify return workflows are
    // merchant- and app-specific.
    refunds: "partial",
    returns: "planned",
    abandoned_checkouts: "available",
    webhooks: "available",
    api_sync: "available",
  },
  credentialFields: ["accessToken"],
  async lookupCatalogAliases({ connection, credentials, aliases, titleTerms }) {
    return queryShopifyCatalogAliases({ connectionId: connection.id, aliases, titleTerms },
      (document, variables) => shopifyRequest(connection, credentials.accessToken || "", document, variables));
  },
  async lookupCatalog({ connection, credentials, query, productId, browse }) {
    return queryShopifyLiveCatalog({ connectionId: connection.id, query, productId, browse },
      (document, variables) => shopifyRequest(connection, credentials.accessToken || "", document, variables));
  },
  async lookupVariantMedia({ connection, credentials, productId, variantId }) {
    return queryShopifyVariantMedia({ connectionId: connection.id, productId, variantId },
      (document, variables) => shopifyRequest(connection, credentials.accessToken || "", document, variables));
  },
  async lookupProductMedia({ connection, credentials, productId }) {
    const { queryShopifyProductMedia } = await import("@/lib/shopify-variant-media");
    return queryShopifyProductMedia({ connectionId: connection.id, productId },
      (document, variables) => shopifyRequest(connection, credentials.accessToken || "", document, variables));
  },
  async testConnection({ connection, credentials }) {
    const data = await shopifyRequest(connection, credentials.accessToken || "", "query AltumShop { shop { name } }");
    return { ok: true, accountLabel: cleanCommerceText(record(data.shop).name, 180), detail: "Admin GraphQL API conectada." };
  },
  async sync({ connection, credentials, limit }) {
    const pageSize = Math.max(1, Math.min(limit, 50));
    const data = await shopifyRequest(connection, credentials.accessToken || "", `query AltumCommerceSync {
      products(first: ${pageSize}, sortKey: UPDATED_AT, reverse: true) {
        nodes { id updatedAt title descriptionHtml productType tags status featuredMedia { preview { image { url } } } variants(first: 50) { pageInfo { hasNextPage } nodes { id sku price inventoryQuantity sellableOnlineQuantity inventoryPolicy availableForSale } } }
      }
      orders(first: ${Math.min(pageSize, 30)}, sortKey: UPDATED_AT, reverse: true) {
        nodes { id name createdAt updatedAt cancelledAt displayFinancialStatus displayFulfillmentStatus totalPriceSet { shopMoney { amount currencyCode } } customer { id displayName email phone } shippingAddress { phone } customerJourneySummary { firstVisit { source landingPage referrerUrl utmParameters { source medium campaign content term } } lastVisit { source landingPage referrerUrl utmParameters { source medium campaign content term } } } fulfillments(first: 10) { trackingInfo(first: 10) { number url } } lineItems(first: 50) { nodes { name quantity sku product { id } originalUnitPriceSet { shopMoney { amount } } } } }
      }
    }`);
    const products = nodes(data.products);
    const orders = nodes(data.orders);
    let carts: Record<string, unknown>[] = [];
    const warnings: string[] = [];

    // Some older Shopify staff installations have read_orders but not the
    // abandoned-checkout permission. Keep catalog and order sync healthy and
    // make the limitation visible instead of failing the whole operation.
    try {
      const checkoutData = await shopifyRequest(connection, credentials.accessToken || "", `query AltumAbandonedCheckouts {
      abandonedCheckouts(first: ${Math.min(pageSize, 30)}, query: "status:open", reverse: true) {
        nodes { id abandonedCheckoutUrl completedAt createdAt updatedAt customer { id firstName lastName email } }
      }
    }`);
      carts = nodes(checkoutData.abandonedCheckouts);
    } catch (error) {
      console.warn("Shopify abandoned-checkout sync unavailable:", error);
      warnings.push("shopify_abandoned_checkouts_unavailable");
    }
    const events: CommerceSyncEvent[] = [
      ...products.map((product) => ({ topic: "products/update", externalEventId: `sync:product:${cleanCommerceText(product.id, 180)}`, payload: productPayload(product) })),
      ...orders.map((order) => ({ topic: "orders/update", externalEventId: `sync:order:${cleanCommerceText(order.id, 180)}`, payload: orderPayload(order) })),
      ...carts.map((cart) => ({ topic: "checkouts/abandoned", externalEventId: `sync:checkout:${cleanCommerceText(cart.id, 180)}`, payload: abandonedCheckoutPayload(cart) })),
    ];
    return {
      events: events.map((event) => ({ ...event, payload: commerceJsonPayload(record(event.payload)) })),
      products: products.length, orders: orders.length, carts: carts.length, warnings,
    };
  },
};
