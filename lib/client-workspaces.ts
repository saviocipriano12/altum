import { BILLING_ACCESS_CODES, billingDashboardHref } from "./client-billing-redirect";
import { readClientPreference, removeClientPreference, writeClientPreference } from "./client-storage";

function preferenceKey(userId: string) {
  return `cyprian:active-workspace:${userId}`;
}

export function readActiveWorkspace(userId: string) {
  const key = preferenceKey(userId);
  try { return window.sessionStorage.getItem(key) || readClientPreference(key) || ""; }
  catch { return readClientPreference(key) || ""; }
}

export function writeActiveWorkspace(userId: string, tenantId: string) {
  const key = preferenceKey(userId);
  try { window.sessionStorage.setItem(key, tenantId); } catch { /* Keep the account preference as a fallback. */ }
  writeClientPreference(key, tenantId);
}

export function forgetActiveWorkspace(userId: string, tenantId: string) {
  const key = preferenceKey(userId);
  try {
    if (window.sessionStorage.getItem(key) === tenantId) window.sessionStorage.removeItem(key);
  } catch { /* The company picker is still available. */ }
  if (readClientPreference(key) === tenantId) removeClientPreference(key);
}

export function workspaceReturnHref(back: string | null, current?: string | null) {
  if (!back || back.length > 2200 || back.includes("\\") || [...back].some(character => character < " ")) return null;
  if (/^\/cliente\/painel(?:[/?#]|$)/.test(back)) return billingDashboardHref(back, current || undefined);
  if (!/^\/cliente\/assinatura(?:\?|$)/.test(back)) return null;
  const query = new URLSearchParams(back.split("?")[1]);
  const copy = new URLSearchParams();
  if (current) copy.set("tenantId", current);
  const reason = query.get("reason");
  if (BILLING_ACCESS_CODES.some(code => code === reason)) copy.set("reason", reason!);
  const checkout = query.get("checkout");
  if (checkout && ["success", "cancelled", "expired"].includes(checkout)) copy.set("checkout", checkout);
  const next = query.get("next");
  if (next) copy.set("next", billingDashboardHref(next, current || undefined));
  return copy.size ? `/cliente/assinatura?${copy}` : "/cliente/assinatura";
}

export function workspaceChooserHref(current?: string | null, back?: string | null) {
  const query = new URLSearchParams();
  if (current) query.set("atual", current);
  const target = workspaceReturnHref(back ?? null, current);
  if (target) query.set("voltar", target);
  return query.size ? `/cliente/empresas?${query}` : "/cliente/empresas";
}

export function isWorkspaceChooserRoute(path: string) {
  return /^\/cliente\/empresas(?:\?|$)/.test(path);
}

export function workspaceAccessRecoveryHref(status: number, code?: string, tenantHint?: string) {
  if (status !== 403) return null;
  if (code === "workspace_membership_blocked" || (code === "portal_user_not_found" && tenantHint)) {
    return "/cliente/empresas?acesso=indisponivel";
  }
  return null;
}

export function workspaceNotificationTarget(tenantId: string, tag: string, url: string) {
  return { tag: `${tenantId}:${tag}`, url: billingDashboardHref(url, tenantId) };
}
