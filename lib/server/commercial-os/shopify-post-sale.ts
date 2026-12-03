import "server-only";
import { randomUUID } from "node:crypto";
import { FieldValue, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { withCommercialTaskIndex } from "@/lib/crm-task-index";
import { resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { deriveEcommerceOrderJourney } from "@/lib/ecommerce-journey";
import { commerceSnapshotDigest } from "@/lib/server/commerce/event-identity";
import { readShopifyOrderDelivery, type ShopifyOrderDelivery } from "@/lib/server/commerce/providers/shopify";
import { connectionConfigFromDoc, readCommerceCredentials } from "@/lib/server/commerce/registry";
import { shopifyConnectionLease } from "@/lib/server/commerce/shopify-connection-authority";
import { readCurrentShopifyOrderObservation } from "@/lib/server/commerce/shopify-order-observation";
import { currentShopifyDeliveryConfirmation, type ShopifyDeliveryConfirmation } from "@/lib/server/commerce/shopify-delivery-confirmation";
import { shopifyPostSaleOrderNumber, shopifyPostSaleRecheckReason,
  shopifyPostSaleTaskWorkflow as taskSource } from "@/lib/server/commerce/shopify-post-sale-task";
import { commercialOsActivationRefs, isCertifiedCommercialOsExecution } from "./activation-readiness";
import { readCommercialHandoffRecipient } from "./case-store";
import { commercialCrmGeneration } from "./crm-fields";
import { operatingPlanRefs, type OperatingPlanVersion } from "./operating-plan";
import { shopifyOrderStatusEnabled } from "./order-status";

const db = adminDb;
const hour = 60 * 60_000;
const watchWindow = 35 * 24 * hour;
const checkInterval = 6 * hour;
const retryInterval = 15 * 60_000;
const leaseDuration = 2 * 60_000;
const field = "commercialPostSale";
const validId = (value: unknown): value is string => typeof value === "string" && /^[^/\s]{1,240}$/.test(value);

type Watch = {
  status: "waiting_delivery" | "task_created" | "closed" | "paused" | "expired";
  certificateId: string;
  nextAttemptAtMs?: number;
  watchUntilMs: number;
  leaseToken?: string;
  reason?: string;
};

function taskRef(tenantId: string, orderId: string) {
  return db.collection("lead_tasks").doc(`shopify_post_sale_${commerceSnapshotDigest([tenantId, orderId])}`);
}

function hasPostSaleTaskScope(task: FirebaseFirestore.DocumentSnapshot, tenantId: string, orderId: string) {
  return task.get("tenantId") === tenantId && task.get("metadata.workflow") === taskSource &&
    task.get("metadata.orderRecordId") === orderId;
}

function isRecheckingTask(task: FirebaseFirestore.DocumentSnapshot) {
  return task.get("status") === "draft" && task.get("resolutionReason") === shopifyPostSaleRecheckReason;
}

function cancelPendingTask(tx: Transaction, task: FirebaseFirestore.DocumentSnapshot,
  tenantId: string, orderId: string, reason: string) {
  if (!hasPostSaleTaskScope(task, tenantId, orderId) ||
      (task.get("status") !== "pending" && !isRecheckingTask(task))) return;
  tx.update(task.ref, withCommercialTaskIndex({ status: "canceled", resolutionReason: reason, version: FieldValue.increment(1),
    canceledAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, task.data()));
}

async function planAuthority(tx: Transaction, tenantId: string) {
  const { headRef, versionRef } = operatingPlanRefs(db, tenantId);
  const [settings, head, activation] = await tx.getAll(db.collection("tenant_settings").doc(tenantId), headRef,
    commercialOsActivationRefs(db, tenantId).headRef);
  if (!isCertifiedCommercialOsExecution({ settings: settings.data(), planHead: head.data(), activation: activation.data() })) return null;
  const versionId = head.get("activeVersionId"), certificateId = activation.get("certificateId");
  if (!validId(versionId) || !validId(certificateId)) return null;
  const plan = (await tx.get(versionRef(versionId))).data() as OperatingPlanVersion | undefined;
  if (!plan || plan.tenantId !== tenantId || plan.versionId !== versionId || !shopifyOrderStatusEnabled(plan)) return null;
  const humans = ["relationship", "handoff", "sales"].flatMap((roleId) =>
    plan.roles.find((role) => role.roleId === roleId)?.assignees.filter((person) => person.kind === "human").map((person) => person.id) || []);
  return { certificateId, humans };
}

function closedForOrder(order: FirebaseFirestore.DocumentData) {
  const journey = deriveEcommerceOrderJourney(order);
  return journey.terminal || journey.state === "partially_refunded";
}

/** Applied with the CRM link under the same canonical Shopify order turn. */
export async function observeShopifyPostSaleOrder(tx: Transaction, input: {
  tenantId: string; orderRef: DocumentReference; order: FirebaseFirestore.DocumentData;
}) {
  const { tenantId, orderRef, order } = input;
  const previous = order[field] as Watch | undefined;
  if (previous?.status === "closed") return;
  if (closedForOrder(order)) {
    if (!previous) return;
    const task = await tx.get(taskRef(tenantId, orderRef.id));
    cancelPendingTask(tx, task, tenantId, orderRef.id, order.journeyState);
    tx.update(orderRef, { [field]: { status: "closed", certificateId: previous.certificateId,
      watchUntilMs: previous.watchUntilMs, reason: order.journeyState } satisfies Watch,
      shopifyDeliveryConfirmation: FieldValue.delete() });
    return;
  }
  const updatingVerifiedOrder = previous?.status === "task_created" &&
    order.shopifyDeliveryConfirmation?.sourceEventId !== order.accountingSourceEventId;
  if (previous && previous.status !== "paused" && !updatingVerifiedOrder) return;
  const journey = deriveEcommerceOrderJourney(order);
  const nowMs = Date.now(), orderedAt = Date.parse(String(order.orderedAt || ""));
  const eligible = journey.paid && ["shipped", "delivered"].includes(journey.state) &&
    Number.isFinite(orderedAt) && orderedAt <= nowMs && orderedAt + watchWindow > nowMs;
  const [authority, task] = await Promise.all([eligible ? planAuthority(tx, tenantId) : null,
    updatingVerifiedOrder ? tx.get(taskRef(tenantId, orderRef.id)) : null]);
  if (task && hasPostSaleTaskScope(task, tenantId, orderRef.id) && task.get("status") === "pending") {
    tx.update(task.ref, withCommercialTaskIndex({ status: "draft", resolutionReason: shopifyPostSaleRecheckReason,
      version: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() }, task.data()));
  }
  if (!authority || (previous?.status === "paused" && previous.certificateId === authority.certificateId)) return;
  tx.update(orderRef, { [field]: { status: "waiting_delivery", certificateId: authority.certificateId,
    watchUntilMs: orderedAt + watchWindow, nextAttemptAtMs: nowMs } satisfies Watch });
}

type Claim = { tenantId: string; token: string; watch: Watch; sourceEventId: string; leadId: string;
  leadGeneration: string; connectionId: string; connectionLease: string;
  orderNumber: string; lookup: Parameters<typeof readShopifyOrderDelivery>[0] };

function stop(watch: Watch, status: Watch["status"], reason: string): Watch {
  return { status, reason, certificateId: watch.certificateId, watchUntilMs: watch.watchUntilMs };
}

function reschedule(watch: Watch, nowMs: number, delay: number, reason: string): Watch {
  const next = stop(watch, "waiting_delivery", reason);
  return nowMs >= watch.watchUntilMs ? stop(watch, "expired", reason)
    : { ...next, nextAttemptAtMs: Math.min(watch.watchUntilMs, nowMs + delay) };
}

async function findRecipient(tx: Transaction, tenantId: string, lead: FirebaseFirestore.DocumentData, humans: string[]) {
  const candidates = new Set([resolveCommercialAssigneeId(lead), ...humans].filter(validId));
  for (const ownerId of candidates) {
    try {
      const ownerName = await readCommercialHandoffRecipient(tx, db, tenantId, ownerId, {}, lead);
      return { ownerId, ownerName };
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "handoff_recipient_unavailable") throw error;
    }
  }
  return null;
}

async function claimOrder(ref: DocumentReference, nowMs: number): Promise<Claim | null> {
  const token = randomUUID();
  return db.runTransaction(async (tx) => {
    const order = (await tx.get(ref)).data();
    const watch = order?.[field] as Watch | undefined, tenantId = order?.tenantId;
    if (!order || !validId(tenantId) || !watch || watch.status !== "waiting_delivery" ||
        typeof watch.nextAttemptAtMs !== "number" || watch.nextAttemptAtMs > nowMs) return null;
    const update = (next: Watch) => { tx.update(ref, { [field]: next }); return null; };
    if (nowMs >= watch.watchUntilMs) return update(stop(watch, "expired", "delivery_not_confirmed"));
    const authority = await planAuthority(tx, tenantId);
    if (authority?.certificateId !== watch.certificateId) return update(stop(watch, "paused", "commercial_plan_changed"));
    const proof = await readCurrentShopifyOrderObservation(tx, db, tenantId, order);
    if (!proof?.journey.paid || closedForOrder(order) || !validId(order.leadId)) {
      return update(reschedule(watch, nowMs, retryInterval, "order_observation_unavailable"));
    }
    const [lead, connection] = await tx.getAll(db.collection("leads").doc(order.leadId),
      db.collection("ecommerce_connections").doc(order.connectionId));
    const leadGeneration = commercialCrmGeneration(lead), configuration = connection.data();
    if (!leadGeneration || lead.get("tenantId") !== tenantId || lead.get("deletedAt") || lead.get("archivedAt") ||
        !configuration || configuration.tenantId !== tenantId || configuration.status !== "active") {
      return update(reschedule(watch, nowMs, retryInterval, "lead_or_connection_unavailable"));
    }
    const orderNumber = shopifyPostSaleOrderNumber(order.orderNumber);
    if (!orderNumber) return update(stop(watch, "paused", "order_reference_unverified"));
    const credentials = readCommerceCredentials(configuration.apiCredentials);
    if (!credentials.accessToken) return update(reschedule(watch, nowMs, checkInterval, "shopify_credentials_unavailable"));
    tx.update(ref, { [field]: { ...watch, leaseToken: token, nextAttemptAtMs: nowMs + leaseDuration } });
    return { tenantId, token, watch, sourceEventId: proof.sourceEventId, leadId: lead.id, leadGeneration,
      connectionId: connection.id, connectionLease: shopifyConnectionLease(connection.id, configuration),
      orderNumber, lookup: { connection: connectionConfigFromDoc(connection.id, configuration),
        credentials, externalOrderId: String(order.externalOrderId) } };
  });
}

async function settleDelivery(ref: DocumentReference, claim: Claim, delivery: ShopifyOrderDelivery, nowMs: number) {
  return db.runTransaction(async (tx) => {
    const order = (await tx.get(ref)).data(), watch = order?.[field] as Watch | undefined;
    if (!order || order.tenantId !== claim.tenantId || watch?.leaseToken !== claim.token) return "superseded" as const;
    const update = (next: Watch) => { tx.update(ref, { [field]: next }); return next.status; };
    if (delivery.status === "unverified" || delivery.status === "awaiting_delivery") {
      if (delivery.status === "awaiting_delivery" &&
          order.shopifyDeliveryConfirmation?.sourceEventId === claim.sourceEventId) {
        tx.update(ref, { shopifyDeliveryConfirmation: FieldValue.delete() });
      }
      return update(reschedule(claim.watch, nowMs, checkInterval, delivery.status));
    }
    const { tenantId } = claim;
    const authority = await planAuthority(tx, tenantId);
    if (authority?.certificateId !== claim.watch.certificateId) return update(stop(claim.watch, "paused", "commercial_plan_changed"));
    const proof = await readCurrentShopifyOrderObservation(tx, db, tenantId, order);
    if (!proof?.journey.paid || proof.sourceEventId !== claim.sourceEventId || order.leadId !== claim.leadId ||
        order.connectionId !== claim.connectionId || closedForOrder(order)) {
      return update(reschedule(claim.watch, nowMs, retryInterval, "order_observation_changed"));
    }
    const [lead, connection, task] = await tx.getAll(db.collection("leads").doc(claim.leadId),
      db.collection("ecommerce_connections").doc(claim.connectionId), taskRef(tenantId, ref.id));
    const configuration = connection.data();
    if (commercialCrmGeneration(lead) !== claim.leadGeneration || lead.get("tenantId") !== tenantId ||
        lead.get("deletedAt") || lead.get("archivedAt") || !configuration ||
        shopifyConnectionLease(connection.id, configuration) !== claim.connectionLease) {
      return update(reschedule(claim.watch, nowMs, retryInterval, "post_sale_destination_changed"));
    }
    if (delivery.status !== "delivered") {
      cancelPendingTask(tx, task, tenantId, ref.id, "shopify_order_ineligible");
      tx.update(ref, { shopifyDeliveryConfirmation: FieldValue.delete() });
      return update(stop(claim.watch, "closed", "shopify_order_ineligible"));
    }
    const checkedAtMs = Date.now();
    if (delivery.deliveredAtMs > checkedAtMs) {
      return update(reschedule(claim.watch, nowMs, checkInterval, "delivery_time_unverified"));
    }
    const scope = { tenantId, orderId: ref.id, leadId: claim.leadId, leadGeneration: claim.leadGeneration };
    const prior = currentShopifyDeliveryConfirmation(order, scope);
    const confirmation: ShopifyDeliveryConfirmation = prior?.deliveredAtMs === delivery.deliveredAtMs ? prior
      : { ...scope, source: "shopify_fulfillments", connectionId: claim.connectionId, sourceEventId: claim.sourceEventId,
        deliveredAtMs: delivery.deliveredAtMs, checkedAtMs };
    const recipient = task.exists ? null : await findRecipient(tx, tenantId, lead.data()!, authority.humans);
    tx.update(ref, { shopifyDeliveryConfirmation: confirmation });

    if (!task.exists) {
      if (!recipient) return update(reschedule(claim.watch, nowMs, checkInterval, "assignee_unavailable"));
      tx.create(task.ref, withCommercialTaskIndex({
        tenantId, leadId: claim.leadId, ownerUserId: recipient.ownerId, ownerName: recipient.ownerName,
        type: "follow_up", title: `Retorno pós-entrega do pedido ${claim.orderNumber}`,
        priority: "medium", dueAt: new Date(Math.max(nowMs, delivery.deliveredAtMs + 24 * hour)),
        status: "pending", source: taskSource, version: 1,
        createdBy: "commercial_os", createdByName: "Altum",
        metadata: { workflow: taskSource, orderRecordId: ref.id, connectionId: claim.connectionId, sourceEventId: claim.sourceEventId,
          fulfillmentIds: delivery.fulfillmentIds, deliveredAtMs: delivery.deliveredAtMs, checkedAtMs,
          certificateId: claim.watch.certificateId, purpose: "delivery_support" },
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      }));
    } else if (!hasPostSaleTaskScope(task, tenantId, ref.id) || task.get("leadId") !== claim.leadId ||
        task.get("metadata.connectionId") !== claim.connectionId) {
      return update(stop(claim.watch, "paused", "post_sale_task_scope_conflict"));
    } else if (isRecheckingTask(task)) {
      tx.update(task.ref, withCommercialTaskIndex({ status: "pending", resolutionReason: FieldValue.delete(),
        version: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() }, task.data()));
    }
    update(stop(claim.watch, "task_created", "shopify_delivery_confirmed"));
    return task.exists ? "delivery_revalidated" as const : "task_created" as const;
  });
}

export async function runShopifyPostSalePass(input: { limit: number; nowMs?: number },
  lookup = readShopifyOrderDelivery) {
  const nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 10 || !Number.isSafeInteger(nowMs)) {
    throw new Error("invalid_post_sale_pass");
  }
  if (process.env.COMMERCIAL_OS_EXECUTION_ENABLED !== "1") return { checked: 0, scheduled: 0 };
  const rows = await db.collection("ecommerce_orders").where(`${field}.nextAttemptAtMs`, "<=", nowMs)
    .orderBy(`${field}.nextAttemptAtMs`).limit(input.limit).get();
  let scheduled = 0;
  for (const row of rows.docs) {
    const claim = await claimOrder(row.ref, nowMs);
    if (!claim) continue;
    const delivery = await lookup(claim.lookup).catch((): ShopifyOrderDelivery => ({ status: "unverified" }));
    const status = await settleDelivery(row.ref, claim, delivery, nowMs);
    if (status === "task_created") scheduled++;
  }
  return { checked: rows.size, scheduled };
}
