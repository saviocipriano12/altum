import { billingDashboardHref, billingEntryHref } from "./client-billing-redirect";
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
  const billingEntry = billingEntryHref(back, current || undefined);
  if (billingEntry) return billingEntry;
  return /^\/cliente\/painel(?:[/?#]|$)/.test(back) ? billingDashboardHref(back, current || undefined) : null;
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
