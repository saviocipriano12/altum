import { normalizeOptOutText, type SocialCommentRule, type TenantSocialAutomationConfig } from "@/lib/server/social/config";

export type { SocialCommentRule, TenantSocialAutomationConfig };

export type SocialChannel = {
  id: string;
  type: string;
  status?: string;
  displayName?: string;
  connectionStatus?: string;
  inboundReady?: boolean;
  outboundReady?: boolean;
  externalAccountId?: string;
  pageId?: string;
};

export type SocialLog = {
  id: string;
  status?: string;
  eventType?: string;
  channelType?: string;
  actorName?: string;
  text?: string;
  responseText?: string;
  automationRuleName?: string;
  acceptedReply?: { mode?: string };
  chatId?: string;
  updatedAt?: unknown;
};

export type SocialPolicyPayload = {
  config?: TenantSocialAutomationConfig;
  channels?: SocialChannel[];
  logs?: SocialLog[];
};

export type RuleOverlap = { first: SocialCommentRule; later: SocialCommentRule; fullyCovered: boolean };
type PolicyPatch = Partial<TenantSocialAutomationConfig>;

export function overlappingCommentRules(rules: SocialCommentRule[]) {
  const enabled = rules.filter(rule => rule.enabled);
  const overlaps: RuleOverlap[] = [];
  for (const [index, first] of enabled.entries()) {
    const firstWords = first.keywords.map(normalizeOptOutText).filter(Boolean);
    for (const later of enabled.slice(index + 1)) {
      const firstAccount = first.instagramAccount;
      const laterAccount = later.instagramAccount;
      const sameAccount = firstAccount?.channelId === laterAccount?.channelId &&
        firstAccount?.accountId === laterAccount?.accountId;
      if (firstAccount && laterAccount && !sameAccount) continue;
      if (first.mediaIds.length && later.mediaIds.length && !later.mediaIds.some(id => first.mediaIds.includes(id))) continue;
      const coversPosts = !first.mediaIds.length || (later.mediaIds.length > 0 && later.mediaIds.every(id => first.mediaIds.includes(id)));
      const laterWords = later.keywords.map(normalizeOptOutText).filter(Boolean);
      const coversText = !first.keywords.length ||
        (laterWords.length > 0 && laterWords.every(word => firstWords.some(earlier => word.includes(earlier))));
      overlaps.push({ first, later, fullyCovered: (!firstAccount || sameAccount) && coversPosts && coversText });
    }
  }
  return overlaps;
}

export function ambiguousCommentRules(rules: SocialCommentRule[]) {
  const occurrences = new Map<string, number>();
  for (const rule of rules) occurrences.set(rule.id, (occurrences.get(rule.id) || 0) + 1);
  return rules.some(rule => rule.enabled && (occurrences.get(rule.id) || 0) > 1);
}

export function needsCommentPriorityReview(previous: TenantSocialAutomationConfig, next: TenantSocialAutomationConfig) {
  if (!next.enabled) return false;
  const enabledIds = new Set(previous.commentRules.filter(rule => rule.enabled).map(rule => rule.id));
  const activatingRules = next.commentRules.some(rule => rule.enabled && !enabledIds.has(rule.id));
  return !previous.enabled || activatingRules || (!previous.commentAutoReply && next.commentAutoReply);
}

export function newCommentOverlaps(previous: TenantSocialAutomationConfig, next: TenantSocialAutomationConfig) {
  if (!needsCommentPriorityReview(previous, next)) return [];
  const overlaps = overlappingCommentRules(next.commentRules);
  if (!previous.enabled) return overlaps;
  const enabledIds = new Set(previous.commentRules.filter(rule => rule.enabled).map(rule => rule.id));
  return overlaps.filter(({ first, later }) => !enabledIds.has(first.id) || !enabledIds.has(later.id));
}

export function mergeSocialPolicyEdits(baseline: TenantSocialAutomationConfig, latest: TenantSocialAutomationConfig, patch: PolicyPatch) {
  const keys = Object.keys(patch) as Array<keyof TenantSocialAutomationConfig>;
  const changed = keys.filter(key => JSON.stringify(patch[key]) !== JSON.stringify(baseline[key]));
  if (changed.some(key => JSON.stringify(latest[key]) !== JSON.stringify(baseline[key]))) return null;
  return Object.assign({}, latest, Object.fromEntries(changed.map(key => [key, patch[key]])));
}

export function canUseSocialChannel(channel: SocialChannel) {
  return channel.status === "active" && ["ready", "connected"].includes(channel.connectionStatus || "") &&
    channel.inboundReady === true && channel.outboundReady === true;
}

export function socialEventLabel(event?: string) {
  if (event === "comment") return "Comentário";
  if (event === "dm") return "Mensagem privada recebida";
  if (event === "new_follower") return "Novo seguidor";
  return "Interação social";
}

export function socialDeliveryLabel(log: SocialLog) {
  if (log.acceptedReply?.mode === "public_comment") return "Resposta pública";
  if (log.acceptedReply?.mode === "private_comment") return "Resposta privada ao comentário";
  if (log.responseText && log.eventType === "dm") return "Resposta na conversa privada";
  return "";
}

const LOG_STATES: Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" }> = {
  sent: { label: "Envio confirmado", tone: "success" },
  failed: { label: "Falha no processamento", tone: "danger" },
  queued: { label: "Resposta na fila", tone: "info" },
  pending_confirmation: { label: "Aguardando confirmação", tone: "info" },
  ignored_disabled: { label: "Regra desligada", tone: "neutral" },
  ignored_inactive_hours: { label: "Fora do horário", tone: "warning" },
  ignored_opt_out: { label: "Pessoa pediu para parar", tone: "warning" },
  ignored_loop: { label: "Interação da própria conta", tone: "neutral" },
  ignored_duplicate: { label: "Interação já registrada", tone: "neutral" },
};

export function socialLogState(log: SocialLog) {
  if (log.status === "processed") return log.eventType === "dm"
    ? { label: "Encaminhada à IA", tone: "info" as const }
    : { label: "Registrado sem resposta", tone: "neutral" as const };
  return LOG_STATES[log.status || ""] || { label: "Situação a confirmar", tone: "neutral" as const };
}

export function socialLogDate(value: unknown) {
  let date: Date | undefined;
  if (typeof value === "string" && value) date = new Date(value);
  if (value && typeof value === "object") {
    const timestamp = value as { _seconds?: number; seconds?: number };
    const seconds = timestamp._seconds ?? timestamp.seconds;
    if (typeof seconds === "number") date = new Date(seconds * 1000);
  }
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "Horário indisponível";
}
