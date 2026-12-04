export const channelTypes = ["whatsapp", "instagram", "messenger", "meta_ads", "google_ads"] as const;
export type ChannelType = (typeof channelTypes)[number];
export type DirectoryChannel = {
  id?: string;
  type?: string;
  status?: string;
  connectionStatus?: string;
  serverReady?: boolean;
  inboundReady?: boolean;
  outboundReady?: boolean;
  routingReady?: boolean;
  syncReady?: boolean;
  distributionEnabled?: boolean;
  channelScope?: string;
  source?: string;
};

export function channelType(value?: string | null): ChannelType | null {
  return channelTypes.find(type => type === value) ?? null;
}

export function isMessagingChannel(type?: string) {
  return type === "whatsapp" || type === "instagram" || type === "messenger" ||
    type === "site_chat" || type === "site_form";
}

export function channelInDirectory<T extends DirectoryChannel>(accounts: T[], id: string): T | null {
  return id ? accounts.find(account => account.id === id) ?? null : null;
}

export function channelCondition(channel: DirectoryChannel): { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" } {
  const { status, connectionStatus = "", type } = channel;
  if (status === "inactive" || connectionStatus === "revoked") return { label: "Desconectado", tone: "neutral" };
  if (status === "error" || connectionStatus === "error") return { label: "Conexão com erro", tone: "danger" };
  if (["degraded", "reauth_required", "disconnected", "offline"].includes(connectionStatus)) {
    return { label: "Reconexão necessária", tone: "warning" };
  }
  if (connectionStatus === "qr_required") return { label: "Aguardando pareamento", tone: "warning" };
  if (["auth_pending", "connecting"].includes(connectionStatus)) return { label: "Aguardando autorização", tone: "info" };
  if (status !== "active") return { label: "Configuração pendente", tone: "neutral" };
  if (channel.serverReady === false) return { label: "Configuração pendente", tone: "warning" };
  if (connectionStatus === "webhook_pending") return { label: "Aguardando eventos", tone: "warning" };
  if (connectionStatus === "syncing") return { label: "Sincronizando", tone: "info" };
  if (!["ready", "connected"].includes(connectionStatus)) return { label: "Conexão a confirmar", tone: "warning" };

  if (type === "site_form") return channel.inboundReady === true
    ? { label: "Pronto para captar", tone: "success" }
    : { label: "Conexão parcial", tone: "warning" };

  if (isMessagingChannel(type)) {
    if (channel.inboundReady !== true || channel.outboundReady !== true) {
      return { label: "Conexão parcial", tone: "warning" };
    }
    if (channel.channelScope === "personal") return { label: "Pronto para atender", tone: "success" };
    if (channel.distributionEnabled === false) return { label: "Distribuição pausada", tone: "warning" };
    if (channel.routingReady !== true) return { label: "Conexão parcial", tone: "warning" };
    return { label: "Pronto para atender", tone: "success" };
  }
  if (type === "meta_ads" || type === "google_ads") {
    return channel.syncReady === true
      ? { label: "Pronto para sincronizar", tone: "success" }
      : { label: "Sincronização pendente", tone: "warning" };
  }
  return { label: "Conectado", tone: "success" };
}
