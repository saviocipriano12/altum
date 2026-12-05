import { normalizePersonalName } from "./client-personal-profile";

export const SUPPORT_MESSAGE_LIMIT = 600;
export const CLIENT_SUPPORT_PATH = "/cliente/painel/suporte";
export const SUPPORT_TOPICS = ["profile", "access", "channels", "billing", "notifications", "unknown"] as const;
export type SupportTopic = typeof SUPPORT_TOPICS[number];
export type SupportDestination = "profile" | "access" | "channels" | "personal_channel" | "billing" | "notifications";
export type SupportChannel = "whatsapp" | "instagram" | "messenger";
export type SupportReply = {
  text: string;
  topic: SupportTopic;
  destination?: SupportDestination;
  action?: { kind: "rename_profile"; name: string } | { kind: "check_channels"; personal: boolean; channel?: SupportChannel };
};

export function isSupportTopic(value: unknown): value is SupportTopic {
  return SUPPORT_TOPICS.some((topic) => topic === value);
}

function normalText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function requestedSupportName(message: string) {
  // A question, a quoted example, or a model response cannot rename a profile.
  const value = message.match(/^(?:(?:por favor,?\s+)?(?:mude|altere|troque|corrija|atualize)|pode\s+(?:mudar|alterar|trocar|corrigir|atualizar))\s+(?:o\s+)?(?:meu\s+nome(?:\s+de\s+exibiç[aã]o)?|nome\s+do\s+meu\s+perfil)\s+(?:para|por)\s+(.+)$/iu)?.[1];
  if (!value) return null;
  const name = normalizePersonalName(value.replace(/(?:,?\s+por favor)?[.!?]?$/iu, ""));
  return name && /^[\p{L}\p{M}'’ -]+$/u.test(name) &&
    !/\b(?:e|também)\s+(?:meu|minha|altere|mude|troque|atualize|corrija)\b/iu.test(name) ? name : null;
}

export function supportChannelRequested(message: string) {
  return normalText(message).match(/\b(whatsapp|instagram|messenger)\b/)?.[1] as SupportChannel | undefined;
}

export function detectSupportTopic(message: string): SupportTopic {
  const text = normalText(message);
  if (/\b(notificac\w*|alertas?|avisos?|push)\b/.test(text)) return "notifications";
  if (/\b(faturamento|assinatura|cartao|faturas?|cobranc\w*|pagamento)\b/.test(text)) return "billing";
  if (/\b(whatsapp|instagram|messenger|canais|canal|parear|conectar|reconectar|qr code)\b/.test(text)) return "channels";
  if (/\b(senha|login|email|e-mail|acesso|confirmar email)\b/.test(text)) return "access";
  if (/\b(nome|foto de perfil|avatar|perfil pessoal)\b/.test(text)) return "profile";
  return "unknown";
}

export function redactSupportText(value: string) {
  return value
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[e-mail]")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/\b(?:senha|password|token|api[ _-]?key|código|codigo)\s*(?::|=|é)\s*\S+/gi, "[dado de acesso]")
    .replace(/\b\d{5,}\b/g, "[número]");
}
