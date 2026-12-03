import { verifiedShopifyProductId, equivalentShopifyProductIds } from "@/lib/shopify-product-identity";
import { commerceProductFacts } from "@/lib/commerce-product-facts";
import crypto from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { withCommercialTaskIndex } from "@/lib/crm-task-index";
import { normalizePhone } from "@/app/lib/server/phone";
import { decryptSecret, encryptSecret, hasStoredSecret, maskStoredSecret } from "@/app/lib/server/secret-crypto";
import { recordInboundLead } from "@/lib/server/lead-intake";
import { upsertContactProfile } from "@/lib/server/contact-profile";
import { setLeadPipelineStageWithEffects } from "@/lib/server/crm/stage-transition";
import { dispatchLeadConversionEvents } from "@/lib/server/pixels/conversions";
import { commerceProviderMeta, connectionConfigFromDoc, hasCommerceCredentials, readCommerceCredentials } from "@/lib/server/commerce/registry";
import type { CommerceSyncEvent } from "@/lib/server/commerce/types";
import { verifyNativeCommerceWebhook } from "@/lib/server/commerce/webhook-security";
import { fetchNuvemshopWebhookResource } from "@/lib/server/commerce/providers/nuvemshop";
import { fetchShopifyProductSnapshot, fetchShopifyChildOrderSnapshot } from "@/lib/server/commerce/providers/shopify";
import { equivalentShopifyOrderIds, readBusinessShopifyOrder, isShopifyChildOrderTopic, shopifyChildOrderReference } from "@/lib/shopify-order-identity";
import { resolveShopifyOrderTarget } from "@/lib/server/commerce/shopify-order-target";
import { CommerceReadDeferred } from "@/lib/commerce-resource-deferred";
import { deriveEcommerceOrderJourney, isPaidEcommerceJourneyState } from "@/lib/ecommerce-journey";
import { normalizeEcommerceAgentRollout, type EcommerceAgentRollout } from "@/lib/ecommerce-agent-policy";
import { recommendEcommerceRelatedOffer, type EcommerceOfferRecommendation } from "@/lib/ecommerce-recommendation";
import { recordNativeGrowthEvent } from "@/lib/server/growth/record-event";
import { commitShopifyLeadProjection, type EcommerceProjectionInput } from "@/lib/server/crm/ecommerce-projection";
import { commerceSnapshotDigest } from "@/lib/server/commerce/event-identity";
import { admitShopifyOccurrence, runShopifyOccurrence, readAuthorizedShopifyOccurrence } from "@/lib/server/commerce/shopify-occurrence";
import { shopifyConnectionLease, verifyShopifyCallbackBinding } from "@/lib/server/commerce/shopify-connection-authority";
import { createShopifyCommercialAction } from "@/lib/server/commerce/shopify-action-authority";
import { commerceResourceClock } from "@/lib/commerce-event-clock";
import { withCommerceResourceTurn } from "@/lib/server/commerce/resource-turn";
import { decideProviderEventOrder, type ProviderClock, type ProviderFact, type ProviderOrderDecision } from "@/lib/provider-event-order";

export const ECOMMERCE_PROVIDERS = ["shopify", "nuvemshop", "woocommerce", "vtex", "tray", "loja_integrada", "checkout_externo"] as const;

export type EcommerceProvider = (typeof ECOMMERCE_PROVIDERS)[number];
export type EcommerceConnectionStatus = "draft" | "active" | "paused" | "error";
export type EcommerceSyncMode = "webhook" | "api" | "manual";
export type EcommerceActionType = "purchase_confirmation" | "tracking_available" | "abandoned_cart_recovery" | "post_purchase_upsell";

export type EcommerceAutomationTemplate = {
  enabled: boolean;
  templateName: string;
  languageCode: string;
  params: string[];
};

export type EcommerceAutomationSettings = {
  autoSendEnabled: boolean;
  agent: EcommerceAgentRollout;
  purchaseConfirmation: EcommerceAutomationTemplate;
  trackingAvailable: EcommerceAutomationTemplate;
  abandonedCartRecovery: EcommerceAutomationTemplate;
  postPurchaseUpsell: EcommerceAutomationTemplate;
};

export type EcommerceConnectionInput = {
  provider?: unknown;
  displayName?: unknown;
  storeUrl?: unknown;
  storeId?: unknown;
  status?: unknown;
  syncMode?: unknown;
  notes?: unknown;
  credentials?: unknown;
};

type NormalizedProduct = {
  externalProductId: string;
  name: string;
  description: string;
  sku: string;
  category: string;
  tags: string[];
  priceFrom: number | null;
  priceTo: number | null;
  currency: string;
  imageUrl: string;
  status: string;
  inventoryQuantity: number | null;
};

type NormalizedOrder = {
  externalOrderId: string;
  orderNumber: string;
  customerExternalId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  totalPrice: number | null;
  currency: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  trackingCode: string;
  trackingUrl: string;
  checkoutUrl: string;
  purchasedProductNames: string[];
  items: Array<{ name: string; quantity: number; sku: string; productId: string; price: number | null }>;
  orderedAt: string | null;
  attribution: {
    source: string;
    medium: string;
    campaign: string;
    content: string;
    term: string;
    landingPage: string;
    referrer: string;
    gclid: string;
    fbclid: string;
  };
};

type NormalizedCart = {
  externalCartId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  totalPrice: number | null;
  currency: string;
  status: "abandoned" | "recovered" | "open";
  checkoutUrl: string;
  productNames: string[];
  lastActivityAt: string | null;
};

type NormalizedWebhookEvent = {
  topic: string;
  externalEventId: string;
  product?: NormalizedProduct;
  order?: NormalizedOrder;
  cart?: NormalizedCart;
};

const DEFAULT_AUTOMATION_SETTINGS: EcommerceAutomationSettings = {
  autoSendEnabled: false,
  agent: normalizeEcommerceAgentRollout({}, false),
  purchaseConfirmation: {
    enabled: true,
    templateName: "compra_confirmada_altum",
    languageCode: "pt_BR",
    params: ["{{nome}}", "{{pedido}}"],
  },
  trackingAvailable: {
    enabled: true,
    templateName: "rastreio_disponivel_altum",
    languageCode: "pt_BR",
    params: ["{{nome}}", "{{pedido}}", "{{rastreio}}"],
  },
  abandonedCartRecovery: {
    enabled: true,
    templateName: "recuperar_carrinho_altum",
    languageCode: "pt_BR",
    params: ["{{nome}}", "{{produtos}}", "{{checkout_url}}"],
  },
  postPurchaseUpsell: {
    enabled: false,
    templateName: "pos_compra_altum",
    languageCode: "pt_BR",
    params: ["{{nome}}", "{{produtos}}", "{{oferta_recomendada}}"],
  },
};

const PROVIDER_LABELS: Record<EcommerceProvider, string> = {
  shopify: "Shopify",
  nuvemshop: "Nuvemshop",
  woocommerce: "WooCommerce",
  vtex: "VTEX",
  tray: "Tray",
  loja_integrada: "Loja Integrada",
  checkout_externo: "Checkout externo",
};

function clean(value: unknown, max = 300) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanTemplateName(value: unknown, fallback: string) {
  return clean(value, 120).replace(/\s+/g, "_").toLowerCase() || fallback;
}

function parseParamList(value: unknown, fallback: string[]) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/\n|;|\|/g)
      : fallback;
  return source.map((item) => clean(item, 160)).filter(Boolean).slice(0, 20);
}

function templateFromRaw(value: unknown, fallback: EcommerceAutomationTemplate): EcommerceAutomationTemplate {
  const raw = safeRecord(value);
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    templateName: cleanTemplateName(raw.templateName, fallback.templateName),
    languageCode: clean(raw.languageCode, 24) || fallback.languageCode,
    params: parseParamList(raw.params, fallback.params),
  };
}

function normalize(value: unknown, max = 300) {
  return clean(value, max)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function safeRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function nestedOrSelf(value: unknown, fallback: Record<string, unknown>) {
  const nested = safeRecord(value);
  return Object.keys(nested).length ? nested : fallback;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function firstRecord(value: unknown) {
  return safeRecord(list(value)[0]);
}

function numberValue(value: unknown) {
  const parsed = Number(String(value ?? "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function intValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function dateIso(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "object" && "toDate" in value && typeof (value as { toDate?: unknown }).toDate === "function") {
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function queryParam(urlValue: unknown, key: string) {
  const raw = clean(urlValue, 1200);
  if (!raw) return "";
  try {
    return clean(new URL(raw).searchParams.get(key), 300);
  } catch {
    return "";
  }
}

function headerValue(headers: Headers, names: string[]) {
  for (const name of names) {
    const value = clean(headers.get(name), 500);
    if (value) return value;
  }
  return "";
}

function hashId(parts: Array<unknown>) {
  return crypto
    .createHash("sha256")
    .update(parts.map((part) => clean(part, 500)).join("|"))
    .digest("hex")
    .slice(0, 32);
}

async function writeEcommerceLeadProjection(input: Omit<EcommerceProjectionInput, "sourceEventId"> & { provider: EcommerceProvider; sourceEventId?: string }) {
  if (input.provider === "shopify") return commitShopifyLeadProjection({ ...input,
    sourceEventId: input.sourceEventId || hashId([input.tenantId, input.connectionId, input.eventId]),
  });
  // Other providers retain their previous path; they are not homologated here.
  const ref = adminDb.collection("leads").doc(input.leadId);
  const eventId = hashId([input.tenantId, input.connectionId, input.eventId, input.kind === "order" ? "order_journey" : input.kind]);
  return Promise.all([
    ref.set({ ...input.patch, ...(Array.isArray(input.patch.tags) ? { tags: FieldValue.arrayUnion(...input.patch.tags) } : {}) }, { merge: true }),
    ref.collection("events").doc(eventId).set(input.eventData, { merge: true }),
  ]);
}

function actionDocId(input: { tenantId: string; connectionId: string; type: string; externalId: string }) {
  return hashId([input.tenantId, input.connectionId, input.type, input.externalId]);
}

function storeSecret(value: string) {
  try {
    return encryptSecret(value);
  } catch {
    return value;
  }
}

function readSecret(value: unknown) {
  try {
    return decryptSecret(value);
  } catch {
    return "";
  }
}

function normalizeStoreUrl(value: unknown) {
  const raw = clean(value, 400);
  if (!raw) return "";
  try {
    const url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname}`.replace(/\/$/, "");
  } catch {
    return raw.replace(/\/$/, "");
  }
}

function normalizeStatus(value: unknown): EcommerceConnectionStatus {
  const normalized = normalize(value, 40);
  if (normalized === "active" || normalized === "paused" || normalized === "error") return normalized;
  return "draft";
}

function normalizeSyncMode(value: unknown): EcommerceSyncMode {
  const normalized = normalize(value, 40);
  if (normalized === "api" || normalized === "manual") return normalized;
  return "webhook";
}

function topicHas(topic: string, words: string[]) {
  const normalized = normalize(topic, 200);
  return words.some((word) => normalized.includes(word));
}

function tagsFrom(value: unknown) {
  if (Array.isArray(value)) return value.map((item) => clean(item, 60)).filter(Boolean).slice(0, 20);
  return clean(value, 500)
    .split(/,|;/g)
    .map((item) => clean(item, 60))
    .filter(Boolean)
    .slice(0, 20);
}

function priceRangeFromVariants(variants: unknown[]) {
  const prices = variants
    .map((item) => numberValue(safeRecord(item).price || safeRecord(item).sale_price || safeRecord(item).regular_price))
    .filter((item): item is number => typeof item === "number");
  if (!prices.length) return { priceFrom: null, priceTo: null };
  return { priceFrom: Math.min(...prices), priceTo: Math.max(...prices) };
}

function normalizeProduct(payload: Record<string, unknown>): NormalizedProduct | null {
  const product = nestedOrSelf(payload.product, payload);
  const variants = list(product.variants || product.skus || product.variations);
  const firstVariant = firstRecord(product.variants || product.skus || product.variations);
  const firstImage = firstRecord(product.images || product.pictures);
  const category = safeRecord(product.category);
  const externalProductId =
    clean(product.id || product.product_id || product.productId || product.admin_graphql_api_id, 180) ||
    clean(firstVariant.product_id || firstVariant.productId, 180);
  const name = clean(product.title || product.name || product.productName, 180);
  if (!externalProductId && !name) return null;

  const range = priceRangeFromVariants(variants);
  const directPrice = numberValue(product.price || product.sale_price || product.regular_price || firstVariant.price);
  return {
    externalProductId: externalProductId || hashId([name, product.sku, product.slug]),
    name: name || `Produto ${externalProductId}`,
    description: clean(product.body_html || product.description || product.short_description, 1200),
    sku: clean(product.sku || firstVariant.sku || firstVariant.barcode, 120),
    category: clean(product.product_type || product.categoryName || category.name || product.vendor, 120),
    tags: tagsFrom(product.tags),
    priceFrom: range.priceFrom ?? directPrice,
    priceTo: range.priceTo ?? directPrice,
    currency: clean(product.currency || firstVariant.currency, 20) || "BRL",
    imageUrl: clean(product.image || safeRecord(product.image).src || firstImage.src || firstImage.url, 800),
    status: clean(product.status || product.published_scope || product.state, 60) || "active",
    inventoryQuantity: intValue(product.inventory_quantity || firstVariant.inventory_quantity || firstVariant.stock),
  };
}

function normalizeOrderItems(value: unknown) {
  return list(value).map((item) => {
    const row = safeRecord(item);
    return {
      name: clean(row.name || row.title || row.product_name, 180),
      quantity: intValue(row.quantity || row.qty) || 1,
      sku: clean(row.sku || row.variant_sku, 120),
      productId: clean(row.product_id || row.productId || row.id, 180),
      price: numberValue(row.price || row.unit_price || row.total),
    };
  }).filter((item) => item.name || item.productId);
}

function firstText(value: unknown, max = 800) {
  if (Array.isArray(value)) {
    return value.map((item) => clean(item, max)).find(Boolean) || "";
  }
  return clean(value, max);
}

function normalizeOrder(payload: Record<string, unknown>, topic = ""): NormalizedOrder | null {
  const order = nestedOrSelf(payload.order, payload);
  const customer = safeRecord(order.customer || order.client || order.billing);
  const shipping = safeRecord(order.shipping || order.shipping_address);
  const firstFulfillment = firstRecord(order.fulfillments || order.shipments || order.shipping_lines);
  const attribution = safeRecord(order.attribution || order.customer_journey_summary || order.customerJourneySummary);
  const lastVisit = safeRecord(attribution.last_visit || attribution.lastVisit);
  const firstVisit = safeRecord(attribution.first_visit || attribution.firstVisit);
  const visit = Object.keys(lastVisit).length ? lastVisit : Object.keys(firstVisit).length ? firstVisit : attribution;
  const utm = safeRecord(visit.utm_parameters || visit.utmParameters || attribution.utm);
  const landingPage = clean(visit.landing_page || visit.landingPage || attribution.landing_page || attribution.landingPage, 800);
  const referrer = clean(visit.referrer || visit.referrer_url || visit.referrerUrl || attribution.referrer, 800);
  const items = normalizeOrderItems(order.line_items || order.items || order.products);
  const externalOrderId = clean(order.id || order.order_id || order.orderId || order.number, 180);
  if (!externalOrderId && !items.length) return null;
  const refunds = list(order.refunds || order.refund_transactions || order.refundTransactions);
  const normalizedTopic = normalize(topic, 180);
  const cancellationDetected = Boolean(order.cancelled_at || order.cancelledAt || order.cancel_reason || order.cancelReason);
  const refundDetected = refunds.length > 0 || topicHas(normalizedTopic, ["refund", "reembolso", "estorno"]);
  const rawFinancialStatus = clean(order.financial_status || order.payment_status || order.paymentStatus, 80);
  const rawStatus = clean(order.status || order.order_status || order.state, 80) || "created";
  const refundTotal = refunds.reduce<number>((sum, item) => {
    const row = safeRecord(item);
    return sum + (numberValue(row.amount || row.total || row.refund_amount) || 0);
  }, 0);
  const totalPrice = numberValue(order.total_price || order.total || order.value || order.amount);
  const fullRefund = refundDetected && (!refundTotal || !totalPrice || refundTotal >= totalPrice);

  return {
    externalOrderId: externalOrderId || hashId([order.number, customer.email, order.total_price]),
    orderNumber: clean(order.name || order.number || order.order_number || order.code, 120),
    customerExternalId: clean(customer.id || customer.customer_id || customer.customerId, 180),
    customerName: clean(customer.name || `${clean(customer.first_name, 80)} ${clean(customer.last_name, 80)}`.trim(), 180),
    customerEmail: clean(customer.email || order.email || shipping.email, 180),
    customerPhone: clean(customer.phone || customer.phone_number || order.phone || shipping.phone, 80),
    totalPrice,
    currency: clean(order.currency || order.currency_code, 20) || "BRL",
    status: cancellationDetected ? "cancelled" : fullRefund ? "refunded" : rawStatus,
    paymentStatus: fullRefund ? "refunded" : refundDetected ? "partially_refunded" : rawFinancialStatus,
    fulfillmentStatus: clean(order.fulfillment_status || order.shipping_status || order.fulfillmentStatus, 80),
    // Shopify REST sends tracking_numbers/tracking_urls as arrays. GraphQL
    // sync uses a scalar; accepting both keeps webhook and API sync equivalent.
    trackingCode: firstText(
      order.tracking_number || order.trackingCode || firstFulfillment.tracking_number || firstFulfillment.tracking_numbers || firstFulfillment.code,
      180
    ),
    trackingUrl: firstText(
      order.tracking_url || firstFulfillment.tracking_url || firstFulfillment.tracking_urls || firstFulfillment.url,
      800
    ),
    checkoutUrl: clean(order.checkout_url || order.order_status_url || order.url, 800),
    purchasedProductNames: items.map((item) => item.name).filter(Boolean).slice(0, 20),
    items,
    orderedAt: dateIso(order.created_at || order.createdAt || order.date_created),
    attribution: {
      source: clean(visit.source || attribution.source, 180),
      medium: clean(utm.medium || attribution.medium, 180),
      campaign: clean(utm.campaign || attribution.campaign, 240),
      content: clean(utm.content || attribution.content, 240),
      term: clean(utm.term || attribution.term, 240),
      landingPage,
      referrer,
      gclid: clean(utm.gclid || attribution.gclid, 300) || queryParam(landingPage, "gclid") || queryParam(referrer, "gclid"),
      fbclid: clean(utm.fbclid || attribution.fbclid, 300) || queryParam(landingPage, "fbclid") || queryParam(referrer, "fbclid"),
    },
  };
}

function ecommerceCustomerKey(input: Pick<NormalizedOrder, "customerExternalId" | "customerEmail" | "customerPhone">) {
  return clean(input.customerExternalId, 180) || clean(input.customerEmail, 180).toLowerCase() || normalizePhone(input.customerPhone) || "";
}

async function commitEcommerceOrderAndCustomer(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  order: NormalizedOrder;
  sourceEventId: string;
  assertResource?: (tx: FirebaseFirestore.Transaction) => Promise<void>;
  resourceTurnReceipt?: string;
}) {
  const orderRef = adminDb.collection("ecommerce_orders").doc(hashId([input.tenantId, input.connectionId, input.order.externalOrderId]));
  const connectionRef = adminDb.collection("ecommerce_connections").doc(input.connectionId);
  const customerKey = ecommerceCustomerKey(input.order);
  const ref = customerKey ? adminDb.collection("ecommerce_customers").doc(hashId([input.tenantId, input.connectionId, customerKey])) : null;
  return adminDb.runTransaction(async tx => {
    await input.assertResource?.(tx);
    if (input.provider === "shopify") {
      const source = await readAuthorizedShopifyOccurrence(tx, input.sourceEventId, input.tenantId);
      if (source.connectionId !== input.connectionId || !equivalentShopifyOrderIds(readBusinessShopifyOrder(source)?.externalOrderId, input.order.externalOrderId)) throw new Error("SHOPIFY_ORDER_SOURCE_MISMATCH");
    } else {
      const connection = (await tx.get(connectionRef)).data();
      if (!connection || connection.tenantId !== input.tenantId || normalizeEcommerceProvider(connection.provider) !== input.provider || normalizeStatus(connection.status) === "paused") throw new Error("ecommerce_order_connection_changed");
    }
    const orderSnapshot = await tx.get(orderRef);
    const existingOrder = orderSnapshot.data();
    if (existingOrder && (existingOrder.tenantId !== input.tenantId || existingOrder.connectionId !== input.connectionId || existingOrder.provider !== input.provider || existingOrder.externalOrderId !== input.order.externalOrderId)) throw new Error("ecommerce_order_identity_changed");
    const snapshot = ref ? await tx.get(ref) : null;
    const current = snapshot?.data() || {};
    if (snapshot?.exists && (current.tenantId !== input.tenantId || current.connectionId !== input.connectionId || current.provider !== input.provider || current.customerKey !== customerKey)) throw new Error("ecommerce_customer_identity_changed");
    const previousJourneyState = clean(existingOrder?.journeyState, 60);
    const journey = deriveEcommerceOrderJourney(input.order);
    const previouslyPaid = isPaidEcommerceJourneyState(previousJourneyState);
    // Read the order state inside the same transaction that applies its delta.
    // Replays and competing lifecycle events cannot both claim one transition.
    const purchaseDelta = journey.paid && !previouslyPaid ? 1 : journey.terminal && previouslyPaid ? -1 : 0;
    const revenueDelta = purchaseDelta * Math.max(0, input.order.totalPrice || 0);
    const countBefore = Math.max(0, Number(current.totalOrders || 0));
    const valueBefore = Math.max(0, Number(current.lifetimeValue || 0));
    // Revenue changes only on a commercial state transition. This prevents a
    // pending order, a delivery update, or a repeated webhook from inflating LTV.
    const totalOrders = Math.max(0, countBefore + purchaseDelta);
    const lifetimeValue = Math.max(0, valueBefore + revenueDelta);
    const priorProducts = Array.isArray(current.recentProductNames) ? current.recentProductNames.map((item) => clean(item, 180)) : [];
    const recentProductNames = purchaseDelta > 0
      ? Array.from(new Set([...input.order.purchasedProductNames, ...priorProducts].filter(Boolean))).slice(0, 30)
      : priorProducts;
    const orderedAt = input.order.orderedAt || new Date().toISOString();
    const priorOrderedAt = clean(current.lastOrderedAt, 80);
    const isLatest = !priorOrderedAt || new Date(orderedAt).getTime() >= new Date(priorOrderedAt).getTime();
    const summary = {
      id: ref?.id || "",
      customerKey,
      totalOrders,
      lifetimeValue,
      lastOrderId: isLatest ? input.order.externalOrderId : clean(current.lastOrderId, 180),
      lastOrderNumber: isLatest ? input.order.orderNumber : clean(current.lastOrderNumber, 120),
      lastOrderedAt: isLatest ? orderedAt : priorOrderedAt,
      recentProductNames,
      customerName: input.order.customerName || clean(current.customerName, 180),
      customerEmail: input.order.customerEmail || clean(current.customerEmail, 180),
      customerPhone: input.order.customerPhone || clean(current.customerPhone, 80),
    };

    // All reads are complete before the first write. Existing counters are not
    // rebuilt or migrated; legacy journey state retains its current meaning.
    if (ref && snapshot) {
      tx.set(ref, {
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        provider: input.provider,
        ...summary,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: snapshot.exists ? current.createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    tx.set(orderRef, {
      tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider,
      ...input.order, journeyState: journey.state, accountingProtocolVersion: 1,
      accountingSourceEventId: input.sourceEventId, ...(input.resourceTurnReceipt ? { resourceTurnReceipt: input.resourceTurnReceipt } : {}),
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: orderSnapshot.exists ? existingOrder?.createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
    }, { merge: true });
    if (!orderSnapshot.exists) tx.update(connectionRef, { orderCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() });
    return { previousJourneyState, customerProfile: ref ? summary : null };
  });
}

function comparableCatalogValue(value: unknown) {
  return clean(value, 240)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Resolves a recommendation only from a real, tenant-owned catalog relation. */
async function resolveOrderCatalogRecommendation(input: {
  tenantId: string;
  connectionId: string;
  order: NormalizedOrder;
}): Promise<EcommerceOfferRecommendation | null> {
  if (!input.order.items.length) return null;
  const docs = await adminDb.collection("kb_docs")
    .where("tenantId", "==", input.tenantId)
    .limit(400)
    .get();
  const offers = docs.docs.map((doc) => ({ id: doc.id, data: doc.data() as Record<string, unknown> }));
  const itemIds = new Set(input.order.items.map((item) => clean(item.productId, 180)).filter(Boolean));
  const itemSkus = new Set(input.order.items.map((item) => comparableCatalogValue(item.sku)).filter(Boolean));
  const itemNames = new Set(input.order.items.map((item) => comparableCatalogValue(item.name)).filter(Boolean));
  const purchasedOfferIds = offers
    .filter(({ data }) => {
      const sourceKey = clean(data.sourceKey, 240);
      const sourceProductId = sourceKey.startsWith(`ecommerce:${input.connectionId}:`)
        ? sourceKey.slice(`ecommerce:${input.connectionId}:`.length)
        : "";
      return itemIds.has(sourceProductId)
        || data.sourceProvider === "shopify" && Boolean(sourceProductId) && [...itemIds].some(id => equivalentShopifyProductIds(id, sourceProductId))
        || itemSkus.has(comparableCatalogValue(data.sku))
        || itemNames.has(comparableCatalogValue(data.productName));
    })
    .map(({ id }) => id);
  return recommendEcommerceRelatedOffer({ purchasedOfferIds, offers });
}

function normalizeCart(payload: Record<string, unknown>, topic: string): NormalizedCart | null {
  const cart = nestedOrSelf(payload.cart || payload.checkout || payload.abandoned_checkout, payload);
  const customer = safeRecord(cart.customer || cart.client || cart.billing);
  const items = normalizeOrderItems(cart.line_items || cart.items || cart.products);
  const externalCartId = clean(cart.id || cart.cart_id || cart.checkout_id || cart.token, 180);
  if (!externalCartId && !items.length) return null;
  const recovered = Boolean(cart.completed_at || cart.completedAt) || topicHas(topic, ["recovered", "recover", "recuperado"]);
  const abandoned = topicHas(topic, ["abandoned", "abandono", "carrinho"]);
  return {
    externalCartId: externalCartId || hashId([customer.email, cart.total_price, cart.updated_at]),
    customerName: clean(customer.name || `${clean(customer.first_name, 80)} ${clean(customer.last_name, 80)}`.trim(), 180),
    customerEmail: clean(customer.email || cart.email, 180),
    customerPhone: clean(customer.phone || cart.phone, 80),
    totalPrice: numberValue(cart.total_price || cart.total || cart.value || cart.amount),
    currency: clean(cart.currency || cart.currency_code, 20) || "BRL",
    status: recovered ? "recovered" : abandoned ? "abandoned" : "open",
    checkoutUrl: clean(cart.checkout_url || cart.abandoned_checkout_url || cart.abandonedCheckoutUrl || cart.recovery_url || cart.url, 800),
    productNames: items.map((item) => item.name).filter(Boolean).slice(0, 20),
    lastActivityAt: dateIso(cart.updated_at || cart.updatedAt || cart.created_at),
  };
}

async function createLeadTask(input: {
  tenantId: string;
  leadId: string;
  key: string;
  title: string;
  priority: "low" | "medium" | "high";
  dueInMinutes: number;
  source: string;
  metadata?: Record<string, unknown>;
}) {
  const taskRef = adminDb.collection("lead_tasks").doc(hashId([input.tenantId, input.leadId, input.key]));
  const snap = await taskRef.get();
  if (snap.exists) return taskRef.id;

  await taskRef.set(withCommercialTaskIndex({
    tenantId: input.tenantId,
    leadId: input.leadId,
    title: input.title,
    type: "ecommerce",
    priority: input.priority,
    dueAt: new Date(Date.now() + input.dueInMinutes * 60_000),
    status: "pending",
    source: input.source,
    taskKey: input.key,
    metadata: input.metadata || {},
    createdBy: "ecommerce_webhook",
    createdByName: "Ecommerce",
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }));

  return taskRef.id;
}

async function createCommercialAction(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  type: "purchase_confirmation" | "tracking_available" | "abandoned_cart_recovery" | "post_purchase_upsell";
  leadId: string;
  externalId: string;
  title: string;
  detail: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  productNames: string[];
  amount: number | null;
  metadata?: Record<string, unknown>;
  sourceEventId?: string;
}) {
  const ref = adminDb.collection("ecommerce_commercial_actions").doc(
    actionDocId({
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      type: input.type,
      externalId: input.externalId,
    })
  );
  if (input.provider === "shopify") return createShopifyCommercialAction(ref, { ...input, metadata: input.metadata || {} });
  const snap = await ref.get();
  await ref.set(
    {
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      type: input.type,
      status: snap.exists ? clean(snap.data()?.status, 40) || "pending" : "pending",
      leadId: input.leadId,
      externalId: input.externalId,
      title: input.title,
      detail: input.detail,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerEmail: input.customerEmail,
      productNames: input.productNames,
      amount: input.amount,
      metadata: input.metadata || {},
      // Every pending action needs a concrete availability time. Besides making
      // the worker ordering deterministic, this prevents new actions from being
      // starved behind retries that are not due yet.
      nextAttemptAt: snap.exists ? snap.data()?.nextAttemptAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: snap.exists ? snap.data()?.createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return ref.id;
}

async function resolveLeadTask(input: {
  tenantId: string;
  leadId: string;
  key: string;
  reason: string;
}) {
  const ref = adminDb.collection("lead_tasks").doc(hashId([input.tenantId, input.leadId, input.key]));
  await adminDb.runTransaction(async tx => {
    const snap = await tx.get(ref), current = snap.data();
    if (!current || current.tenantId !== input.tenantId || current.leadId !== input.leadId || clean(current.status, 40) === "done") return;
    tx.update(ref, withCommercialTaskIndex({ status: "done", completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      updatedBy: "ecommerce_webhook", updatedByName: "Ecommerce", resolutionReason: input.reason }, current));
  });
}

async function resolveCommercialAction(input: {
  tenantId: string;
  connectionId: string;
  externalId: string;
  type: EcommerceActionType;
  status: "done" | "dismissed";
  reason: string;
}) {
  const ref = adminDb.collection("ecommerce_commercial_actions").doc(actionDocId(input));
  const snap = await ref.get();
  if (!snap.exists) return;
  const currentStatus = clean(snap.data()?.status, 40) || "pending";
  await ref.set({
    status: currentStatus === "pending" ? input.status : currentStatus,
    resolvedAt: snap.data()?.resolvedAt || FieldValue.serverTimestamp(),
    resolvedBy: snap.data()?.resolvedBy || "ecommerce_webhook",
    resolvedByName: snap.data()?.resolvedByName || "Ecommerce",
    resolutionReason: input.reason,
    businessOutcome: input.reason,
    businessOutcomeAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

async function syncOrderToCommercial(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  order: NormalizedOrder;
  eventId: string;
  sourceEventId: string;
  previousJourneyState?: string;
  customerProfile: Awaited<ReturnType<typeof commitEcommerceOrderAndCustomer>>["customerProfile"];
}) {
  const order = input.order;
  const journey = deriveEcommerceOrderJourney(order);
  const previouslyPaid = isPaidEcommerceJourneyState(input.previousJourneyState);
  const productText = order.purchasedProductNames.length ? order.purchasedProductNames.join(", ") : "produtos do pedido";
  const lead = await recordInboundLead({
    tenantId: input.tenantId,
    sourceType: "ecommerce_order",
    sourceId: `${input.connectionId}:${order.externalOrderId}`,
    sourceLabel: `${providerLabel(input.provider)} - pedido`,
    channel: "ecommerce",
    nome: order.customerName || "Cliente ecommerce",
    email: order.customerEmail,
    telefone: order.customerPhone,
    mensagem: `Pedido ${order.orderNumber || order.externalOrderId} recebido. Itens: ${productText}.`,
    tags: ["ecommerce", input.provider, journey.state, journey.shouldSendTracking ? "rastreio_disponivel" : ""],
    customFields: {
      ecommerce_provider: input.provider,
      ecommerce_connection_id: input.connectionId,
      ecommerce_order_id: order.externalOrderId,
      ecommerce_order_number: order.orderNumber,
      ecommerce_order_status: order.status,
      ecommerce_payment_status: order.paymentStatus,
      ecommerce_fulfillment_status: order.fulfillmentStatus,
      ecommerce_tracking_code: order.trackingCode,
      ecommerce_total: order.totalPrice ?? "",
      ecommerce_products: productText,
    },
    attribution: {
      source: order.attribution.source,
      medium: order.attribution.medium,
      campaign: order.attribution.campaign,
      content: order.attribution.content || productText,
      term: order.attribution.term,
      landingPage: order.attribution.landingPage,
      referrer: order.attribution.referrer,
      gclid: order.attribution.gclid,
      fbclid: order.attribution.fbclid,
      sourceLabel: `${providerLabel(input.provider)} - pedido`,
      channel: "ecommerce",
      sourceType: "ecommerce_order",
    },
    automationActorId: "ecommerce_webhook",
    automationActorName: "Ecommerce",
    preserveExistingAttribution: true,
    // A paid order is a purchase, not an inbound lead. Its own, order-keyed
    // conversion is dispatched below after the commercial state is persisted.
    skipLeadCreatedWorkflows: true,
  });
  const customerProfile = input.customerProfile;
  const catalogRecommendation = journey.shouldCreatePostPurchaseUpsell
    ? await resolveOrderCatalogRecommendation({
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      order,
    })
    : null;

  if (journey.paid) {
    await recordNativeGrowthEvent({
      tenantId: input.tenantId,
      eventId: `ecommerce_purchase:${input.connectionId}:${order.externalOrderId}`,
      name: "purchase_completed",
      externalId: lead.leadId,
      url: order.attribution.landingPage || order.checkoutUrl,
      path: order.attribution.landingPage || order.checkoutUrl,
      value: order.totalPrice || 0,
      currency: order.currency,
      properties: {
        provider: input.provider,
        orderId: order.externalOrderId,
        orderNumber: order.orderNumber,
      },
      attribution: order.attribution,
    });
  }
  if (journey.terminal && previouslyPaid) {
    await recordNativeGrowthEvent({
      tenantId: input.tenantId,
      eventId: `ecommerce_refund:${input.connectionId}:${order.externalOrderId}`,
      name: "purchase_refunded",
      externalId: lead.leadId,
      url: order.attribution.landingPage || order.checkoutUrl,
      path: order.attribution.landingPage || order.checkoutUrl,
      value: order.totalPrice || 0,
      currency: order.currency,
      properties: { provider: input.provider, orderId: order.externalOrderId, orderNumber: order.orderNumber },
      attribution: order.attribution,
    });
  }

  const orderTaskKey = (suffix: string) => `ecommerce_order:${order.externalOrderId}:${suffix}`;
  if (journey.paid) {
    await resolveLeadTask({
      tenantId: input.tenantId, leadId: lead.leadId, key: orderTaskKey("payment"), reason: "payment_confirmed",
    });
  }
  if (journey.shouldSendTracking || journey.state === "delivered") {
    await resolveLeadTask({
      tenantId: input.tenantId, leadId: lead.leadId, key: orderTaskKey("waiting_tracking"), reason: journey.state,
    });
  }
  if (journey.state === "delivered") {
    await Promise.all([
      resolveLeadTask({ tenantId: input.tenantId, leadId: lead.leadId, key: orderTaskKey("confirm"), reason: "delivered" }),
      resolveLeadTask({ tenantId: input.tenantId, leadId: lead.leadId, key: orderTaskKey("tracking"), reason: "delivered" }),
      resolveCommercialAction({ tenantId: input.tenantId, connectionId: input.connectionId, externalId: order.externalOrderId, type: "purchase_confirmation", status: "done", reason: "delivered" }),
      resolveCommercialAction({ tenantId: input.tenantId, connectionId: input.connectionId, externalId: order.externalOrderId, type: "tracking_available", status: "done", reason: "delivered" }),
    ]);
  }
  if (journey.terminal) {
    await Promise.all([
      ...["payment", "confirm", "tracking", "waiting_tracking"].map((suffix) => resolveLeadTask({
        tenantId: input.tenantId, leadId: lead.leadId, key: orderTaskKey(suffix), reason: journey.state,
      })),
      ...(["purchase_confirmation", "tracking_available", "post_purchase_upsell"] as EcommerceActionType[]).map((type) => resolveCommercialAction({
        tenantId: input.tenantId, connectionId: input.connectionId, externalId: order.externalOrderId,
        type, status: "dismissed", reason: journey.state,
      })),
    ]);
  }

  await Promise.all([
    upsertContactProfile({
      tenantId: input.tenantId,
      phone: order.customerPhone,
      email: order.customerEmail,
      leadId: lead.leadId,
      channel: "ecommerce",
      name: order.customerName,
    }),
    writeEcommerceLeadProjection({
      tenantId: input.tenantId, leadId: lead.leadId, connectionId: input.connectionId, provider: input.provider,
      eventId: input.eventId, sourceEventId: input.sourceEventId, kind: "order", externalId: order.externalOrderId,
      patch: {
        priority: order.trackingCode ? "medium" : "high",
        potentialValue: order.totalPrice ?? 0,
        valorPotencial: order.totalPrice ?? 0,
        commercialState: {
          lastEcommerceOrderId: order.externalOrderId,
          lastEcommerceOrderNumber: order.orderNumber,
          lastEcommerceProvider: input.provider,
          lastEcommerceAmount: order.totalPrice,
          lastEcommerceProducts: order.purchasedProductNames,
          lastEcommerceTrackingCode: order.trackingCode,
          lastEcommerceTrackingUrl: order.trackingUrl,
          lastEcommerceCheckoutUrl: order.checkoutUrl,
          lastEcommerceStatus: order.status,
          lastEcommercePaymentStatus: order.paymentStatus,
          lastEcommerceFulfillmentStatus: order.fulfillmentStatus,
          lastEcommerceJourneyState: journey.state,
          ecommerceCustomerId: customerProfile?.id || null,
          ecommerceCustomerOrders: customerProfile?.totalOrders ?? 1,
          ecommerceCustomerLifetimeValue: customerProfile?.lifetimeValue ?? order.totalPrice ?? 0,
          ecommerceCustomerRecentProducts: customerProfile?.recentProductNames || order.purchasedProductNames,
          ecommerceRecommendedOfferId: catalogRecommendation?.offerId || null,
          ecommerceRecommendedOfferName: catalogRecommendation?.offerName || null,
          ecommerceRecommendedOfferCheckoutUrl: catalogRecommendation?.checkoutUrl || null,
          ecommerceRecommendationRelation: catalogRecommendation?.relation || null,
          updatedAt: new Date().toISOString(),
        },
        tags: ["ecommerce", "cliente", input.provider, journey.state],
        updatedAt: FieldValue.serverTimestamp(),
      },
      eventData: {
      type: "ecommerce_order",
      title: journey.state === "payment_confirmed" ? "Pagamento confirmado" : journey.state === "delivered" ? "Pedido entregue" : journey.state === "shipped" ? "Pedido enviado" : journey.terminal ? "Pedido encerrado" : "Pedido recebido",
      detail: `Pedido ${order.orderNumber || order.externalOrderId} em ${providerLabel(input.provider)}. Itens: ${productText}.`,
      metadata: {
        connectionId: input.connectionId,
        provider: input.provider,
        orderId: order.externalOrderId,
        orderNumber: order.orderNumber,
        totalPrice: order.totalPrice,
        trackingCode: order.trackingCode,
        journeyState: journey.state,
        eventId: input.eventId,
      },
      createdAt: FieldValue.serverTimestamp(),
      },
    }),
  ]);

  if (journey.shouldConfirmPurchase) {
    await Promise.all([
      createCommercialAction({
        sourceEventId: input.sourceEventId,
        tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider,
        type: "purchase_confirmation", leadId: lead.leadId, externalId: order.externalOrderId,
        title: "Confirmar compra realizada",
        detail: `Confirmar pedido ${order.orderNumber || order.externalOrderId} e orientar o cliente sobre proximos passos.`,
        customerName: order.customerName, customerPhone: order.customerPhone, customerEmail: order.customerEmail,
        productNames: order.purchasedProductNames, amount: order.totalPrice,
        metadata: { orderNumber: order.orderNumber, checkoutUrl: order.checkoutUrl, journeyState: journey.state },
      }),
      createLeadTask({
        tenantId: input.tenantId, leadId: lead.leadId, key: `ecommerce_order:${order.externalOrderId}:confirm`,
        title: `Confirmar compra ${order.orderNumber || order.externalOrderId}`, priority: "medium", dueInMinutes: 120,
        source: "ecommerce_order", metadata: { provider: input.provider, orderId: order.externalOrderId, journeyState: journey.state },
      }),
    ]);
  } else if (journey.shouldFollowUpPayment) {
    await createLeadTask({
      tenantId: input.tenantId, leadId: lead.leadId, key: `ecommerce_order:${order.externalOrderId}:payment`,
      title: `Acompanhar pagamento ${order.orderNumber || order.externalOrderId}`, priority: "high", dueInMinutes: 60,
      source: "ecommerce_payment_pending", metadata: { provider: input.provider, orderId: order.externalOrderId, checkoutUrl: order.checkoutUrl },
    });
  }

  await setLeadPipelineStageWithEffects({
    tenantId: input.tenantId,
    leadId: lead.leadId,
    nextStage: journey.pipelineStage,
    actorId: "ecommerce_webhook",
    actorName: "Ecommerce",
    source: `ecommerce_${journey.state}`,
    metadata: {
      connectionId: input.connectionId,
      provider: input.provider,
      orderId: order.externalOrderId,
      orderNumber: order.orderNumber,
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      totalPrice: order.totalPrice,
      journeyState: journey.state,
    },
    skipConversionDispatch: true,
    ...(input.provider === "shopify" ? { orderSource: { id: input.sourceEventId, connectionId: input.connectionId, orderId: order.externalOrderId } } : {}),
  });

  if (journey.paid && !journey.terminal) {
    await dispatchLeadConversionEvents({
      tenantId: input.tenantId,
      leadId: lead.leadId,
      reason: "sale_won",
      conversionKey: `shopify:${input.connectionId}:${order.externalOrderId}`,
      conversionValue: order.totalPrice ?? 0,
      currency: order.currency,
      occurredAt: order.orderedAt || undefined,
      orderId: order.externalOrderId,
    }).catch((error) => {
      console.error("Falha ao enviar conversao de compra Shopify:", error);
    });
  }

  if (journey.shouldSendTracking) {
    await Promise.all([
      createCommercialAction({
        sourceEventId: input.sourceEventId,
        tenantId: input.tenantId,
        connectionId: input.connectionId,
        provider: input.provider,
        type: "tracking_available",
        leadId: lead.leadId,
        externalId: order.externalOrderId,
        title: "Enviar codigo de rastreio",
        detail: `Rastreio disponivel para o pedido ${order.orderNumber || order.externalOrderId}: ${order.trackingCode || order.trackingUrl}.`,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerEmail: order.customerEmail,
        productNames: order.purchasedProductNames,
        amount: order.totalPrice,
        metadata: { trackingCode: order.trackingCode, trackingUrl: order.trackingUrl },
      }),
      createLeadTask({
        tenantId: input.tenantId,
        leadId: lead.leadId,
        key: `ecommerce_order:${order.externalOrderId}:tracking`,
        title: `Enviar rastreio do pedido ${order.orderNumber || order.externalOrderId}`,
        priority: "high",
        dueInMinutes: 30,
        source: "ecommerce_tracking",
        metadata: { provider: input.provider, orderId: order.externalOrderId, trackingCode: order.trackingCode },
      }),
    ]);
  } else if (journey.shouldWaitForTracking) {
    await createLeadTask({
      tenantId: input.tenantId,
      leadId: lead.leadId,
      key: `ecommerce_order:${order.externalOrderId}:waiting_tracking`,
      title: `Acompanhar rastreio do pedido ${order.orderNumber || order.externalOrderId}`,
      priority: "medium",
      dueInMinutes: 1440,
      source: "ecommerce_tracking_pending",
      metadata: { provider: input.provider, orderId: order.externalOrderId },
    });
  }

  if (journey.shouldCreatePostPurchaseUpsell && catalogRecommendation) {
    await createCommercialAction({
      sourceEventId: input.sourceEventId,
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      type: "post_purchase_upsell",
      leadId: lead.leadId,
      externalId: order.externalOrderId,
      title: `Sugerir ${catalogRecommendation.offerName}`,
      detail: `Cliente comprou ${productText}. Oferta relacionada configurada: ${catalogRecommendation.offerName}.`,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerEmail: order.customerEmail,
      productNames: order.purchasedProductNames,
      amount: order.totalPrice,
      metadata: {
        orderNumber: order.orderNumber,
        journeyState: journey.state,
        recommendedOfferId: catalogRecommendation.offerId,
        recommendedOfferName: catalogRecommendation.offerName,
        recommendedOfferCheckoutUrl: catalogRecommendation.checkoutUrl,
        recommendationRelation: catalogRecommendation.relation,
      },
    });
  }

  return lead.leadId;
}

async function syncCartToCommercial(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  cart: NormalizedCart;
  eventId: string;
  sourceEventId: string;
  existingLeadId?: string;
}) {
  const cart = input.cart;
  if (cart.status === "recovered") {
    const leadId = clean(input.existingLeadId, 180);
    if (!leadId) return null;
    await Promise.all([
      resolveLeadTask({
        tenantId: input.tenantId, leadId, key: `ecommerce_cart:${cart.externalCartId}:recover`, reason: "cart_recovered",
      }),
      resolveCommercialAction({
        tenantId: input.tenantId, connectionId: input.connectionId, externalId: cart.externalCartId,
        type: "abandoned_cart_recovery", status: "done", reason: "cart_recovered",
      }),
      writeEcommerceLeadProjection({
        tenantId: input.tenantId, leadId, connectionId: input.connectionId, provider: input.provider,
        eventId: input.eventId, kind: "recovered_cart", externalId: cart.externalCartId,
        patch: {
        tags: ["carrinho_recuperado"],
        commercialState: {
          lastRecoveredCartId: cart.externalCartId,
          lastRecoveredCartAt: new Date().toISOString(),
        },
        updatedAt: FieldValue.serverTimestamp(),
        },
        eventData: {
        type: "ecommerce_recovered_cart",
        title: "Carrinho recuperado",
        detail: `Carrinho ${cart.externalCartId} foi recuperado em ${providerLabel(input.provider)}.`,
        metadata: { connectionId: input.connectionId, provider: input.provider, cartId: cart.externalCartId, eventId: input.eventId },
        createdAt: FieldValue.serverTimestamp(),
        },
      }),
    ]);
    return leadId;
  }
  if (cart.status !== "abandoned") return null;
  const productText = cart.productNames.length ? cart.productNames.join(", ") : "produtos no carrinho";
  const lead = await recordInboundLead({
    tenantId: input.tenantId,
    sourceType: "ecommerce_abandoned_cart",
    sourceId: `${input.connectionId}:${cart.externalCartId}`,
    sourceLabel: `${providerLabel(input.provider)} - carrinho abandonado`,
    channel: "ecommerce",
    nome: cart.customerName || "Cliente ecommerce",
    email: cart.customerEmail,
    telefone: cart.customerPhone,
    mensagem: `Carrinho abandonado com ${productText}.`,
    tags: ["ecommerce", input.provider, "carrinho_abandonado"],
    customFields: {
      ecommerce_provider: input.provider,
      ecommerce_connection_id: input.connectionId,
      ecommerce_cart_id: cart.externalCartId,
      ecommerce_cart_total: cart.totalPrice ?? "",
      ecommerce_checkout_url: cart.checkoutUrl,
      ecommerce_products: productText,
    },
    attribution: {
      source: input.provider,
      medium: "ecommerce",
      campaign: "abandoned_cart",
      content: productText,
      sourceLabel: `${providerLabel(input.provider)} - carrinho abandonado`,
      channel: "ecommerce",
      sourceType: "ecommerce_abandoned_cart",
    },
    automationActorId: "ecommerce_webhook",
    automationActorName: "Ecommerce",
  });

  await Promise.all([
    upsertContactProfile({
      tenantId: input.tenantId,
      phone: cart.customerPhone,
      email: cart.customerEmail,
      leadId: lead.leadId,
      channel: "ecommerce",
      name: cart.customerName,
    }),
    writeEcommerceLeadProjection({
      tenantId: input.tenantId, leadId: lead.leadId, connectionId: input.connectionId, provider: input.provider,
      eventId: input.eventId, kind: "abandoned_cart", externalId: cart.externalCartId,
      patch: {
        priority: "high",
        tags: ["ecommerce", "carrinho_abandonado", input.provider],
        commercialState: {
          lastAbandonedCartId: cart.externalCartId,
          lastAbandonedCartProvider: input.provider,
          lastAbandonedCartAmount: cart.totalPrice,
          lastAbandonedCartProducts: cart.productNames,
          checkoutUrl: cart.checkoutUrl,
          updatedAt: new Date().toISOString(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      },
      eventData: {
      type: "ecommerce_abandoned_cart",
      title: "Carrinho abandonado",
      detail: `Carrinho em ${providerLabel(input.provider)} com ${productText}.`,
      metadata: {
        connectionId: input.connectionId,
        provider: input.provider,
        cartId: cart.externalCartId,
        totalPrice: cart.totalPrice,
        checkoutUrl: cart.checkoutUrl,
        eventId: input.eventId,
      },
      createdAt: FieldValue.serverTimestamp(),
      },
    }),
    createCommercialAction({
      sourceEventId: input.sourceEventId,
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      type: "abandoned_cart_recovery",
      leadId: lead.leadId,
      externalId: cart.externalCartId,
      title: "Recuperar carrinho abandonado",
      detail: `Cliente deixou ${productText} no carrinho. Abordar com ajuda, urgencia real ou incentivo aprovado.`,
      customerName: cart.customerName,
      customerPhone: cart.customerPhone,
      customerEmail: cart.customerEmail,
      productNames: cart.productNames,
      amount: cart.totalPrice,
      metadata: { checkoutUrl: cart.checkoutUrl },
    }),
    createLeadTask({
      tenantId: input.tenantId,
      leadId: lead.leadId,
      key: `ecommerce_cart:${cart.externalCartId}:recover`,
      title: "Recuperar carrinho abandonado",
      priority: "high",
      dueInMinutes: 60,
      source: "ecommerce_abandoned_cart",
      metadata: { provider: input.provider, cartId: cart.externalCartId, checkoutUrl: cart.checkoutUrl },
    }),
  ]);

  return lead.leadId;
}

export function providerLabel(provider: unknown) {
  const normalized = normalizeEcommerceProvider(provider);
  return normalized ? PROVIDER_LABELS[normalized] : "E-commerce";
}

export function normalizeEcommerceActionType(value: unknown): EcommerceActionType | "" {
  const normalized = normalize(value, 80);
  if (
    normalized === "purchase_confirmation" ||
    normalized === "tracking_available" ||
    normalized === "abandoned_cart_recovery" ||
    normalized === "post_purchase_upsell"
  ) {
    return normalized;
  }
  return "";
}

export function normalizeEcommerceAutomationSettings(value: unknown): EcommerceAutomationSettings {
  const raw = safeRecord(value);
  const autoSendEnabled = raw.autoSendEnabled === true;
  const agent = normalizeEcommerceAgentRollout(raw.agent, autoSendEnabled);
  return {
    autoSendEnabled: agent.mode === "automatic",
    agent,
    purchaseConfirmation: templateFromRaw(raw.purchaseConfirmation, DEFAULT_AUTOMATION_SETTINGS.purchaseConfirmation),
    trackingAvailable: templateFromRaw(raw.trackingAvailable, DEFAULT_AUTOMATION_SETTINGS.trackingAvailable),
    abandonedCartRecovery: templateFromRaw(raw.abandonedCartRecovery, DEFAULT_AUTOMATION_SETTINGS.abandonedCartRecovery),
    postPurchaseUpsell: templateFromRaw(raw.postPurchaseUpsell, DEFAULT_AUTOMATION_SETTINGS.postPurchaseUpsell),
  };
}

export function automationTemplateForAction(settings: EcommerceAutomationSettings, actionType: EcommerceActionType) {
  if (actionType === "purchase_confirmation") return settings.purchaseConfirmation;
  if (actionType === "tracking_available") return settings.trackingAvailable;
  if (actionType === "abandoned_cart_recovery") return settings.abandonedCartRecovery;
  return settings.postPurchaseUpsell;
}

export function interpolateEcommerceTemplateParams(params: string[], action: Record<string, unknown>) {
  const metadata = safeRecord(action.metadata);
  const productNames = Array.isArray(action.productNames)
    ? action.productNames.map((item) => clean(item, 120)).filter(Boolean).join(", ")
    : "";
  const firstName = clean(action.customerName, 160).split(/\s+/).filter(Boolean)[0] || "";
  const replacements: Record<string, string> = {
    nome: firstName,
    cliente: clean(action.customerName, 160),
    telefone: clean(action.customerPhone, 80),
    email: clean(action.customerEmail, 180),
    produtos: productNames,
    valor: typeof action.amount === "number" ? action.amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "",
    pedido: clean(metadata.orderNumber || action.externalId, 120),
    rastreio: clean(metadata.trackingCode, 180),
    tracking_code: clean(metadata.trackingCode, 180),
    tracking_url: clean(metadata.trackingUrl, 800),
    checkout_url: clean(metadata.checkoutUrl, 800),
    oferta_recomendada: clean(metadata.recommendedOfferName, 160),
    recommended_offer: clean(metadata.recommendedOfferName, 160),
    recommended_offer_url: clean(metadata.recommendedOfferCheckoutUrl, 800),
  };

  return params
    .map((item) =>
      clean(item, 200).replace(/\{\{\s*([\w_]+)\s*\}\}/g, (_, key: string) => replacements[key.toLowerCase()] || "")
    )
    .map((item) => clean(item, 200))
    .filter(Boolean)
    .slice(0, 20);
}

export function normalizeEcommerceProvider(value: unknown): EcommerceProvider | "" {
  const normalized = normalize(value, 80).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (normalized === "linkedstore" || normalized === "tiendanube") return "nuvemshop";
  if (normalized === "loja_integrada" || normalized === "lojaintegrada") return "loja_integrada";
  return (ECOMMERCE_PROVIDERS as readonly string[]).includes(normalized) ? (normalized as EcommerceProvider) : "";
}

export function buildEcommerceWebhookSecret() {
  return crypto.randomBytes(24).toString("base64url");
}

export function publicConnectionFromDoc(doc: FirebaseFirestore.QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot) {
  const data = doc.data() as Record<string, unknown>;
  const provider = normalizeEcommerceProvider(data.provider);
  const providerMeta = provider ? commerceProviderMeta(provider) : null;
  const webhookProvisioning = safeRecord(data.webhookProvisioning);
  return {
    id: doc.id,
    tenantId: clean(data.tenantId, 180),
    provider,
    providerLabel: provider ? PROVIDER_LABELS[provider] : providerLabel(data.provider),
    displayName: clean(data.displayName, 160) || providerLabel(data.provider),
    storeUrl: clean(data.storeUrl, 400),
    storeId: clean(data.storeId, 180),
    status: normalizeStatus(data.status),
    connectionStatus: clean(data.connectionStatus, 80) || "draft",
    syncMode: normalizeSyncMode(data.syncMode),
    connectionMode: providerMeta?.connectionMode || "webhook",
    capabilities: providerMeta?.capabilities || [],
    hasApiCredentials: hasCommerceCredentials(data.apiCredentials),
    oauthManaged: data.oauthManaged === true,
    realtime: {
      requested: Number(webhookProvisioning.requested || 0),
      active: Number(webhookProvisioning.active || 0),
      failed: Array.isArray(webhookProvisioning.failed) ? webhookProvisioning.failed.length : 0,
      provisionedAt: dateIso(data.webhookProvisionedAt),
    },
    notes: clean(data.notes, 500),
    hasWebhookSecret: hasStoredSecret(data.webhookSecret),
    webhookSecretMasked: maskStoredSecret(data.webhookSecret),
    lastEventAt: dateIso(data.lastEventAt),
    lastSyncAt: dateIso(data.lastSyncAt),
    lastError: clean(data.lastError, 500),
    productCount: Number(data.productCount || 0),
    orderCount: Number(data.orderCount || 0),
    cartCount: Number(data.cartCount || 0),
    updatedAt: dateIso(data.updatedAt),
    createdAt: dateIso(data.createdAt),
  };
}

export function buildConnectionPayload(input: EcommerceConnectionInput & { tenantId: string; userId: string; userName?: string; webhookSecret?: string }) {
  const provider = normalizeEcommerceProvider(input.provider);
  if (!provider) throw new Error("ecommerce_provider_invalid");
  const displayName = clean(input.displayName, 160) || providerLabel(provider);
  const status = normalizeStatus(input.status);
  const payload: Record<string, unknown> = {
    tenantId: clean(input.tenantId, 180),
    provider,
    displayName,
    storeUrl: normalizeStoreUrl(input.storeUrl),
    storeId: clean(input.storeId, 180),
    status,
    connectionStatus: status === "active" ? "webhook_ready" : "draft",
    syncMode: normalizeSyncMode(input.syncMode),
    notes: clean(input.notes, 500),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: input.userId,
    updatedByName: clean(input.userName, 120),
  };
  if (input.webhookSecret) payload.webhookSecret = storeSecret(input.webhookSecret);
  return payload;
}

export function normalizeWebhookEvent(provider: EcommerceProvider, payload: unknown, headers: Headers): NormalizedWebhookEvent {
  const envelope = safeRecord(payload);
  // Several checkout providers put the actual order in data, payload or
  // resource. Flatten the common envelope without losing the event metadata.
  const nestedPayload = safeRecord(envelope.data || envelope.payload || envelope.resource);
  const body = Object.keys(nestedPayload).length
    ? {
      ...nestedPayload,
      topic: nestedPayload.topic || nestedPayload.event || nestedPayload.event_type || envelope.topic || envelope.event || envelope.event_type || envelope.type || envelope.action,
      event_id: nestedPayload.event_id || nestedPayload.webhook_id || envelope.event_id || envelope.webhook_id || envelope.id,
    }
    : envelope;
  const headerTopic = headerValue(headers, [
    "x-altum-event",
    "x-shopify-topic",
    "x-wc-webhook-topic",
    "x-linkedstore-event",
    "x-nuvemshop-event",
    "x-vtex-event",
    "x-tray-event",
    "x-yampi-event",
    "x-yampi-event-type",
    "x-cartpanda-event",
    "x-appmax-event",
    "x-kirvano-event",
    "x-perfectpay-event",
  ]);
  const topic =
    clean(headerTopic, 180) ||
    clean(body.topic || body.event || body.event_type || body.type || body.action, 180) ||
    `${provider}.event`;
  const externalEventId =
    headerValue(headers, ["x-altum-event-id", "x-shopify-webhook-id", "x-wc-webhook-id", "x-yampi-event-id", "x-cartpanda-event-id", "x-appmax-event-id", "x-request-id"]) ||
    clean(body.event_id || body.webhook_id || body.id, 180) ||
    hashId([provider, topic, JSON.stringify(body).slice(0, 1200)]);

  const product = topicHas(topic, ["product", "produto", "catalog"]) ? normalizeProduct(body) : null;
  const order = topicHas(topic, ["order", "pedido", "paid", "fulfill", "shipment", "tracking", "refund", "reembolso", "estorno"])
    ? normalizeOrder(body, topic)
    : null;
  const cart = topicHas(topic, ["cart", "checkout", "abandoned", "carrinho"]) ? normalizeCart(body, topic) : null;

  return {
    topic,
    externalEventId,
    ...(product ? { product } : {}),
    ...(order ? { order } : {}),
    ...(cart ? { cart } : {}),
  };
}

export async function verifyEcommerceWebhookSecret(
  connection: Record<string, unknown>,
  req: Request,
  provider?: EcommerceProvider,
  rawBody?: string
) {
  if (provider === "shopify") {
    const url = new URL(req.url), connectionId = url.searchParams.get("connectionId") || "", tenantId = url.searchParams.get("tenantId") || "";
    return typeof rawBody === "string" && verifyShopifyCallbackBinding(connectionId, tenantId, connection, req)
      && verifyNativeCommerceWebhook({ provider, headers: req.headers, rawBody, shopifyClientSecret: process.env.SHOPIFY_CLIENT_SECRET }) === true;
  }
  if (provider && typeof rawBody === "string") {
    const nativeVerification = verifyNativeCommerceWebhook({
      provider,
      headers: req.headers,
      rawBody,
      shopifyClientSecret: process.env.SHOPIFY_CLIENT_SECRET,
      nuvemshopClientSecret: process.env.NUVEMSHOP_CLIENT_SECRET,
      connectionWebhookSecret: readSecret(connection.webhookSecret),
    });
    if (nativeVerification !== null) return nativeVerification;
  }
  const configured = clean(process.env.ECOMMERCE_WEBHOOK_TOKEN, 500) || clean(readSecret(connection.webhookSecret), 500);
  // A URL do webhook carrega IDs de tenant/conexão e não é uma credencial.
  // Conexões sem assinatura nativa precisam obrigatoriamente de um token próprio;
  // aceitar o evento sem ele permitiria que qualquer pessoa criasse pedidos ou
  // produtos em uma operação que ainda estivesse em modo "manual".
  if (!configured) return false;
  const headers = req.headers;
  const incoming =
    headerValue(headers, ["x-altum-webhook-token", "x-webhook-token", "x-ecommerce-token"]) ||
    clean(headers.get("authorization"), 600).replace(/^Bearer\s+/i, "") ||
    clean(new URL(req.url).searchParams.get("token"), 500);
  if (!incoming || incoming.length !== configured.length) return false;
  return crypto.timingSafeEqual(Buffer.from(incoming), Buffer.from(configured));
}

function catalogConnectionProof(connection: Record<string, unknown>) {
  return commerceSnapshotDigest([connection.tenantId, connection.provider, connection.storeId || null, connection.storeUrl || null,
    connection.status || null, connection.webhookSecret || null, connection.apiCredentials || null, connection.authorizationVersion || null]);
}

async function mirrorProductToKnowledge(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  product: NormalizedProduct;
  sourceEventId: string;
  clock: ProviderClock;
  expectedConnectionProof: string;
  payloadFingerprint: string;
}) {
  if (input.provider === "shopify") {
    const candidate = await adminDb.runTransaction(async tx => {
      const source = await readAuthorizedShopifyOccurrence(tx, input.sourceEventId, input.tenantId);
      const connection = (await tx.get(adminDb.collection("ecommerce_connections").doc(input.connectionId))).data();
      if (!connection || source.connectionId !== input.connectionId || source.provider !== input.provider ||
          commerceSnapshotDigest(source.normalized?.product) !== commerceSnapshotDigest(input.product) ||
          commerceSnapshotDigest(source.payload) !== input.payloadFingerprint || catalogConnectionProof(connection) !== input.expectedConnectionProof) throw new Error("COMMERCE_PRODUCT_SOURCE_MISMATCH");
      return commerceProductFacts(source.payload, source.topic, input.provider).kind === "reduced" && hasCommerceCredentials(connection.apiCredentials)
        ? { connection, source } : null;
    });
    if (candidate) {
      let hydrated: Record<string, unknown> | null = null;
      try {
        hydrated = await fetchShopifyProductSnapshot({ connection: connectionConfigFromDoc(input.connectionId, candidate.connection),
          credentials: readCommerceCredentials(candidate.connection.apiCredentials), productId: verifiedShopifyProductId(input.product.externalProductId, candidate.source.payload) });
      } catch { /* Missing/unavailable authoritative data preserves existing facts for reconciliation. */ }
      if (hydrated && ["snapshot", "patch"].includes(commerceProductFacts(hydrated, "products/update", input.provider).kind)) {
        const recovered = await processEcommerceSyncEvent({ tenantId: input.tenantId, connectionId: input.connectionId, provider: "shopify",
          authorizationLease: candidate.source.authorizationLease,
          event: { topic: "products/update", externalEventId: `hydrate:${input.sourceEventId}`, payload: hydrated } });
        const applied = "completed" in recovered && recovered.completed === true;
        const observation = { decision: applied ? "same_fact" as const : "reconcile" as const,
          reason: applied ? "authoritative_product_hydrated_separate_occurrence" : "authoritative_product_requires_reconciliation",
          sourceEventId: input.sourceEventId, hydratedSourceEventId: "eventId" in recovered ? recovered.eventId : null };
        await adminDb.runTransaction(async tx => {
          await readAuthorizedShopifyOccurrence(tx, input.sourceEventId, input.tenantId);
          const current = (await tx.get(adminDb.collection("ecommerce_connections").doc(input.connectionId))).data();
          if (!current || catalogConnectionProof(current) !== input.expectedConnectionProof) throw new Error("COMMERCE_PRODUCT_CONNECTION_CHANGED");
          tx.set(adminDb.collection("ecommerce_events").doc(input.sourceEventId), { resourceOrdering: { product: observation } }, { merge: true });
        });
        return observation;
      }
    }
  }
  return adminDb.runTransaction(async tx => {
    const source = input.provider === "shopify"
      ? await readAuthorizedShopifyOccurrence(tx, input.sourceEventId, input.tenantId)
      : (await tx.get(adminDb.collection("ecommerce_events").doc(input.sourceEventId))).data();
    if (!source || source.tenantId !== input.tenantId || source.connectionId !== input.connectionId || source.provider !== input.provider
      || commerceSnapshotDigest(source.normalized?.product) !== commerceSnapshotDigest(input.product)
      || commerceSnapshotDigest(source.payload) !== input.payloadFingerprint) throw new Error("COMMERCE_PRODUCT_SOURCE_MISMATCH");
    const connection = (await tx.get(adminDb.collection("ecommerce_connections").doc(input.connectionId))).data();
    if (!connection || connection.tenantId !== input.tenantId || connection.provider !== input.provider
      || normalizeStatus(connection.status) === "paused" || catalogConnectionProof(connection) !== input.expectedConnectionProof) throw new Error("COMMERCE_PRODUCT_CONNECTION_CHANGED");
    // Verify the original admitted snapshot before canonicalizing storage keys.
    // Frozen occurrence payloads/normalization remain unchanged for safe recovery.
    let product = { ...input.product, externalProductId: input.provider === "shopify"
      ? verifiedShopifyProductId(input.product.externalProductId, source.payload) : input.product.externalProductId };
    const sourceKey = `ecommerce:${input.connectionId}:${product.externalProductId}`;
    const query = adminDb.collection("kb_docs").where("tenantId", "==", input.tenantId).where("sourceKey", "==", sourceKey).limit(2);
    const productRef = adminDb.collection("ecommerce_products").doc(hashId([input.tenantId, input.connectionId, product.externalProductId]));
    const knowledgeRef = adminDb.collection("kb_docs").doc(`ecommerce_product_${hashId([input.tenantId, input.connectionId, input.provider, product.externalProductId])}`);
    const numericId = input.provider === "shopify" ? /^gid:\/\/shopify\/Product\/([0-9]+)$/.exec(product.externalProductId)?.[1] : undefined;
    const legacyRef = numericId ? adminDb.collection("ecommerce_products").doc(hashId([input.tenantId, input.connectionId, numericId])) : null;
    const [productSnap, deterministicKnowledge, legacy] = await Promise.all([tx.get(productRef), tx.get(knowledgeRef), legacyRef ? tx.get(legacyRef) : Promise.resolve(null)]);
    const current = productSnap.data();
    if (deterministicKnowledge.exists && (deterministicKnowledge.data()?.tenantId !== input.tenantId || deterministicKnowledge.data()?.sourceKey !== sourceKey ||
        deterministicKnowledge.data()?.sourceConnectionId !== input.connectionId || deterministicKnowledge.data()?.sourceProvider !== input.provider)) throw new Error("COMMERCE_KNOWLEDGE_IDENTITY_CHANGED");
    if (current && (current.tenantId !== input.tenantId || current.connectionId !== input.connectionId || current.provider !== input.provider
      || current.externalProductId !== product.externalProductId)) throw new Error("COMMERCE_PRODUCT_IDENTITY_CHANGED");
    const existing = await tx.get(query);
    if (existing.docs.some(doc => doc.data().sourceProvider !== input.provider || doc.data().sourceConnectionId !== input.connectionId)) throw new Error("COMMERCE_KNOWLEDGE_IDENTITY_CHANGED");
    const binding = commerceSnapshotDigest([input.tenantId, input.connectionId, input.provider, product.externalProductId, connection.storeId || null, connection.storeUrl || null]);
    const facts = commerceProductFacts(source.payload, source.topic, input.provider, typeof current?.status === "string" ? current.status : undefined);
    if (current && facts.kind !== "deleted" && facts.kind !== "reduced") {
      const projected: Record<string, unknown> = { ...product };
      for (const field of ["name", "description", "sku", "category", "tags", "imageUrl", "currency", "status"]) {
        if (!facts.providedFields.includes(field) && current[field] !== undefined) projected[field] = current[field];
      }
      product = projected as typeof product;
    }
    if (facts.kind === "reduced" || facts.kind === "deleted" && !current) {
      const held = { decision: "reconcile" as const, reason: facts.kind === "reduced" ? "reduced_product_requires_hydration" : "deleted_product_missing_local_snapshot", sourceEventId: input.sourceEventId };
      tx.set(adminDb.collection("ecommerce_events").doc(input.sourceEventId), { resourceOrdering: { product: held } }, { merge: true });
      return held;
    }
    const incoming: ProviderFact = { ...input.clock, state: facts.kind === "deleted" ? "catalog_deleted" : "catalog_snapshot",
      fingerprint: facts.kind === "deleted" ? commerceSnapshotDigest(["product_deletion", product.externalProductId]) : commerceSnapshotDigest(["catalog_fact_v2", product, facts.inventoryFacts]) };
    const previous = current?.providerOrder;
    const validPrevious = previous && previous.protocolVersion === 1 && typeof previous.binding === "string"
      && ["observed", "reconciliation_required"].includes(previous.status)
      && (previous.status !== "observed" || typeof previous.sourceEventId === "string" && previous.sourceEventId.length > 0 && previous.sourceEventId.length <= 500 && !previous.sourceEventId.includes("/"))
      && (previous.fact === null || previous.fact && typeof previous.fact === "object"
        && /^[a-f0-9]{64}$/.test(String(previous.fact.fingerprint)) && ["catalog_snapshot", "catalog_deleted"].includes(previous.fact.state)
        && ["unknown", `commerce:${input.provider}:absolute`].includes(previous.fact.clockDomain)
        && (previous.fact.occurredAtMs === null || typeof previous.fact.occurredAtMs === "number" && Number.isFinite(previous.fact.occurredAtMs) && previous.fact.occurredAtMs > 0));
    const legacyProduct = current && Object.fromEntries(Object.keys(product).map(key => [key, current[key]]));
    let decision: ProviderOrderDecision = previous && !validPrevious
      ? { decision: "reconcile", reason: "invalid_catalog_order_cursor", nextFact: null }
      : decideProviderEventOrder({ binding, incoming, previous: previous ? { binding: previous.binding, status: previous.status, fact: previous.fact } : null,
        legacyState: current && !previous && commerceSnapshotDigest(legacyProduct) !== incoming.fingerprint ? "unversioned_legacy_catalog" : null });
    if (decision.decision === "apply" && existing.size > 1) decision = { decision: "reconcile", reason: "ambiguous_knowledge_projection", nextFact: null };
    // Preserve preexisting numeric/GID duplicates for explicit reconciliation;
    // do not manufacture a third identity or migrate/delete either record.
    if (legacy?.exists) decision = { decision: "reconcile", reason: "legacy_product_identity_requires_reconciliation", nextFact: null };
    const observation = { decision: decision.decision, reason: decision.reason, sourceEventId: input.sourceEventId };
    tx.set(adminDb.collection("ecommerce_events").doc(input.sourceEventId), { resourceOrdering: { product: observation } }, { merge: true });
    if (decision.decision === "stale") return observation;
    if (decision.decision === "reconcile") {
      // A malformed or foreign cursor is evidence to review, never permission
      // to overwrite it. The admitted event still records the refusal.
      if (current && (!previous || validPrevious && previous.binding === binding)) tx.update(productRef, { providerOrder: {
        ...(previous || { protocolVersion: 1, binding, fact: null }), status: "reconciliation_required",
        reason: decision.reason, conflictingFact: incoming, conflictingSourceEventId: input.sourceEventId,
      } });
      return observation;
    }
    const order = { protocolVersion: 1, binding, status: "observed", fact: decision.nextFact,
      sourceEventId: decision.decision === "same_fact" && JSON.stringify(previous?.fact) === JSON.stringify(decision.nextFact)
        ? previous.sourceEventId : input.sourceEventId };
    if (decision.decision === "same_fact") {
      tx.update(productRef, { providerOrder: order });
      return observation;
    }
    if (facts.kind === "deleted") {
      tx.update(productRef, { status: "deleted", catalogAvailability: "unavailable", providerOrder: order,
        deletedSourceEventId: input.sourceEventId, deletedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      if (!existing.empty) tx.update(existing.docs[0].ref, { availability: "paused", catalogAvailability: "unavailable",
        deletedSourceEventId: input.sourceEventId, deletedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      return observation;
    }
    tx.set(productRef, { tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider, ...product,
      inventoryQuantity: facts.inventoryQuantity, inventoryFacts: facts.inventoryFacts, catalogAvailability: facts.inventoryFacts.availability,
      providerOrder: order, updatedAt: FieldValue.serverTimestamp(), createdAt: current?.createdAt || FieldValue.serverTimestamp() }, { merge: true });
  const ref = existing.empty ? knowledgeRef : existing.docs[0].ref;
  const priceText =
    product.priceFrom !== null
      ? product.priceTo !== null && product.priceTo !== product.priceFrom
        ? `Faixa de preco: ${product.priceFrom} a ${product.priceTo} ${product.currency}.`
        : `Preco: ${product.priceFrom} ${product.currency}.`
      : "";
  const patch = {
      tenantId: input.tenantId,
      type: "catalog",
      sourceKey,
      source: "ecommerce",
      sourceProvider: input.provider,
      sourceConnectionId: input.connectionId,
      kind: "produto",
      content: [product.name, product.description, priceText, facts.inventoryFacts.backorderConfirmed ? "Sem estoque para entrega imediata. A plataforma permite encomenda; confirme o prazo antes da oferta." : ""].filter(Boolean).join("\n\n").slice(0, 1600),
      tags: Array.from(new Set(["ecommerce", providerLabel(input.provider), ...product.tags])).slice(0, 20),
      productName: product.name,
      productCategory: product.category,
      sku: product.sku || null,
      priceFrom: product.priceFrom,
      priceTo: product.priceTo,
      currency: product.currency,
      inventoryQuantity: facts.inventoryQuantity,
      inventoryFacts: facts.inventoryFacts,
      catalogAvailability: facts.inventoryFacts.availability,
      availability: facts.automaticOfferEligible ? "active" : "paused",
      mediaUrl: product.imageUrl || null,
      mediaType: product.imageUrl ? "image" : null,
      mediaTitle: product.imageUrl ? product.name : null,
      mediaItems: product.imageUrl
        ? [{ mediaUrl: product.imageUrl, mediaType: "image", mediaTitle: product.name, usage: "auto" }]
        : [],
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: existing.empty
        ? FieldValue.serverTimestamp()
        : existing.docs[0].data().createdAt || FieldValue.serverTimestamp(),
    };
  tx.set(ref, patch, { merge: true });
  return observation;
  });
}

export async function processEcommerceWebhook(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  payload: unknown;
  req: Request;
  rawBody?: string;
  trusted?: boolean;
  recoveryEventId?: string;
  authorizationLease?: string;
}) {
  if (input.recoveryEventId && input.trusted !== true) throw new Error("ecommerce_recovery_not_authorized");
  const connectionRef = adminDb.collection("ecommerce_connections").doc(input.connectionId);
  const connectionSnap = await connectionRef.get();
  if (!connectionSnap.exists) throw new Error("ecommerce_connection_not_found");
  const connection = connectionSnap.data() as Record<string, unknown>;
  if (clean(connection.tenantId, 180) !== input.tenantId) throw new Error("ecommerce_connection_tenant_mismatch");
  if (normalizeEcommerceProvider(connection.provider) !== input.provider) throw new Error("ecommerce_connection_provider_mismatch");
  const allowed = input.trusted === true || await verifyEcommerceWebhookSecret(connection, input.req, input.provider, input.rawBody);
  if (!allowed) throw new Error("ecommerce_webhook_unauthorized");
  if (normalizeStatus(connection.status) === "paused") {
    return { ok: true, ignored: true, reason: "connection_paused" };
  }
  const authorizationLease = input.provider === "shopify" ? shopifyConnectionLease(input.connectionId, connection) : undefined;
  if (input.authorizationLease && input.authorizationLease !== authorizationLease) throw new Error("SHOPIFY_CONNECTION_AUTHORIZATION_CHANGED");

  let effectivePayload = input.payload;
  if (input.provider === "nuvemshop" && hasCommerceCredentials(connection.apiCredentials)) {
    effectivePayload = await fetchNuvemshopWebhookResource({
      connection: connectionConfigFromDoc(input.connectionId, connection),
      credentials: readCommerceCredentials(connection.apiCredentials),
      payload: input.payload,
    });
  }
  const normalized = normalizeWebhookEvent(input.provider, effectivePayload, input.req.headers);
  const eventRef = adminDb.collection("ecommerce_events").doc(hashId([input.tenantId, input.connectionId, normalized.externalEventId]));
  if (input.recoveryEventId && input.recoveryEventId !== eventRef.id) throw new Error("ecommerce_recovery_source_mismatch");
  let eventAlreadyExists = false;
  if (input.provider === "shopify") {
    await admitShopifyOccurrence({ id: eventRef.id, tenantId: input.tenantId, connectionId: input.connectionId,
      topic: normalized.topic, externalEventId: normalized.externalEventId, payload: effectivePayload,
      normalized: { product: normalized.product || null, order: normalized.order || null, cart: normalized.cart || null }, authorizationLease }, !input.recoveryEventId);
  } else {
    const eventSnap = await eventRef.get(); eventAlreadyExists = eventSnap.exists;
    await eventRef.set(
    {
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      topic: normalized.topic,
      externalEventId: normalized.externalEventId,
      payload: effectivePayload,
      normalized: {
        product: normalized.product || null,
        order: normalized.order || null,
        cart: normalized.cart || null,
      },
      receivedAt: eventSnap.exists ? eventSnap.data()?.receivedAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
      lastReceivedAt: FieldValue.serverTimestamp(),
      deliveryCount: FieldValue.increment(1),
    },
    { merge: true }
  );
  }

  const readTurnAuthority = async (tx: FirebaseFirestore.Transaction) => {
    const source = input.provider === "shopify"
      ? await readAuthorizedShopifyOccurrence(tx, eventRef.id, input.tenantId)
      : (await tx.get(eventRef)).data();
    const current = (await tx.get(connectionRef)).data();
    if (!source || source.tenantId !== input.tenantId || source.connectionId !== input.connectionId || source.provider !== input.provider
      || commerceSnapshotDigest(source.payload) !== commerceSnapshotDigest(effectivePayload)
      || commerceSnapshotDigest(source.normalized) !== commerceSnapshotDigest({ product: normalized.product || null, order: normalized.order || null, cart: normalized.cart || null })
      || !current || current.tenantId !== input.tenantId || current.provider !== input.provider
      || normalizeStatus(current.status) === "paused" || catalogConnectionProof(current) !== catalogConnectionProof(connection)) throw new Error("COMMERCE_RESOURCE_AUTHORITY_CHANGED");
    return current;
  };
  const execute = async (assertActive: () => Promise<void> = async () => {}): Promise<Record<string, unknown>> => {
  if (input.provider === "shopify" && isShopifyChildOrderTopic(normalized.topic)) {
    const held = (reason: string) => ({ requiresReconciliation: true, orderApplied: false,
      resourceOrdering: { order: { decision: "reconcile", reason, sourceEventId: eventRef.id } } });
    let reference: ReturnType<typeof shopifyChildOrderReference>;
    try { reference = shopifyChildOrderReference(normalized.topic, effectivePayload); }
    catch { return held("child_parent_reference_missing_or_contradictory"); }
    if (!reference || !hasCommerceCredentials(connection.apiCredentials)) return held("child_parent_authoritative_source_unavailable");
    await assertActive();
    const readableAttempt = await adminDb.runTransaction(async tx => {
      await readTurnAuthority(tx);
      const source = await readAuthorizedShopifyOccurrence(tx, eventRef.id, input.tenantId);
      return Number.isSafeInteger(source.occurrence.attempts) && source.occurrence.attempts >= 1 && source.occurrence.attempts <= 6;
    });
    if (!readableAttempt) return held("child_parent_read_attempt_counter_requires_review");
    let snapshot: Record<string, unknown>;
    try { snapshot = await fetchShopifyChildOrderSnapshot({ connection: connectionConfigFromDoc(input.connectionId, connection),
      credentials: readCommerceCredentials(connection.apiCredentials), reference }); }
    catch (error) { if (error instanceof CommerceReadDeferred) throw error; return held("child_parent_snapshot_unconfirmed"); }
    await assertActive();
    await adminDb.runTransaction(readTurnAuthority);
    const recovered = await processEcommerceSyncEvent({ tenantId: input.tenantId, connectionId: input.connectionId, provider: "shopify",
      authorizationLease, event: { topic: "orders/updated", externalEventId: `hydrate-child:${eventRef.id}`, payload: snapshot } });
    const applied = "completed" in recovered && recovered.completed === true;
    const hydratedSourceEventId = "eventId" in recovered ? recovered.eventId : null;
    await assertActive();
    await adminDb.runTransaction(async tx => {
      await readTurnAuthority(tx);
      tx.set(eventRef, { childOrderProjection: { protocolVersion: 1, kind: reference.kind, childId: reference.childId,
        orderId: reference.orderId, hydratedSourceEventId, complete: applied,
        completionMeaning: "authoritative_order_observation_not_child_financial_claim" } }, { merge: true });
    });
    return { orderApplied: false, requiresReconciliation: !applied,
      resourceOrdering: { order: { decision: applied ? "same_fact" : "reconcile",
        reason: "child_order_hydrated_separate_occurrence", sourceEventId: eventRef.id, hydratedSourceEventId } } };
  }
  let businessOrder = normalized.order;
  if (input.provider === "shopify" && businessOrder) {
    try {
      businessOrder = await adminDb.runTransaction(async tx => {
        await readTurnAuthority(tx);
        return resolveShopifyOrderTarget(tx, { tenantId: input.tenantId, connectionId: input.connectionId, order: businessOrder! });
      });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("COMMERCE_SHOPIFY_ORDER_")) throw error;
      return { requiresReconciliation: true, orderApplied: false,
        resourceOrdering: { order: { decision: "reconcile", reason: "parent_order_identity_requires_review", sourceEventId: eventRef.id } } };
    }
  }
  const readBusinessAuthority = async (tx: FirebaseFirestore.Transaction) => {
    const current = await readTurnAuthority(tx);
    if (input.provider === "shopify" && normalized.order && businessOrder) {
      const resolved = await resolveShopifyOrderTarget(tx, { tenantId: input.tenantId, connectionId: input.connectionId, order: normalized.order });
      if (resolved.externalOrderId !== businessOrder.externalOrderId || resolved.customerExternalId !== businessOrder.customerExternalId) throw new Error("COMMERCE_SHOPIFY_ORDER_TARGET_CHANGED");
    }
    return current;
  };
  return withCommerceResourceTurn({ tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider,
    sourceEventId: eventRef.id, payload: effectivePayload, order: businessOrder, cart: normalized.cart, readAuthority: readBusinessAuthority }, async progress => {
  const connectionUpdates: Record<string, unknown> = {
    lastEventAt: FieldValue.serverTimestamp(),
    lastError: "",
    connectionStatus: "receiving_events",
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (normalized.product) {
    await assertActive();
    const result = await mirrorProductToKnowledge({ tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider,
      product: normalized.product, sourceEventId: eventRef.id, clock: commerceResourceClock(input.provider, effectivePayload, "product"),
      expectedConnectionProof: catalogConnectionProof(connection), payloadFingerprint: commerceSnapshotDigest(effectivePayload) });
    connectionUpdates.productApplied = result.decision === "apply";
    if (result.decision === "apply") progress.businessCommitted = true;
    connectionUpdates.resourceOrdering = { product: result };
    if (result.decision === "reconcile") connectionUpdates.requiresReconciliation = true;
    if (result.decision === "apply" && !eventAlreadyExists && input.provider !== "shopify") connectionUpdates.productCount = FieldValue.increment(1);
  }

  if (businessOrder && progress.shouldApply("order")) {
    await assertActive();
    const orderRef = adminDb.collection("ecommerce_orders").doc(hashId([input.tenantId, input.connectionId, businessOrder.externalOrderId]));
    const committed = await commitEcommerceOrderAndCustomer({ tenantId: input.tenantId, connectionId: input.connectionId,
      provider: input.provider, order: businessOrder, sourceEventId: eventRef.id, assertResource: progress.assertActive, resourceTurnReceipt: progress.receipt });
    progress.businessCommitted = true;
    connectionUpdates.orderApplied = true;
    await progress.assertActive();
    const leadId = await syncOrderToCommercial({
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      order: businessOrder,
      eventId: normalized.externalEventId,
      sourceEventId: eventRef.id,
      previousJourneyState: committed.previousJourneyState,
      customerProfile: committed.customerProfile,
    });
    await adminDb.runTransaction(async tx => {
      await progress.assertActive(tx);
      const current = (await tx.get(orderRef)).data(), lead = (await tx.get(adminDb.collection("leads").doc(leadId))).data();
      if (!current || current.tenantId !== input.tenantId || current.connectionId !== input.connectionId || !lead || lead.tenantId !== input.tenantId) throw new Error("COMMERCE_ORDER_LEAD_CHANGED");
      if (input.provider === "shopify" &&
          (current.commercialPostSale || process.env.COMMERCIAL_OS_EXECUTION_ENABLED === "1")) {
        const { observeShopifyPostSaleOrder } = await import("@/lib/server/commercial-os/shopify-post-sale");
        await observeShopifyPostSaleOrder(tx, { tenantId: input.tenantId, orderRef, order: current });
      }
      tx.update(orderRef, { leadId, updatedAt: FieldValue.serverTimestamp() });
    });
  }

  if (normalized.cart && progress.shouldApply("cart")) {
    await assertActive();
    const cartRef = adminDb.collection("ecommerce_abandoned_carts").doc(hashId([input.tenantId, input.connectionId, normalized.cart.externalCartId]));
    const cartSnap = await adminDb.runTransaction(async tx => {
      await progress.assertActive(tx);
      const current = await tx.get(cartRef);
      tx.set(cartRef, { tenantId: input.tenantId, connectionId: input.connectionId, provider: input.provider, ...normalized.cart,
        temporalSourceEventId: eventRef.id, resourceTurnReceipt: progress.receipt, updatedAt: FieldValue.serverTimestamp(),
        createdAt: current.data()?.createdAt || FieldValue.serverTimestamp() }, { merge: true });
      return current;
    });
    progress.businessCommitted = true;
    connectionUpdates.cartApplied = true;
    await progress.assertActive();
    const leadId = await syncCartToCommercial({
      tenantId: input.tenantId,
      connectionId: input.connectionId,
      provider: input.provider,
      cart: normalized.cart,
      eventId: normalized.externalEventId,
      existingLeadId: clean(cartSnap.data()?.leadId, 180),
      sourceEventId: eventRef.id,
    });
    if (leadId) await adminDb.runTransaction(async tx => {
      await progress.assertActive(tx);
      const current = (await tx.get(cartRef)).data(), lead = (await tx.get(adminDb.collection("leads").doc(leadId))).data();
      if (!current || current.tenantId !== input.tenantId || current.connectionId !== input.connectionId || !lead || lead.tenantId !== input.tenantId) throw new Error("COMMERCE_CART_LEAD_CHANGED");
      tx.update(cartRef, { leadId, updatedAt: FieldValue.serverTimestamp() });
    });
    if (!eventAlreadyExists && input.provider !== "shopify") connectionUpdates.cartCount = FieldValue.increment(1);
  }

  if (!eventAlreadyExists && (normalized.order || normalized.cart)) {
    await assertActive();
    try {
      const settingsSnap = await adminDb.collection("tenant_settings").doc(input.tenantId).get();
      const tenantSettings = settingsSnap.exists ? settingsSnap.data() as Record<string, unknown> : {};
      const automation = normalizeEcommerceAutomationSettings(tenantSettings.ecommerceAutomation);
      if (automation.agent.mode !== "off") {
        const { processTenantEcommerceActions } = await import("@/lib/server/ecommerce-agent");
        await processTenantEcommerceActions({
          tenantId: input.tenantId,
          automation,
          limit: automation.agent.maxActionsPerRun,
          actor: { id: "ecommerce_agent", name: "Agente Ecommerce Altum" },
          source: "webhook",
          ...(input.provider === "shopify" ? { shopifySourceEventId: eventRef.id } : {}),
        });
      }
    } catch (error) {
      connectionUpdates.lastAutomationError = error instanceof Error ? error.message.slice(0, 500) : "ecommerce_agent_failed";
      connectionUpdates.lastAutomationErrorAt = FieldValue.serverTimestamp();
    }
  }

  await assertActive();
  if (input.provider === "shopify" && connectionUpdates.lastAutomationError) throw new Error("SHOPIFY_OCCURRENCE_AUTOMATION_UNCONFIRMED");
  if (input.provider === "shopify") return connectionUpdates;
  await connectionRef.set(connectionUpdates, { merge: true });
  return connectionUpdates;
  });
  };

  if (input.provider === "shopify") return runShopifyOccurrence(eventRef.id, input.tenantId, execute);
  const executionResult = await execute();

  return {
    ok: true,
    topic: normalized.topic,
    eventId: eventRef.id,
    product: Boolean(normalized.product),
    order: Boolean(normalized.order),
    cart: Boolean(normalized.cart),
    ...(executionResult?.requiresReconciliation ? { requiresReconciliation: true } : {}),
    ...(executionResult?.resourceOrdering ? { resourceOrdering: executionResult.resourceOrdering } : {}),
  };
}

/** Existing automation consumer calls this; no second scheduler or unscoped
 * webhook bypass. Recovery uses the admitted source and current connection. */
export { processPendingShopifyOccurrences } from "@/lib/server/commerce/shopify-occurrence-recovery";

export async function processEcommerceSyncEvent(input: {
  tenantId: string;
  connectionId: string;
  provider: EcommerceProvider;
  event: CommerceSyncEvent;
  authorizationLease?: string;
}) {
  const headers = new Headers({
    "x-altum-event": input.event.topic,
    // API sync IDs identify a resource, unlike webhook delivery IDs. A changed
    // snapshot needs a new occurrence; identical snapshots retain one receipt.
    "x-altum-event-id": input.provider === "shopify"
      ? `sync:v1:${commerceSnapshotDigest([input.event.externalEventId, input.event.topic, input.event.payload])}`
      : input.event.externalEventId,
  });
  const req = new Request("https://altum.invalid/internal-commerce-sync", { method: "POST", headers });
  return processEcommerceWebhook({
    tenantId: input.tenantId,
    connectionId: input.connectionId,
    provider: input.provider,
    payload: input.event.payload,
    req,
    trusted: true,
    authorizationLease: input.authorizationLease,
  });
}
