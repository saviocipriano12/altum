import { activityDateIso, commercialActivityStatus } from "./crm-activity";
import { deriveEcommerceOrderJourney, type EcommerceOrderJourneyState } from "./ecommerce-journey";
import { normalizePipelineStageId } from "./pipeline";

export type PostSaleTask = { id: string; type?: string; title?: string; status?: string; dueAt?: unknown; source?: string; metadata?: { workflow?: string } };
export type PostSaleAction = { type?: string; status?: string };
export type PostSaleOrder = {
  id: string; orderNumber?: string; journeyState?: EcommerceOrderJourneyState;
  status?: string; paymentStatus?: string; fulfillmentStatus?: string; trackingCode?: string;
  orderedAt?: unknown; updatedAt?: unknown; createdAt?: unknown;
};

export function isPostSaleWon(stage: unknown) {
  return ["ganho", "won", "closed_won"].includes(normalizePipelineStageId(stage));
}

export function openPostSaleTask<T extends PostSaleTask>(tasks: readonly T[]) {
  const shopifyWorkflow = "commercial_os_shopify_post_sale";
  return tasks.find(task => (task.type === "pos_venda" || task.source === shopifyWorkflow || task.metadata?.workflow === shopifyWorkflow)
    && commercialActivityStatus(task.status || "pending") === "pending");
}

export function hasPostSaleAutomation(actions: readonly PostSaleAction[]) {
  return actions.some(action => action.type === "post_purchase_upsell" && action.status === "pending");
}

export function latestPostSaleOrder(orders: readonly PostSaleOrder[]) {
  const date = (order: PostSaleOrder) => Date.parse(activityDateIso(order.orderedAt || order.createdAt || order.updatedAt) || "") || 0;
  return orders.reduce<PostSaleOrder | undefined>((latest, order) => !latest || date(order) > date(latest) ? order : latest, undefined);
}

export function postSaleOrderState(order: PostSaleOrder): EcommerceOrderJourneyState {
  const current = deriveEcommerceOrderJourney(order);
  return current.terminal ? current.state : order.journeyState || current.state;
}

export function postSaleOrderNeedsReview(order: PostSaleOrder | undefined) {
  if (!order) return false;
  return ["cancelled", "refunded"].includes(postSaleOrderState(order));
}
