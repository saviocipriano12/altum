import "server-only";
import type { DocumentSnapshot, Firestore, Transaction } from "firebase-admin/firestore";
import { commercialCrmGeneration } from "@/lib/server/commercial-os/crm-fields";
import { currentShopifyDeliveryConfirmation } from "./shopify-delivery-confirmation";
import { readCurrentShopifyOrderObservation } from "./shopify-order-observation";

export const shopifyPostSaleTaskWorkflow = "commercial_os_shopify_post_sale";
export const shopifyPostSaleRecheckReason = "shopify_delivery_recheck";

export function shopifyPostSaleOrderNumber(value: unknown) {
  const number = typeof value === "string" ? value.trim() : "";
  if (!/^[#\p{L}\p{N}][#\p{L}\p{N} ._/-]{0,59}$/u.test(number)) return null;
  return /^\d+$/.test(number) ? `#${number}` : number;
}

/** Use the delivery and the corresponding authenticated order observation together. */
export async function readShopifyPostSaleTaskOrder(tx: Transaction, db: Firestore, tenantId: string,
  task: DocumentSnapshot, lead: DocumentSnapshot) {
  const orderId = task.get("metadata.orderRecordId");
  if (typeof orderId !== "string" || !/^[^/\s]{1,240}$/.test(orderId) ||
      task.get("tenantId") !== tenantId || task.get("leadId") !== lead.id ||
      lead.get("tenantId") !== tenantId || lead.get("deletedAt") || lead.get("archivedAt")) return null;
  const order = (await tx.get(db.collection("ecommerce_orders").doc(orderId))).data();
  if (!order || order.commercialPostSale?.status !== "task_created" ||
      order.connectionId !== task.get("metadata.connectionId") ||
      !currentShopifyDeliveryConfirmation(order, { tenantId, orderId, leadId: lead.id,
        leadGeneration: commercialCrmGeneration(lead) })) return null;
  return readCurrentShopifyOrderObservation(tx, db, tenantId, order);
}
