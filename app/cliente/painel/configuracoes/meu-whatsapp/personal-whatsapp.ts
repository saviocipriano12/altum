import { normalizePhone } from "@/app/lib/server/phone";
import { channelCondition, type DirectoryChannel } from "../canais/channel-directory";

export type PersonalChannel = DirectoryChannel & {
  id: string;
  provider?: string;
  displayName?: string;
  phoneNumber?: string;
  ownerUserId?: string;
  lastSyncAt?: string | null;
  metadata?: { sessionId?: string; instanceId?: string; connectionId?: string; deviceId?: string; evolutionManaged?: string };
};

export function assignedWhatsApps(items: PersonalChannel[], userId: string) {
  return items.filter(item =>
    item.id && item.type === "whatsapp" && item.channelScope === "personal" && item.ownerUserId === userId);
}

export function isWorkQrProvider(channel: PersonalChannel) {
  return channel.provider === "evolution" || channel.provider === "evolution_api";
}

export function workSessionId(channel: PersonalChannel) {
  const metadata = channel.metadata;
  return metadata?.sessionId || metadata?.instanceId || metadata?.connectionId || metadata?.deviceId || channel.id;
}

export function workWhatsAppCondition(channel: PersonalChannel) {
  const condition = channelCondition(channel);
  if (isWorkQrProvider(channel) && channel.status === "active" && channel.connectionStatus === "auth_pending") {
    return { label: "Aguardando pareamento", tone: "warning" as const };
  }
  if (condition.tone === "success" && isWorkQrProvider(channel) && !channel.lastSyncAt) {
    return { label: "Conexão a confirmar", tone: "warning" as const };
  }
  return condition;
}

export function workWhatsAppNumber(value: string) {
  const entered = value.trim();
  const digits = normalizePhone(entered);
  const normalized = !entered.startsWith("+") && [10, 11].includes(digits.length) ? "55" + digits : digits;
  return /^\+?[\d\s().-]+$/.test(entered) && /^\d{8,15}$/.test(normalized) ? normalized : "";
}

export function numberHasAnotherChannel(items: PersonalChannel[], digits: string, ownId?: string) {
  return Boolean(digits) && items.some(item =>
    item.type === "whatsapp" && item.id !== ownId && workWhatsAppNumber(item.phoneNumber || "") === digits);
}
