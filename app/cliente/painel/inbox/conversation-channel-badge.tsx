import { FileText, Globe2, Megaphone, MessageCircle } from "lucide-react";
import { BrandIcon } from "@/app/cliente/painel/components/ui";
import styles from "./conversation-channel-theme.module.css";

const NETWORKS = new Map([["whatsapp", "WhatsApp"], ["instagram", "Instagram"], ["messenger", "Messenger"]]);
const SOURCES = new Map([
  ["site_chat", { label: "Chat do site", icon: Globe2 }],
  ["site_form", { label: "Formulário do site", icon: FileText }],
  ["meta_ads", { label: "Meta Ads", icon: Megaphone }],
  ["google_ads", { label: "Google Ads", icon: Megaphone }],
]);

type ChannelIdentity = { channel?: string; label?: string; phone?: string };

export function formatChannelLabel(channel?: string) {
  const key = channel?.trim().toLowerCase() || "";
  return NETWORKS.get(key) || SOURCES.get(key)?.label || key.replaceAll("_", " ") || "Origem indisponível";
}

export function formatChannelAccount({ channel, label, phone }: ChannelIdentity) {
  const alias = label?.trim();
  const aliasIsPhone = Boolean(alias && /^\+?[\d ().-]{6,}$/.test(alias));
  const digits = (phone || (aliasIsPhone ? alias : undefined))?.replace(/\D/g, "") || "";
  const name = alias && !aliasIsPhone && alias.toLowerCase() !== formatChannelLabel(channel).toLowerCase() ? alias : "";
  const ending = digits.length > 4 && name.replace(/\D/g, "") !== digits ? "•• " + digits.slice(-4) : "";
  return [name, ending].filter(Boolean).join(" · ");
}

function ChannelGlyph({ channel }: { channel: string }) {
  if (NETWORKS.has(channel)) return <span aria-hidden="true"><BrandIcon id={channel} monochrome className={styles.channelIcon} /></span>;
  const Icon = SOURCES.get(channel)?.icon || MessageCircle;
  return <span className={styles.channelIcon} aria-hidden="true"><Icon /></span>;
}

function describeChannel(identity: ChannelIdentity) {
  const key = identity.channel?.trim().toLowerCase() || "";
  const source = formatChannelLabel(key);
  const account = formatChannelAccount(identity);
  return { key, name: [source, account].filter(Boolean).join(" · ") };
}

export function ConversationChannelBadge(identity: ChannelIdentity) {
  const { key, name } = describeChannel(identity);
  return <span className={styles.channelBadge} title={name}>
    <ChannelGlyph channel={key} />
    <span className="truncate">{name}</span>
  </span>;
}

export function ConversationChannelMark(identity: ChannelIdentity) {
  const { key, name } = describeChannel(identity);
  return <span className={styles.avatarMark} role="img" aria-label={name} title={name}>
    <ChannelGlyph channel={key} />
  </span>;
}
