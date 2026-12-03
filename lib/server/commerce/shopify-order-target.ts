import "server-only";
import { createHash } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { equivalentShopifyOrderIds, equivalentShopifyCustomerIds, shopifyOrderStorageCandidates, shopifyCustomerStorageCandidates } from "@/lib/shopify-order-identity";

type Order = { externalOrderId: string; customerExternalId: string };
const key = (parts: string[]) => createHash("sha256").update(parts.map(value => value.trim().slice(0, 500)).join("|")).digest("hex").slice(0, 32);

/** Preserve the unique existing representation and its ledger/cursor/lead.
 * Two legacy representations require classification, never automatic merging. */
export async function resolveShopifyOrderTarget<T extends Order>(tx: FirebaseFirestore.Transaction, input: {
  tenantId: string; connectionId: string; order: T;
}): Promise<T> {
  const ids = shopifyOrderStorageCandidates(input.order.externalOrderId);
  const snapshots = await Promise.all(ids.map(id => tx.get(adminDb.collection("ecommerce_orders").doc(key([input.tenantId, input.connectionId, id])))));
  const existing = snapshots.filter(snapshot => snapshot.exists);
  if (existing.length > 1) throw new Error("COMMERCE_SHOPIFY_ORDER_DUPLICATE_LEGACY_REQUIRES_REVIEW");
  const current = existing[0]?.data();
  if (!current) {
    const customerIds = shopifyCustomerStorageCandidates(input.order.customerExternalId);
    const customers = await Promise.all(customerIds.map(id => tx.get(adminDb.collection("ecommerce_customers").doc(key([input.tenantId, input.connectionId, id])))));
    const found = customers.filter(snapshot => snapshot.exists);
    if (found.length > 1) throw new Error("COMMERCE_SHOPIFY_ORDER_CUSTOMER_DUPLICATE_REQUIRES_REVIEW");
    const customer = found[0]?.data();
    if (customer && (customer.tenantId !== input.tenantId || customer.connectionId !== input.connectionId || customer.provider !== "shopify"
      || !equivalentShopifyCustomerIds(customer.customerKey, input.order.customerExternalId))) throw new Error("COMMERCE_SHOPIFY_ORDER_CUSTOMER_BINDING_CHANGED");
    return { ...input.order, externalOrderId: ids[0], customerExternalId: customer ? String(customer.customerKey) : customerIds[0] || "" };
  }
  if (current.tenantId !== input.tenantId || current.connectionId !== input.connectionId || current.provider !== "shopify"
    || !equivalentShopifyOrderIds(current.externalOrderId, input.order.externalOrderId)
    || !equivalentShopifyCustomerIds(current.customerExternalId, input.order.customerExternalId)) {
    throw new Error("COMMERCE_SHOPIFY_ORDER_EXISTING_BINDING_CHANGED");
  }
  return { ...input.order, externalOrderId: String(current.externalOrderId), customerExternalId: String(current.customerExternalId) };
}
