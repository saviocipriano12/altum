import { commercialHref, commercialRecordId } from "./client-commercial-navigation";

export type InboxConnectChannel = {
  id: string;
  type?: string;
  provider?: string;
  status?: string;
  connectionStatus?: string;
  displayName?: string;
  phoneNumber?: string;
  channelScope?: string;
  ownerUserId?: string;
  inboundReady?: boolean;
  outboundReady?: boolean;
  canTestDelivery?: boolean;
  source?: string;
  metadata?: { sessionId?: string };
};

const INBOX_TYPES = ["whatsapp", "instagram", "messenger", "site_chat", "site_form"];
const EXTERNAL_INBOX_TYPES = ["whatsapp", "instagram", "messenger"] as const;
const QR_PROVIDERS = ["evolution", "evolution_api"];

export function isInboxChannelConnected(channel: InboxConnectChannel) {
  return INBOX_TYPES.includes(channel.type || "") &&
    channel.status === "active" && channel.inboundReady !== false &&
    ["ready", "connected"].includes(channel.connectionStatus || "");
}

export function canManageInboxQrChannel(channel: InboxConnectChannel, input: {
  userId: string;
  canManageChannels: boolean;
  canManagePersonalChannel: boolean;
}) {
  return channel.type === "whatsapp" && QR_PROVIDERS.includes(channel.provider || "") &&
    channel.status !== "inactive" &&
    (input.canManageChannels ||
      (input.canManagePersonalChannel && channel.channelScope === "personal" && channel.ownerUserId === input.userId));
}

export function canPairInboxChannel(channel: InboxConnectChannel, input: Parameters<typeof canManageInboxQrChannel>[1]) {
  return canManageInboxQrChannel(channel, input) && !isInboxChannelConnected(channel);
}

export function inboxChannelStatus(channels: InboxConnectChannel[]) {
  const inboxChannels = channels.filter((channel) => INBOX_TYPES.includes(channel.type || ""));
  if (inboxChannels.some(isInboxChannelConnected)) return "connected";
  if (inboxChannels.some((channel) => channel.status !== "inactive" &&
      ["auth_pending", "connecting", "qr_required", "webhook_pending"].includes(channel.connectionStatus || ""))) return "waiting";
  return inboxChannels.length ? "needs_attention" : "empty";
}

export function inboxExternalConnections(channels: InboxConnectChannel[]) {
  const connected = new Set<string>();
  const pending = new Set<string>();
  const attention = new Set<string>();
  for (const channel of channels) {
    const type = EXTERNAL_INBOX_TYPES.find((value) => value === channel.type);
    if (!type || channel.status === "inactive") continue;
    if (isInboxChannelConnected(channel)) {
      connected.add(type);
      if (channel.outboundReady === false) attention.add(type);
    } else if (["auth_pending", "connecting", "webhook_pending"].includes(channel.connectionStatus || "")) pending.add(type);
    else attention.add(type);
  }
  return { connected: connected.size > 0, pending: [...pending], attention: [...attention] };
}

export function inboxChannelNeedsAttention(channel: InboxConnectChannel) {
  return ["inactive", "error"].includes(channel.status || "") ||
    ["disconnected", "offline", "error", "degraded", "reauth_required", "revoked"].includes(channel.connectionStatus || "");
}

export function inboxThreadChannelIssue(channel: InboxConnectChannel | null) {
  if (!channel || !EXTERNAL_INBOX_TYPES.some(type => type === channel.type)) return null;
  if (inboxChannelNeedsAttention(channel)) {
    return { label: "Conexão indisponível", blocksSending: true };
  }
  if (["auth_pending", "connecting", "qr_required"].includes(channel.connectionStatus || "")) {
    return { label: "Conexão pendente", blocksSending: true };
  }
  if (channel.outboundReady === false) return { label: "Envio indisponível", blocksSending: true };
  if (channel.inboundReady === false && (channel.outboundReady === true || channel.connectionStatus === "webhook_pending")) {
    return { label: "Recebimento pendente", blocksSending: false };
  }
  return null;
}

export function inboxChannelSettingsHref(tenantId: string, chatId?: string | null, input: {
  personal?: boolean;
  channelId?: string | null;
  fromQueue?: boolean;
} = {}) {
  const query = new URLSearchParams({ tenantId });
  const validChatId = commercialRecordId(chatId);
  if (validChatId) query.set("returnChatId", validChatId);
  else if (input.fromQueue && !input.personal) query.set("from", "conversas");
  const validChannelId = commercialRecordId(input.channelId);
  if (validChannelId) query.set("channelId", validChannelId);
  const path = input.personal ? "/cliente/painel/configuracoes/meu-whatsapp" : "/cliente/painel/configuracoes/canais";
  return `${path}?${query}`;
}

export function inboxChannelReturnHref(tenantId: string | undefined, params: Pick<URLSearchParams, "get">) {
  if (!tenantId || tenantId !== params.get("tenantId")) return null;
  const chatId = commercialRecordId(params.get("returnChatId"));
  if (chatId) return commercialHref("inbox", { tenantId, chatId }) + "&resumeQueue=1";
  return params.get("from") === "conversas" ? commercialHref("inbox", { tenantId }) + "&useSavedFilters=0" : null;
}

type ProviderReturnStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function inboxChannelProviderReturnKey(tenantId: string, userId: string) {
  return JSON.stringify(["cyprian-inbox-channel-return", tenantId, userId]);
}

export function takeInboxChannelProviderReturn(tenantId: string, userId: string, storage?: ProviderReturnStorage) {
  const key = inboxChannelProviderReturnKey(tenantId, userId);
  try {
    const currentStorage = storage ?? sessionStorage;
    const raw = currentStorage.getItem(key);
    currentStorage.removeItem(key);
    const saved = JSON.parse(raw || "null") as { chatId?: unknown; expiresAt?: unknown } | null;
    return saved && typeof saved.expiresAt === "number" && saved.expiresAt > Date.now()
      ? commercialRecordId(saved.chatId) : null;
  } catch {
    return null;
  }
}

type ConversationChannelRecord = {
  id: string;
  channelId?: string;
  channel?: string;
  channelDisplayName?: string;
  channelPhoneNumber?: string;
  channelProvider?: string;
  channelScope?: string;
};

export function resolveInboxChannelIdentity(
  thread: ConversationChannelRecord | null,
  row: ConversationChannelRecord | null,
  configuredChannel: InboxConnectChannel | null,
) {
  if (!thread) return {};
  const summary = row?.id === thread.id && row.channelId === thread.channelId ? row : null;
  const connection = configuredChannel?.id === thread.channelId ? configuredChannel : null;
  return {
    channel: connection?.type || thread.channel || summary?.channel,
    label: connection?.displayName || summary?.channelDisplayName || thread.channelDisplayName,
    phone: connection?.phoneNumber || summary?.channelPhoneNumber || thread.channelPhoneNumber,
    provider: connection?.provider || summary?.channelProvider || thread.channelProvider,
    scope: connection?.channelScope || summary?.channelScope || thread.channelScope,
  };
}
