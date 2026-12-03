import { deriveEcommerceOrderJourney } from "@/lib/ecommerce-journey";

export type ShopifyDeliveryConfirmation = {
  source: "shopify_fulfillments";
  tenantId: string;
  orderId: string;
  connectionId: string;
  leadId: string;
  leadGeneration: string;
  sourceEventId: string;
  deliveredAtMs: number;
  checkedAtMs: number;
};

export function currentShopifyDeliveryConfirmation(order: Record<string, unknown>, scope: {
  tenantId: string; orderId: string; leadId: string; leadGeneration: string | null;
}): ShopifyDeliveryConfirmation | null {
  if (order.provider !== "shopify" || order.tenantId !== scope.tenantId || order.leadId !== scope.leadId) return null;
  const proof = order.shopifyDeliveryConfirmation as ShopifyDeliveryConfirmation | undefined;
  if (!proof || proof.source !== "shopify_fulfillments" || proof.tenantId !== scope.tenantId ||
      proof.orderId !== scope.orderId || proof.connectionId !== order.connectionId || !proof.connectionId ||
      proof.leadId !== scope.leadId || !scope.leadGeneration || proof.leadGeneration !== scope.leadGeneration ||
      proof.sourceEventId !== order.accountingSourceEventId || !proof.sourceEventId ||
      !Number.isSafeInteger(proof.deliveredAtMs) || !Number.isSafeInteger(proof.checkedAtMs) ||
      proof.deliveredAtMs <= 0 || proof.deliveredAtMs > proof.checkedAtMs || proof.checkedAtMs > Date.now()) return null;
  const journey = deriveEcommerceOrderJourney(order);
  if (!journey.paid || (journey.state !== "shipped" && journey.state !== "delivered")) return null;
  return proof;
}

/** Keep the normalized source unchanged. CRM projects the same verified delivery used by the assistant. */
export function presentCommercialOrder(order: Record<string, unknown> & { id: string }, scope: {
  tenantId: string; leadId: string; leadGeneration: string | null;
}) {
  const confirmation = currentShopifyDeliveryConfirmation(order, { ...scope, orderId: order.id });
  const publicOrder = { ...order };
  delete publicOrder.shopifyDeliveryConfirmation;
  delete publicOrder.commercialPostSale;
  return confirmation ? { ...publicOrder, journeyState: "delivered", fulfillmentStatus: "delivered",
    deliveredAt: new Date(confirmation.deliveredAtMs).toISOString() } : publicOrder;
}
