import "server-only";
import { createHash } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import { commerceSnapshotDigest } from "@/lib/server/commerce/event-identity";
import { readCurrentShopifyOrderObservation } from "@/lib/server/commerce/shopify-order-observation";
import { currentShopifyDeliveryConfirmation } from "@/lib/server/commerce/shopify-delivery-confirmation";
import { readScopedCaseStatusRequest, type CaseStatusRequest } from "./case-status-request";
import type { OperatingPlanVersion } from "./operating-plan";

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const numberOf = (value: unknown) => typeof value === "string" ? /^#?(\d{1,16})$/.exec(value)?.[1] : undefined;

const statusLabels = {
  order_created: "a loja registrou o pedido e ainda não confirmou o pagamento",
  payment_confirmed: "o pagamento foi confirmado",
  fulfillment_pending: "o pagamento foi confirmado e o pedido aguarda processamento",
  shipped: "a loja marcou o pedido como processado para envio",
  delivered: "a loja marcou o pedido como entregue",
  partially_refunded: "a loja registrou um reembolso",
  cancelled: "a loja marcou o pedido como cancelado",
  refunded: "a loja registrou um reembolso",
} as const;

type OrderStatus = keyof typeof statusLabels;
export type OrderStatusProof = {
  triggerSourceId: string;
  orderId: string;
  orderNumber: string;
  sourceEventId: string;
  status: OrderStatus;
  deliveryConfirmedAtMs?: number;
};

export function shopifyOrderStatusEnabled(plan: OperatingPlanVersion) {
  return plan.roles.some((role) => role.roleId === "catalog" && role.assignees.some((person) => person.kind === "agent"));
}

export function parseOrderStatusRequest(text: string): { orderNumber?: string } | null {
  const question = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[?!.,]+$/g, "").trim().replace(/\s+/g, " ");
  const subject = "(?:do |de |o )?(?:meu )?pedido(?: (?:numero |n[°º] ?)?#?(\\d{1,16}))?";
  const requests = [
    new RegExp(`^(?:qual (?:e )?o status|status|como (?:esta|anda)|onde esta|cade|quero (?:saber|acompanhar) o status) ${subject}$`),
    new RegExp(`^${subject} (?:ja )?(?:foi (?:enviado|entregue|cancelado|pago)|chegou|saiu|esta (?:pago|a caminho))$`),
  ];
  for (const request of requests) {
    const match = request.exec(question);
    if (match) return match[1] ? { orderNumber: match[1] } : {};
  }
  return null;
}

export function orderStatusPayloadHash(text: string, proof: OrderStatusProof) {
  return commerceSnapshotDigest([text, proof]);
}

export function renderOrderStatus(proof: OrderStatusProof) {
  if (proof.status === "delivered" && proof.deliveryConfirmedAtMs !== undefined) {
    return `Na última verificação na loja, todas as remessas do pedido #${proof.orderNumber} constavam como entregues.`;
  }
  return `Sobre o pedido #${proof.orderNumber}, na última atualização da loja, ${statusLabels[proof.status]}.`;
}

async function readOrderStatus(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: CaseStatusRequest) {
  const scoped = await readScopedCaseStatusRequest(tx, db, caseRef, input);
  if (!scoped) return null;
  const { tenantId, triggerSourceId } = input;
  const { binding, identity, customerText } = scoped;
  const request = parseOrderStatusRequest(customerText);
  if (!request) return null;

  const orders = db.collection("ecommerce_orders").where("tenantId", "==", tenantId)
    .where("leadId", "==", binding.leadId);
  const rows = request.orderNumber
    ? (await Promise.all([request.orderNumber, `#${request.orderNumber}`].map((number) =>
        tx.get(orders.where("orderNumber", "==", number).limit(2))))).flatMap((snapshot) => snapshot.docs)
    : (await tx.get(orders.limit(2))).docs;
  // With no unique match, avoid silently choosing a different purchase.
  if (rows.length !== 1) return null;
  const orderDoc = rows[0], order = orderDoc.data(), orderNumber = numberOf(order.orderNumber);
  if (!orderNumber || normalizePhoneBR(String(order.customerPhone || "")) !== identity.phone) return null;
  const proof = await readCurrentShopifyOrderObservation(tx, db, tenantId, order);
  if (!proof || normalizePhoneBR(String(proof.observed.customerPhone || "")) !== identity.phone) return null;
  const confirmation = currentShopifyDeliveryConfirmation(order, { tenantId, orderId: orderDoc.id,
    leadId: binding.leadId, leadGeneration: binding.generation });
  return { triggerSourceId, orderId: orderDoc.id, orderNumber, sourceEventId: proof.sourceEventId,
    status: confirmation ? "delivered" : proof.journey.state,
    ...(confirmation ? { deliveryConfirmedAtMs: confirmation.checkedAtMs } : {}) } satisfies OrderStatusProof;
}

export async function findOrderStatus(input: { tenantId: string; caseId: string; chatId: string;
  caseVersion: number; triggerSourceId: string }, db: Firestore = adminDb) {
  const caseRef = db.collection("commercial_cases_v1").doc(digest(input.tenantId, input.caseId));
  return db.runTransaction((tx) => readOrderStatus(tx, db, caseRef, input), { readOnly: true });
}

export async function verifyOrderStatusReply(tx: Transaction, db: Firestore, caseRef: DocumentReference,
  input: { tenantId: string; caseId: string; chatId: string; caseVersion: number; proof: OrderStatusProof; text?: string }) {
  const current = await readOrderStatus(tx, db, caseRef, { ...input, triggerSourceId: input.proof.triggerSourceId });
  if (!current || commerceSnapshotDigest(current) !== commerceSnapshotDigest(input.proof) ||
      input.text !== renderOrderStatus(current)) throw new Error("stale_order_status_reply");
}
