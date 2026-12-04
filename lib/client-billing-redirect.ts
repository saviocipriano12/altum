export const BILLING_ACCESS_CODES = ["trial_expired", "billing_grace_expired", "subscription_ended", "tenant_billing_blocked"] as const;

function dashboardPath(path: string | null | undefined) {
  if (!path || path.length > 1800 || !/^\/cliente\/painel(?:[/?#]|$)/.test(path) ||
      path.includes("\\") || [...path].some(character => character < " ")) return null;
  try {
    const url = new URL(path, "https://cyprian.invalid");
    return /^\/cliente\/painel(?:\/|$)/.test(url.pathname) ? url : null;
  } catch { return null; }
}

export function billingDashboardHref(next?: string | null, tenantId?: string) {
  const url = dashboardPath(next) || new URL("https://cyprian.invalid/cliente/painel");
  if (tenantId) url.searchParams.set("tenantId", tenantId);
  return url.pathname + url.search + url.hash;
}

export function getClientBillingRedirect(payload: { code?: string; tenantId?: string }, status: number, next?: string) {
  if (![402, 403].includes(status) || !BILLING_ACCESS_CODES.includes(payload.code as typeof BILLING_ACCESS_CODES[number])) return null;
  const params = new URLSearchParams({ reason: payload.code! });
  if (payload.tenantId) params.set("tenantId", payload.tenantId);
  const prior = next && /^\/cliente\/(assinatura|painel\/configuracoes\/faturamento)(?:\?|$)/.test(next)
    ? new URLSearchParams(next.split("?")[1]) : null;
  const continuation = prior ? prior.get("next") : next;
  if (dashboardPath(continuation)) params.set("next", billingDashboardHref(continuation, payload.tenantId));
  const checkout = prior?.get("checkout");
  if (checkout && ["success", "cancelled", "expired"].includes(checkout)) params.set("checkout", checkout);
  return "/cliente/assinatura?" + params.toString();
}
