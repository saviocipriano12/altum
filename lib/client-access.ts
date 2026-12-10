const origin = "https://cyprian.invalid";
export const CLIENT_MCP_CONSENT_PATH = "/cliente/mcp/autorizar";
export const AUTH_EMAIL_TEMPORARILY_UNAVAILABLE = "O envio de e-mails está indisponível. Tente novamente em instantes ou abra a Ajuda.";

export function isClientMcpConsentTarget(target?: string | null) {
  return target?.split(/[?#]/, 1)[0] === CLIENT_MCP_CONSENT_PATH;
}

export function clientAccessTarget(value?: string | null): string | null {
  if (!value || value.length > (isClientMcpConsentTarget(value) ? 6500 : 2800) || !value.startsWith("/cliente/") ||
    value.includes("\\") || [...value].some(character => character < " ")) return null;

  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || (url.pathname !== CLIENT_MCP_CONSENT_PATH &&
      !/^\/cliente\/(?:painel(?:\/.*)?|empresas|assinatura)$/.test(url.pathname))) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

export function clientAccessContext(next?: string | null, tenantId?: string | null) {
  const target = clientAccessTarget(next);
  const url = target ? new URL(target, origin) : null;
  const candidate = tenantId?.trim() || url?.searchParams.get("tenantId") || "";
  const tenant = candidate.length <= 180 && !candidate.includes("/") ? candidate : "";
  if (url && tenant && url.pathname !== "/cliente/empresas") url.searchParams.set("tenantId", tenant);
  return { next: url ? url.pathname + url.search + url.hash : null, tenantId: tenant };
}

export function clientAccessQuery(next?: string | null, tenantId?: string | null) {
  const context = clientAccessContext(next, tenantId);
  const query = new URLSearchParams();
  if (context.next) query.set("next", context.next);
  if (context.tenantId) query.set("tenantId", context.tenantId);
  return query;
}

export function clientLoginHref(next?: string | null, tenantId?: string | null, reason?: "session-expired") {
  const query = clientAccessQuery(next, tenantId);
  if (reason) query.set("reason", reason);
  return query.size ? `/cliente/login?${query}` : "/cliente/login";
}

export function clientVerificationHref(next?: string | null, tenantId?: string | null) {
  const query = clientAccessQuery(next, tenantId);
  return query.size ? `/cliente/verificar-email?${query}` : "/cliente/verificar-email";
}

export function readClientEmailContinuation(value: string) {
  try {
    const url = new URL(value, origin);
    if (["/cliente/login", "/cliente/verificar-email"].includes(url.pathname)) {
      return clientAccessContext(url.searchParams.get("next"), url.searchParams.get("tenantId"));
    }
    if (url.pathname === "/cliente/painel/conta") return clientAccessContext(url.pathname + url.search + url.hash);
  } catch { /* Existing links may have no continuation. */ }
  return clientAccessContext();
}
