type SubscriptionCheckoutState = {
  canManage: boolean;
  checkoutStatus?: string | null;
  checkoutOpening?: boolean;
  operationPending: boolean;
  status: string;
  subscriptionId: string | null;
  accessDenial?: { code: string } | null;
  provider?: "stripe" | "asaas" | null;
};

export function awaitingCheckoutConfirmation(billing: SubscriptionCheckoutState | null, result: string | null) {
  return result === "success" && billing?.checkoutStatus !== "closed" &&
    billing?.status !== "active" && billing?.status !== "paid";
}

export function canStartSubscriptionCheckout(billing: SubscriptionCheckoutState | null, result: string | null) {
  if (!billing?.canManage || billing.provider === "stripe" || billing.operationPending || billing.checkoutOpening || awaitingCheckoutConfirmation(billing, result) ||
      billing.status === "blocked" || billing.accessDenial?.code === "tenant_billing_blocked") return false;
  if (billing.status === "pending") return billing.checkoutStatus === "closed";
  return (!billing.subscriptionId && billing.status === "trial") || billing.status === "cancelled" ||
    billing.accessDenial?.code === "subscription_ended";
}
