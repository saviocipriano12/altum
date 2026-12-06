import type { InboxAssignmentReason, TenantOperator } from "@/lib/inbox-routing-policy";

export const ROUTING_CHANNELS = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  messenger: "Messenger",
  site_chat: "Chat do site",
} as const;

export const ROUTING_SCENARIOS = {
  current: "Equipe e horário atuais",
  offline: "Todos fora de serviço",
  at_capacity: "Limites cadastrados atingidos",
  outside_hours: "Fora do horário",
} as const;

export type RoutingChannel = keyof typeof ROUTING_CHANNELS;
export type RoutingScenario = keyof typeof ROUTING_SCENARIOS;

export type RoutingDraft = {
  assignmentMode: "manual" | "round_robin" | "least_loaded";
  autoAssignOnInbound: boolean;
  prioritizeHighPriority: boolean;
  preferOnlineAgents: boolean;
  strictChannelRouting: boolean;
  fallbackToAnyAgent: boolean;
  businessHoursOnly: boolean;
  defaultTeam: string;
};

export type RoutingPreview = {
  result: { operator: string; team: string; open: number; reserved: number; limit: number | null } | null;
  reason: InboxAssignmentReason | null;
  team: Array<{ name: string; availability: TenantOperator["availability"]; open: number; reserved: number; limit: number | null }>;
};
