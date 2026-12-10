export type WhatsAppCampaignPermission = {
  status: "no_phone" | "unrecorded" | "allowed" | "blocked";
  phone: string;
  manualRefusalId?: string;
};

export const WHATSAPP_PERMISSION_SOURCES = [
  { id: "whatsapp", label: "Conversa no WhatsApp" },
  { id: "form", label: "Formulário" },
  { id: "other", label: "Outro canal" },
] as const;
