const OFFICIAL_PROVIDERS = new Set([
  "meta_whatsapp", "meta_cloud", "whatsapp_cloud", "whatsapp_cloud_api", "whatsapp_business_cloud_api",
]);

export function isWhatsAppCloudProvider(provider?: string | null) {
  return OFFICIAL_PROVIDERS.has((provider || "").trim().toLowerCase());
}

export function requiresWhatsAppTemplate(input: {
  channel?: string;
  provider?: string;
  lastInboundAt?: number | null;
  requiresTemplate?: boolean;
  now?: number;
}) {
  if ((input.channel || "whatsapp").trim().toLowerCase() !== "whatsapp") return false;
  if (!isWhatsAppCloudProvider(input.provider)) return false;
  if (input.requiresTemplate) return true;
  if (!input.lastInboundAt || !Number.isFinite(input.lastInboundAt)) return true;
  return (input.now ?? Date.now()) - input.lastInboundAt >= 24 * 60 * 60 * 1000;
}

export type WhatsAppReviewTemplate = {
  name: string;
  language: string;
  status: string;
  components: Array<{
    type: string;
    text?: string;
    format?: string;
    buttons?: Array<{ text?: string; url?: string; type?: string }>;
  }>;
};

export function parseWhatsAppTemplateParams(value: string) {
  return value.split(/\n|,/).map(item => item.trim()).filter(Boolean).slice(0, 20);
}

export function reviewWhatsAppTemplate(template: WhatsAppReviewTemplate | undefined, values: string[]) {
  const part = (kind: string) => template?.components.find(row => row.type.toUpperCase() === kind);
  const body = part("BODY")?.text || "";
  const header = part("HEADER");
  const buttons = part("BUTTONS")?.buttons || [];
  const placeholders = /\{\{\s*(\d+)\s*\}\}/g;
  const slots = Array.from(body.matchAll(placeholders), match => Number(match[1]));
  const count = Math.max(0, ...slots);
  const fields = Array.from({ length: Math.min(20, count) }, (_, index) => values[index] || "");
  const unsupported = Boolean(template && (!body || count > 20 || slots.includes(0) ||
    body.replace(placeholders, "").includes("{{") ||
    (header && ((header.format || "TEXT").toUpperCase() !== "TEXT" || header.text?.includes("{{"))) ||
    buttons.some(button => button.url?.includes("{{") || /CODE|OTP/i.test(button.type || ""))));
  const written = body.replace(placeholders, (_, slot: string) => fields[Number(slot) - 1]?.trim() || "[campo " + slot + "]");
  const preview = [header?.text, written, part("FOOTER")?.text, ...buttons.map(button => button.text)].filter(Boolean).join("\n");
  return { fields, unsupported, preview };
}
