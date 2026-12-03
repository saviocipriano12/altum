import "server-only";
import type { Firestore, Transaction } from "firebase-admin/firestore";
import { deriveEcommerceOrderJourney } from "@/lib/ecommerce-journey";
import { equivalentShopifyCustomerIds, equivalentShopifyOrderIds, readBusinessShopifyOrder } from "@/lib/shopify-order-identity";
import { commerceSnapshotDigest } from "./event-identity";
import { readAuthorizedShopifyOccurrence } from "./shopify-occurrence";

const validId = (id: unknown): id is string => typeof id === "string" && /^[^/\s]{1,240}$/.test(id);

/** Reads the exact order snapshot that completed the authenticated Shopify occurrence. */
export async function readCurrentShopifyOrderObservation(tx: Transaction, db: Firestore,
  tenantId: string, order: FirebaseFirestore.DocumentData) {
  const sourceEventId = order.accountingSourceEventId;
  if (order.tenantId !== tenantId || order.provider !== "shopify" || order.accountingProtocolVersion !== 1 ||
      !validId(order.connectionId) || !validId(sourceEventId)) return null;
  let source: FirebaseFirestore.DocumentData;
  try {
    source = await readAuthorizedShopifyOccurrence(tx, sourceEventId, tenantId);
  } catch (error) {
    // Authorization and provenance failures lack a usable purchase fact. Retry database failures.
    if (error instanceof Error && /^SHOPIFY_OCCURRENCE_/.test(error.message)) return null;
    throw error;
  }
  const observed = readBusinessShopifyOrder(source);
  if (source.occurrence.status !== "done" || source.connectionId !== order.connectionId ||
      source.resourceOrdering?.order?.decision !== "apply" || !observed ||
      !equivalentShopifyOrderIds(observed.externalOrderId, order.externalOrderId) ||
      !equivalentShopifyCustomerIds(observed.customerExternalId, order.customerExternalId)) return null;
  const scopedSnapshot = { ...observed, externalOrderId: order.externalOrderId, customerExternalId: order.customerExternalId };
  const fingerprint = commerceSnapshotDigest(scopedSnapshot);
  if (commerceSnapshotDigest(Object.fromEntries(Object.keys(scopedSnapshot).map((key) => [key, order[key]]))) !== fingerprint) return null;
  const cursorId = commerceSnapshotDigest([tenantId, order.connectionId, "shopify", "order", order.externalOrderId]);
  const cursor = (await tx.get(db.collection("commerce_resource_state_internal").doc(cursorId))).data();
  if (source.resourceOrdering.order.cursorId !== cursorId || cursor?.protocolVersion !== 1 || cursor.tenantId !== tenantId || cursor.connectionId !== order.connectionId ||
      cursor.provider !== "shopify" || cursor.kind !== "order" || cursor.resourceId !== order.externalOrderId ||
      cursor.status !== "observed" || cursor.fact?.fingerprint !== fingerprint) return null;
  const journey = deriveEcommerceOrderJourney(observed);
  if (journey.state !== order.journeyState) return null;
  return { observed, sourceEventId, journey };
}
