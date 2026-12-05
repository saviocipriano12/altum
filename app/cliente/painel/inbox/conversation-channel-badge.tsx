import { FileText, Globe2, Megaphone } from "lucide-react";
import { BrandIcon } from "@/app/cliente/painel/components/ui";
import styles from "./conversation-channel-theme.module.css";

const NETWORKS = new Map([["whatsapp", "WhatsApp"], ["instagram", "Instagram"], ["messenger", "Messenger"]]);
const SOURCES = new Map([
  ["site_chat", { label: "Chat do site", icon: Globe2 }],
  ["site_form", { label: "Formulário do site", icon: FileText }],
  ["meta_ads", { label: "Meta Ads", icon: Megaphone }],
  ["google_ads", { label: "Google Ads", icon: Megaphone }],
]);

export function ConversationChannelBadge({ channel = "whatsapp", label }: { channel?: string; label?: string }) {
  const key = channel.trim().toLowerCase();
  const name = label || NETWORKS.get(key) || SOURCES.get(key)?.label || key.replaceAll("_", " ");
  return <span className={styles.channelBadge}>
    <ChannelGlyph channel={key} />
    <span className="truncate">{name}</span>
  </span>;
}

function ChannelGlyph({ channel }: { channel: string }) {
  const SourceIcon = SOURCES.get(channel)?.icon;
  if (SourceIcon) return <span className={styles.channelIcon} aria-hidden="true"><SourceIcon /></span>;
  if (!NETWORKS.has(channel)) return null;
  return <span aria-hidden="true"><BrandIcon id={channel} className={styles.channelIcon} /></span>;
}

export function ConversationChannelMark({ channel = "whatsapp" }: { channel?: string }) {
  const key = channel.trim().toLowerCase();
  const label = NETWORKS.get(key) || SOURCES.get(key)?.label;
  if (!label) return null;
  return <span className={styles.avatarMark} role="img" aria-label={label} title={label}>
    <ChannelGlyph channel={key} />
  </span>;
}
