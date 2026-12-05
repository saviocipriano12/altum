import { isChatGptClientMetadataUrl, isChatGptOAuthRedirect, parseMcpOAuthScopes } from "./oauth-contract";
import type { Scope } from "./scope-catalog";

const fields = {
  client_id: 500,
  client_name: 180,
  code_challenge: 180,
  code_challenge_method: 20,
  redirect_uri: 500,
  resource: 500,
  response_type: 40,
  scope: 1000,
  state: 1000,
  tenantId: 180,
} as const;

type Field = keyof typeof fields;
type ConsentQuery = Pick<URLSearchParams, "getAll">;
type RequestData = Record<Field, string>;
type ReturnTarget = { uri: string; audience: string; clientName: string; state: string };

export type ConsentRequest = ReturnTarget & { data: RequestData; scopes: Scope[]; offline: boolean };
export type ConsentInput = { request: ConsentRequest | null; target: ReturnTarget | null; issue?: "invalid" | "scope" };

function callbackUrl(value: string) {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

export function readConsentRequest(query: ConsentQuery): ConsentInput {
  const data = {} as RequestData;
  for (const key of Object.keys(fields) as Field[]) {
    const values = query.getAll(key);
    const value = values[0]?.trim() || "";
    if (values.length > 1 || value.length > fields[key] || /[\u0000-\u001f\u007f]/u.test(value)) {
      return { request: null, target: null, issue: "invalid" };
    }
    data[key] = value;
  }

  const url = callbackUrl(data.redirect_uri);
  if (!url || ["code", "error", "error_description", "state", "iss"].some(key => url.searchParams.has(key)) ||
    (isChatGptClientMetadataUrl(data.client_id) && !isChatGptOAuthRedirect(data.redirect_uri))) {
    return { request: null, target: null, issue: "invalid" };
  }
  const target = { uri: url.href, audience: url.host, clientName: data.client_name || "Aplicativo externo", state: data.state };
  if (!/^[a-z0-9_-]{43}$/i.test(data.code_challenge) ||
    (data.code_challenge_method && data.code_challenge_method !== "S256") ||
    (data.response_type && data.response_type !== "code") ||
    /[\\/]/.test(data.tenantId) || data.tenantId === "." || data.tenantId === "..") {
    return { request: null, target, issue: "invalid" };
  }

  try {
    const { scopes, offline } = parseMcpOAuthScopes(data.scope, true);
    return { target, request: { ...target, data, scopes, offline } };
  } catch {
    return { request: null, target, issue: "scope" };
  }
}

export function declinedCallback(target: ReturnTarget, issuer: string) {
  const url = new URL(target.uri);
  url.searchParams.set("error", "access_denied");
  if (target.state) url.searchParams.set("state", target.state);
  url.searchParams.set("iss", issuer);
  return url.href;
}

export function consentIssuer(value: unknown) {
  if (typeof value !== "string") return null;
  const url = callbackUrl(value);
  return url && !url.search ? value : null;
}

export function confirmedCallback(value: unknown, request: ConsentRequest) {
  if (typeof value !== "string") return null;
  const callback = callbackUrl(value);
  if (!callback || callback.searchParams.getAll("code").length !== 1 || !callback.searchParams.get("code") ||
    callback.searchParams.getAll("state").length > 1 ||
    (callback.searchParams.get("state") || "") !== request.state ||
    callback.searchParams.getAll("iss").length !== 1 || !consentIssuer(callback.searchParams.get("iss"))) return null;
  const requested = new URL(request.uri);
  if (callback.origin !== requested.origin || callback.pathname !== requested.pathname) return null;
  for (const key of ["code", "state", "iss"]) callback.searchParams.delete(key);
  return callback.searchParams.toString() === requested.searchParams.toString() ? value : null;
}

export function consentError(status: number, code?: string) {
  if (status === 401) return { message: "Sua sessão expirou. Entre novamente para revisar o pedido.", signIn: true };
  if (code === "MCP_DISABLED") return { message: "As conexões externas estão pausadas nesta empresa. Confira a política de acesso." };
  if (code === "CLIENT_NOT_ALLOWED") return { message: "O aplicativo está fora da política de acesso desta empresa." };
  if (code === "INVALID_SCOPE") return { message: "O aplicativo pediu permissões que a Cyprian não reconhece. Inicie um novo pedido no aplicativo.", restart: true };
  if (status === 410 || ["INVALID_GRANT", "EXPIRED_REQUEST", "REQUEST_EXPIRED"].includes(code || "")) {
    return { message: "O pedido expirou. Abra o aplicativo para iniciar uma nova conexão.", restart: true };
  }
  if (status === 403) return { message: "A conta atual não tem permissão para autorizar este aplicativo nesta empresa." };
  return { message: "A Cyprian recusou o pedido. Confira o aplicativo de origem e inicie uma nova conexão.", restart: true };
}
