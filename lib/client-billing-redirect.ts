import { CLIENT_SETTINGS_INDEX, clientSettingsHref } from "./client-settings-index";

const origin = "https://cyprian.invalid";
const subscriptionPath = "/cliente/assinatura";
const billingPaths = new Set([
  subscriptionPath,
  "/cliente/painel/assinatura",
  `${CLIENT_SETTINGS_INDEX}/faturamento`,
]);

export const BILLING_ACCESS_CODES = ["trial_expired", "billing_grace_expired", "subscription_ended", "tenant_billing_blocked"] as const;

function clientPath(path: string | null | undefined, maxLength: number) {
  if (!path || path.length > maxLength || !path.startsWith("/cliente/") ||
      path.includes("\\") || [...path].some(character => character < " ")) return null;
  try {
    return new URL(path, origin);
  } catch {
    return null;
  }
}

function dashboardPath(path: string | null | undefined) {
  if (!path || !/^\/cliente\/painel(?:[/?#]|$)/.test(path)) return null;
  const url = clientPath(path, 1800);
  return url && /^\/cliente\/painel(?:\/|$)/.test(url.pathname) ? url : null;
}

function isBillingPath(pathname: string) {
  return billingPaths.has(pathname.replace(/\/$/, ""));
}

export function billingCheckoutResult(value?: string | null) {
  return value === "success" || value === "cancelled" || value === "expired" ? value : null;
}

function isBillingReason(reason?: string | null): reason is typeof BILLING_ACCESS_CODES[number] {
  return BILLING_ACCESS_CODES.some(code => code === reason);
}

function scopedPath(url: URL, tenantId?: string) {
  if (tenantId) url.searchParams.set("tenantId", tenantId);
  return url.pathname + url.search + url.hash;
}

export function billingDashboardHref(next?: string | null, tenantId?: string) {
  return scopedPath(dashboardPath(next) || new URL("/cliente/painel", origin), tenantId);
}

export function billingTaskHref(next?: string | null, tenantId?: string) {
  const url = dashboardPath(next);
  if (!url || isBillingPath(url.pathname)) return null;
  const taskTenant = url.searchParams.get("tenantId");
  if (tenantId && taskTenant && taskTenant !== tenantId) return null;
  return scopedPath(url, tenantId);
}

type BillingQuery = {
  tenantId?: string;
  next?: string | null;
  reason?: string | null;
  checkout?: string | null;
};

function buildBillingHref({ tenantId, next, reason, checkout }: BillingQuery, pathname: string, hash = "") {
  const params = new URLSearchParams();
  if (isBillingReason(reason)) params.set("reason", reason);
  if (tenantId) params.set("tenantId", tenantId);
  const task = billingTaskHref(next, tenantId);
  if (task) params.set("next", task);
  const result = billingCheckoutResult(checkout);
  if (result) params.set("checkout", result);
  return pathname + (params.size ? `?${params}` : "") + hash;
}

export function subscriptionHref(query: BillingQuery = {}) {
  return buildBillingHref(query, subscriptionPath);
}

function readBillingEntry(path?: string | null, tenantId?: string) {
  const url = clientPath(path, 2800);
  if (!url || !isBillingPath(url.pathname)) return null;
  const originalTenant = url.searchParams.get("tenantId");
  const company = tenantId || originalTenant || undefined;
  if (originalTenant && tenantId && originalTenant !== tenantId) {
    return { pathname: url.pathname, hash: "", query: { tenantId: company } };
  }
  const settingsOrigin = url.pathname.replace(/\/$/, "") === `${CLIENT_SETTINGS_INDEX}/faturamento`
    ? clientSettingsHref(company, url.searchParams.get("settingsSearch"), url.searchParams.get("settingsGroup"))
    : null;
  return {
    pathname: url.pathname,
    hash: url.hash,
    query: {
      tenantId: company,
      reason: url.searchParams.get("reason"),
      next: billingTaskHref(url.searchParams.get("next"), company) || settingsOrigin,
      checkout: url.searchParams.get("checkout"),
    },
  };
}

export function billingEntryHref(path?: string | null, tenantId?: string) {
  const entry = readBillingEntry(path, tenantId);
  return entry ? buildBillingHref(entry.query, entry.pathname, entry.hash) : null;
}

export function getClientBillingRedirect(payload: { code?: string; tenantId?: string }, status: number, next?: string) {
  if (![402, 403].includes(status) || !isBillingReason(payload.code)) return null;
  const entry = readBillingEntry(next, payload.tenantId);
  const query = entry?.query || { tenantId: payload.tenantId, next };
  return buildBillingHref({ ...query, reason: payload.code }, subscriptionPath, entry?.hash);
}
