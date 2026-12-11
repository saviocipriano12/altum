import { commercialRecordId } from "./client-commercial-navigation";
import { CLIENT_SETTINGS_SECTIONS, SETTINGS_SEARCH_LIMIT } from "./client-settings-index";

export const COMPANY_CHANNELS_PATH = "/cliente/painel/configuracoes/canais";
export type ChannelAuthorizationProvider = "meta" | "google";

type Params = Pick<URLSearchParams, "get">;
type ReturnStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const RETURN_LIFETIME_MS = 30 * 60_000;

function returnKey(tenantId: string, userId: string, provider: ChannelAuthorizationProvider) {
  return JSON.stringify(["cyprian:channel-provider-return", tenantId, userId, provider]);
}

function authorizationContext(params: Params) {
  const result = new URLSearchParams();
  const returnChatId = commercialRecordId(params.get("returnChatId"));
  const channelId = commercialRecordId(params.get("channelId"));
  const connect = params.get("connect") || "";
  if (returnChatId) result.set("returnChatId", returnChatId);
  if (channelId) result.set("channelId", channelId);
  else if (/^(instagram|messenger|meta_ads|google_ads)$/.test(connect)) result.set("connect", connect);

  const from = params.get("from");
  if (from === "implantacao" || from === "onboarding" || from === "settings" || from === "conversas") {
    result.set("from", from);
    if (from === "implantacao") {
      const item = params.get("readinessItem");
      if (item && /^[a-z][a-z0-9_-]{0,69}$/.test(item)) result.set("readinessItem", item);
    }
    if (from === "settings") {
      const group = params.get("settingsGroup");
      if (group && CLIENT_SETTINGS_SECTIONS.some(section => section.id === group)) result.set("settingsGroup", group);
      const search = params.get("settingsSearch")?.trim().slice(0, SETTINGS_SEARCH_LIMIT);
      if (search) result.set("settingsSearch", search);
    }
  }
  return result;
}

export function rememberChannelProviderReturn(tenantId: string, userId: string, provider: ChannelAuthorizationProvider, params: Params, storage?: ReturnStorage) {
  if (params.get("tenantId") !== tenantId) return;
  try {
    const currentStorage = storage ?? sessionStorage;
    const key = returnKey(tenantId, userId, provider);
    const context = authorizationContext(params).toString();
    if (context) currentStorage.setItem(key, JSON.stringify({ context, expiresAt: Date.now() + RETURN_LIFETIME_MS }));
    else currentStorage.removeItem(key);
  } catch { /* The provider can open when browser storage is unavailable. */ }
}

export function restoreChannelProviderReturn(url: URL, tenantId: string, userId: string, provider: ChannelAuthorizationProvider, storage?: ReturnStorage) {
  if (url.pathname !== COMPANY_CHANNELS_PATH || url.searchParams.get("tenantId") !== tenantId) return false;
  try {
    const currentStorage = storage ?? sessionStorage;
    const key = returnKey(tenantId, userId, provider);
    const raw = currentStorage.getItem(key);
    currentStorage.removeItem(key);
    if (!raw) return false;
    const saved = JSON.parse(raw) as { expiresAt?: unknown; context?: unknown };
    if (typeof saved?.expiresAt !== "number" || saved.expiresAt <= Date.now() || typeof saved.context !== "string") return false;
    const existing = authorizationContext(url.searchParams);
    authorizationContext(new URLSearchParams(saved.context)).forEach((value, name) => {
      const ownsSelection = (name === "channelId" || name === "connect") && (existing.has("channelId") || existing.has("connect"));
      const ownsOrigin = (name === "from" || name === "readinessItem" || name === "settingsGroup" || name === "settingsSearch") && existing.has("from");
      if (!ownsSelection && !ownsOrigin && !existing.has(name)) url.searchParams.set(name, value);
    });
    return true;
  } catch {
    return false;
  }
}
