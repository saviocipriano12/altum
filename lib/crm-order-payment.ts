import { deriveEcommerceOrderJourney, type EcommerceOrderJourneyState } from "./ecommerce-journey";

type CrmOrder = {
  journeyState?: EcommerceOrderJourneyState;
  status?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  totalPrice?: number | null;
  currency?: string;
};

const paymentPresentation = {
  paid: { label: "Pagamento confirmado", tone: "green" },
  pending: { label: "Pagamento pendente", tone: "orange" },
  authorized: { label: "Pagamento autorizado", tone: "orange" },
  partialPayment: { label: "Pagamento parcial", tone: "orange" },
  partialRefund: { label: "Estorno parcial", tone: "orange" },
  refunded: { label: "Estornado", tone: "red" },
  expired: { label: "Pagamento expirado", tone: "red" },
  failed: { label: "Pagamento recusado", tone: "red" },
  voided: { label: "Pagamento cancelado", tone: "red" },
  review: { label: "Pagamento em revisão", tone: "orange" },
  unknown: { label: "Pagamento a confirmar", tone: "neutral" },
} as const;

const knownPaymentStatuses: Record<string, keyof typeof paymentPresentation> = {
  pending: "pending", pendente: "pending", unpaid: "pending", not_paid: "pending",
  partially_paid: "partialPayment", authorized: "authorized", autorizado: "authorized",
  failed: "failed", declined: "failed", denied: "failed", recusado: "failed",
  expired: "expired", voided: "voided", void: "voided", cancelled: "voided", canceled: "voided", cancelado: "voided",
};

export function crmOrderPaymentState(order: CrmOrder): keyof typeof paymentPresentation {
  const status = order.paymentStatus?.trim().toLowerCase().replace(/[\s-]+/g, "_") || "";
  const journey = deriveEcommerceOrderJourney(order);
  if (journey.state === "refunded" || order.journeyState === "refunded") return "refunded";
  if (Object.hasOwn(knownPaymentStatuses, status)) return knownPaymentStatuses[status];
  if (journey.state === "cancelled" || order.journeyState === "cancelled") return "review";
  if (journey.state === "partially_refunded" || (!status && order.journeyState === "partially_refunded")) return "partialRefund";
  if (status && journey.paid) return "paid";
  if (!status && (order.journeyState === "payment_confirmed" || order.journeyState === "fulfillment_pending")) return "paid";
  return "unknown";
}

export function presentCrmOrderPayment(order: CrmOrder) {
  return paymentPresentation[crmOrderPaymentState(order)];
}

export function summarizeCrmOrderPayments(orders: readonly CrmOrder[], aggregate: { count?: number | null; amount?: number | null }) {
  const paidOrders = orders.filter(order => {
    const state = crmOrderPaymentState(order);
    return state === "paid" || state === "partialRefund";
  });
  const storedCount = typeof aggregate.count === "number" && Number.isFinite(aggregate.count) ? aggregate.count : null;
  const storedAmount = typeof aggregate.amount === "number" && Number.isFinite(aggregate.amount) ? aggregate.amount : null;
  // The stored lifetime amount has no currency. Show the BRL total only when
  // the orders supplied to the profile have no other currency.
  const showBrlTotal = orders.every(order => (order.currency?.trim().toUpperCase() || "BRL") === "BRL");
  const loadedAmount = paidOrders.every(order => typeof order.totalPrice === "number" && Number.isFinite(order.totalPrice))
    ? paidOrders.reduce((total, order) => total + (order.totalPrice ?? 0), 0) : null;
  const amount = showBrlTotal ? storedAmount ?? loadedAmount : null;
  return {
    count: storedCount ?? paidOrders.length,
    amount,
    scopedToLoadedOrders: storedCount === null || (amount !== null && storedAmount === null),
  };
}
