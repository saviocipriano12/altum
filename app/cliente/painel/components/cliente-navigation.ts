import {
  BarChart3,
  Bot,
  CalendarDays,
  LayoutGrid,
  MessageCircle,
  MessageSquare,
  Package,
  Settings,
  TrendingUp,
  Users,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type { TenantModuleId } from "@/lib/tenant-entitlements";

export type ClienteSubTab = {
  href: string;
  label: string;
  capability?: string;
  module?: TenantModuleId;
  exact?: boolean;
};

export type ClienteNavItem = {
  id: string;
  href: string;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
  group: "operate" | "grow" | "intelligence" | "system";
  accent?: "default" | "whatsapp" | "ai";
  capability?: string;
  module?: TenantModuleId;
  matchPrefixes?: string[];
  subTabs?: ClienteSubTab[];
  tourKey?: string;
  sellerPersonalOnly?: boolean;
};

export const CLIENTE_NAV_GROUPS: Array<{
  id: ClienteNavItem["group"];
  label: string;
}> = [
  { id: "operate", label: "Operação" },
  { id: "grow", label: "Crescimento" },
  { id: "intelligence", label: "Inteligência" },
];

export const CLIENTE_PRIMARY_NAV: ClienteNavItem[] = [
  {
    id: "inicio",
    href: "/cliente/painel",
    label: "Início",
    icon: LayoutGrid,
    group: "operate",
    tourKey: "inicio",
  },
  {
    id: "conversas",
    href: "/cliente/painel/inbox",
    label: "Conversas",
    icon: MessageSquare,
    group: "operate",
    accent: "whatsapp",
    module: "inbox",
    tourKey: "conversas",
  },
  {
    id: "clientes",
    href: "/cliente/painel/crm",
    label: "Clientes & Oportunidades",
    shortLabel: "Clientes",
    icon: Users,
    group: "operate",
    module: "crm",
    tourKey: "clientes",
    matchPrefixes: [
      "/cliente/painel/crm",
      "/cliente/painel/pipeline",
      "/cliente/painel/comercial",
    ],
    subTabs: [
      { href: "/cliente/painel/comercial", label: "Propostas", capability: "manage_commercial" },
    ],
  },
  {
    id: "agenda",
    href: "/cliente/painel/agenda",
    label: "Agenda",
    icon: CalendarDays,
    group: "operate",
    module: "crm",
    tourKey: "agenda",
    matchPrefixes: [
      "/cliente/painel/agenda",
      "/cliente/painel/follow-ups",
      "/cliente/painel/reunioes-assistidas",
    ],
    subTabs: [
      { href: "/cliente/painel/agenda", label: "Compromissos", exact: true },
      { href: "/cliente/painel/follow-ups", label: "Retornos" },
      {
        href: "/cliente/painel/reunioes-assistidas",
        label: "Reuniões IA",
        module: "assisted_meetings",
      },
    ],
  },
  {
    id: "catalogo",
    href: "/cliente/painel/produtos-servicos",
    label: "Catálogo",
    icon: Package,
    group: "grow",
    module: "commerce",
    capability: "manage_ai",
    tourKey: "produtos",
    matchPrefixes: ["/cliente/painel/produtos-servicos"],
  },
  {
    id: "campanhas",
    href: "/cliente/painel/campanhas",
    label: "Campanhas",
    icon: TrendingUp,
    group: "grow",
    module: "marketing",
    tourKey: "campanhas",
    matchPrefixes: [
      "/cliente/painel/campanhas",
      "/cliente/painel/captacao",
      "/cliente/painel/disparos",
      "/cliente/painel/automacao-instagram",
    ],
    subTabs: [
      {
        href: "/cliente/painel/campanhas",
        label: "Tráfego",
        capability: "view_team_records",
      },
      {
        href: "/cliente/painel/captacao",
        label: "Captação",
        capability: "view_team_records",
      },
      {
        href: "/cliente/painel/disparos",
        label: "Disparos",
        capability: "manage_automations",
      },
      {
        href: "/cliente/painel/automacao-instagram",
        label: "Instagram",
        module: "social_automation",
        capability: "manage_automations",
      },
    ],
  },
  {
    id: "relatorios",
    href: "/cliente/painel/metricas",
    label: "Relatórios",
    icon: BarChart3,
    group: "grow",
    module: "reports",
    capability: "view_metrics",
    tourKey: "relatorios",
    matchPrefixes: ["/cliente/painel/metricas", "/cliente/painel/relatorios"],
    subTabs: [
      { href: "/cliente/painel/metricas", label: "Visão executiva", exact: true },
      { href: "/cliente/painel/relatorios", label: "Relatórios diários" },
    ],
  },
  {
    id: "assistente",
    href: "/cliente/painel/ia",
    label: "Assistente Cyprian",
    shortLabel: "IA",
    icon: Bot,
    group: "intelligence",
    accent: "ai",
    module: "ai",
    tourKey: "assistente",
    matchPrefixes: [
      "/cliente/painel/ia",
      "/cliente/painel/conhecimento",
      "/cliente/painel/handoffs",
      "/cliente/painel/automacoes",
      "/cliente/painel/perguntar-altum",
    ],
    subTabs: [
      { href: "/cliente/painel/ia", label: "Controle", capability: "manage_ai", exact: true },
      { href: "/cliente/painel/conhecimento", label: "Conhecimento", capability: "manage_ai" },
      { href: "/cliente/painel/handoffs", label: "Escaladas", capability: "manage_ai" },
      {
        href: "/cliente/painel/automacoes",
        label: "Automações",
        module: "automation",
        capability: "manage_automations",
      },
      {
        href: "/cliente/painel/perguntar-altum",
        label: "Perguntar à Cyprian",
        capability: "manage_ai",
      },
    ],
  },
  {
    id: "meu-whatsapp",
    href: "/cliente/painel/configuracoes/meu-whatsapp",
    label: "Meu WhatsApp",
    icon: MessageCircle,
    group: "operate",
    accent: "whatsapp",
    capability: "manage_personal_channel",
    sellerPersonalOnly: true,
    matchPrefixes: ["/cliente/painel/configuracoes/meu-whatsapp"],
  },
];

export const CLIENTE_SETTINGS_NAV: ClienteNavItem = {
  id: "configuracoes",
  href: "/cliente/painel/configuracoes",
  label: "Configurações",
  icon: Settings,
  group: "system",
  capability: "manage_settings",
  tourKey: "configuracoes",
  matchPrefixes: [
    "/cliente/painel/configuracoes",
    "/cliente/painel/assinatura",
    "/cliente/painel/onboarding",
    "/cliente/painel/go-live",
    "/cliente/painel/logs",
  ],
  subTabs: [
    { href: "/cliente/painel/configuracoes", label: "Geral", exact: true },
    { href: "/cliente/painel/configuracoes/empresa", label: "Empresa", capability: "manage_settings" },
    { href: "/cliente/painel/configuracoes/times", label: "Equipe", capability: "manage_users" },
    { href: "/cliente/painel/configuracoes/canais", label: "Canais", capability: "manage_channels" },
    { href: "/cliente/painel/configuracoes/integracoes", label: "Integrações", capability: "manage_channels" },
    { href: "/cliente/painel/configuracoes/faturamento", label: "Plano & Faturamento" },
    { href: "/cliente/painel/onboarding", label: "Implantação" },
    { href: "/cliente/painel/configuracoes/mcp", label: "MCP", capability: "manage_settings" },
  ],
};

export const CLIENTE_ACCOUNT_NAV: ClienteNavItem = {
  id: "conta",
  href: "/cliente/painel/conta",
  label: "Minha conta",
  icon: UserRound,
  group: "system",
};

export function isRouteMatch(pathname: string, href: string, exact = false) {
  if (href === "/cliente/painel" || exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function isNavItemActive(pathname: string, item: ClienteNavItem) {
  if (isRouteMatch(pathname, item.href, item.href === "/cliente/painel")) return true;
  if (item.matchPrefixes?.some((prefix) => isRouteMatch(pathname, prefix))) return true;
  return Boolean(item.subTabs?.some((tab) => isRouteMatch(pathname, tab.href, tab.exact)));
}

export function resolveActiveFamily(pathname: string): ClienteNavItem {
  if (isNavItemActive(pathname, CLIENTE_ACCOUNT_NAV)) return CLIENTE_ACCOUNT_NAV;
  if (
    pathname.startsWith("/cliente/painel/configuracoes/meu-whatsapp")
  ) {
    const personal = CLIENTE_PRIMARY_NAV.find((item) => item.id === "meu-whatsapp");
    if (personal) return personal;
  }
  if (isNavItemActive(pathname, CLIENTE_SETTINGS_NAV)) {
    return CLIENTE_SETTINGS_NAV;
  }
  return (
    CLIENTE_PRIMARY_NAV.find((item) => item.id !== "inicio" && isNavItemActive(pathname, item)) ||
    CLIENTE_PRIMARY_NAV[0]
  );
}
