const endedStripeStatuses = new Set(["canceled", "incomplete_expired"]);

export function subscriptionProvider(tenant: Record<string, unknown>) {
  if (tenant.billingProvider === "stripe") return "stripe";
  if (tenant.asaasSubscriptionId && tenant.asaasSubscriptionStatus !== "DELETED") return "asaas";
  if (tenant.stripeSubscriptionId) return "stripe";
  return tenant.billingProvider === "asaas" ? "asaas" : null;
}

export function hasManagedStripeSubscription(tenant: Record<string, unknown>) {
  if (typeof tenant.stripeSubscriptionStatus === "string" && endedStripeStatuses.has(tenant.stripeSubscriptionStatus)) return false;
  return Boolean(tenant.stripeSubscriptionId || tenant.billingProvider === "stripe");
}

export function stripeCardCheckoutUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.origin === "https://checkout.stripe.com" && !url.username && !url.password && url.pathname.startsWith("/c/pay/")
      ? url.toString() : null;
  } catch { return null; }
}
