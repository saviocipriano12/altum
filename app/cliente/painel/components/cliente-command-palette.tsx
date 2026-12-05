"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import {
  BarChart3,
  Bot,
  CalendarDays,
  CreditCard,
  Instagram,
  LayoutGrid,
  ListTodo,
  LogOut,
  Megaphone,
  MessageSquare,
  MoonStar,
  Package,
  Plug,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SunMedium,
  Target,
  Trash2,
  TrendingUp,
  Video,
} from "lucide-react";
import { signOut } from "firebase/auth";
import { auth } from "@/firebaseConfig";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import { canOpenClientSettings, CLIENT_SETTINGS_INDEX, clientSettingsHref } from "@/lib/client-settings-index";
import type { TenantModuleId } from "@/lib/tenant-entitlements";
import { BUSINESS_ASK_CAPABILITIES, BUSINESS_ASK_PATH } from "@/lib/client-business-chat";

type NavItem = {
  key: string;
  label: string;
  href: string;
  icon: React.ReactNode;
  capability?: string;
  anyCapability?: readonly string[];
  module?: TenantModuleId;
};

const NAV_ITEMS: NavItem[] = [
  { key: "conta", label: "Minha conta · Perfil e preferências", href: "/cliente/painel/conta", icon: <Settings className="h-4 w-4" /> },
  { key: "inicio", label: "Início", href: "/cliente/painel", icon: <LayoutGrid className="h-4 w-4" /> },
  { key: "conversas", label: "Conversas", href: "/cliente/painel/inbox", icon: <MessageSquare className="h-4 w-4" />, module: "inbox" },
  { key: "clientes", label: "Clientes & Oportunidades", href: "/cliente/painel/crm", icon: <Target className="h-4 w-4" />, module: "crm" },
  {
    key: "comercial",
    label: "Clientes & Negócios · Propostas",
    href: "/cliente/painel/comercial",
    icon: <ListTodo className="h-4 w-4" />,
    capability: "manage_commercial",
    module: "crm",
  },
  { key: "agenda", label: "Agenda · Compromissos", href: "/cliente/painel/agenda", icon: <CalendarDays className="h-4 w-4" />, module: "crm" },
  { key: "retornos", label: "Agenda · Retornos", href: "/cliente/painel/follow-ups", icon: <CalendarDays className="h-4 w-4" />, module: "crm" },
  { key: "reunioes_ia", label: "Agenda · Reuniões IA", href: "/cliente/painel/reunioes-assistidas", icon: <Video className="h-4 w-4" />, module: "assisted_meetings" },
  {
    key: "produtos_servicos",
    label: "Catálogo de Produtos & Serviços",
    href: "/cliente/painel/produtos-servicos",
    icon: <Package className="h-4 w-4" />,
    capability: "manage_ai",
    module: "commerce",
  },
  { key: "campanhas", label: "Campanhas · Tráfego", href: "/cliente/painel/campanhas", icon: <TrendingUp className="h-4 w-4" />, module: "marketing", capability: "view_team_records" },
  { key: "captacao", label: "Campanhas · Captação", href: "/cliente/painel/captacao", icon: <Megaphone className="h-4 w-4" />, module: "marketing" },
  {
    key: "disparos",
    label: "Campanhas · Disparos WhatsApp",
    href: "/cliente/painel/disparos",
    icon: <Send className="h-4 w-4" />,
    capability: "manage_automations",
    module: "marketing",
  },
  {
    key: "automacao_instagram",
    label: "Campanhas · Automação Instagram",
    href: "/cliente/painel/automacao-instagram",
    icon: <Instagram className="h-4 w-4" />,
    capability: "manage_automations",
    module: "social_automation",
  },
  { key: "relatorios", label: "Relatórios", href: "/cliente/painel/metricas", icon: <BarChart3 className="h-4 w-4" />, module: "reports", capability: "view_metrics" },
  {
    key: "perguntar_altum",
    label: "Perguntar à Cyprian",
    href: BUSINESS_ASK_PATH,
    icon: <Sparkles className="h-4 w-4" />,
    anyCapability: BUSINESS_ASK_CAPABILITIES,
    module: "ai",
  },
  { key: "assistente", label: "Assistente Cyprian · Controle", href: "/cliente/painel/ia", icon: <Bot className="h-4 w-4" />, capability: "manage_ai", module: "ai" },
  {
    key: "conhecimento",
    label: "Assistente Cyprian · Base de Conhecimento",
    href: "/cliente/painel/conhecimento",
    icon: <Bot className="h-4 w-4" />,
    capability: "manage_ai",
    module: "ai",
  },
  {
    key: "configuracoes",
    label: "Configurações",
    href: CLIENT_SETTINGS_INDEX,
    icon: <Settings className="h-4 w-4" />,
  },
  {
    key: "integracoes",
    label: "Configurações · Integrações",
    href: "/cliente/painel/configuracoes/integracoes",
    icon: <Plug className="h-4 w-4" />,
    capability: "manage_channels",
  },
  {
    key: "faturamento",
    label: "Configurações · Plano & Faturamento",
    href: "/cliente/painel/configuracoes/faturamento",
    icon: <CreditCard className="h-4 w-4" />,
  },
  {
    key: "lixeira",
    label: "Configurações · Lixeira",
    href: "/cliente/painel/configuracoes/lixeira",
    icon: <Trash2 className="h-4 w-4" />,
    capability: "manage_settings",
  },
];

export function ClienteCommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const router = useRouter();
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canManageBilling = tenant?.tenantRole === "client_owner" || tenant?.tenantRole === "client_admin";
  const { theme, toggleTheme, density, toggleDensity } = useClienteShell();

  const items = useMemo(
    () =>
      NAV_ITEMS.filter(
        (item) =>
          (item.key !== "configuracoes" || canOpenClientSettings(hasCapability)) &&
          (item.key !== "faturamento" || canManageBilling) &&
          (!item.capability || hasCapability(item.capability)) &&
          (!item.anyCapability || item.anyCapability.some(hasCapability)) &&
          (!item.module || hasModule(item.module))
      ),
    [canManageBilling, hasCapability, hasModule]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
        return;
      }
      if (event.key === "Escape") setOpen(false);
    };

    const onOpenCommand = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("altum:cliente-command-open", onOpenCommand);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("altum:cliente-command-open", onOpenCommand);
    };
  }, []);

  const closePalette = () => {
    setOpen(false);
    setQuery("");
  };

  const go = (href: string) => {
    closePalette();
    router.push(href === CLIENT_SETTINGS_INDEX ? clientSettingsHref(tenant?.tenantId) : href);
  };

  const performSignOut = async () => {
    await signOut(auth);
    closePalette();
    router.push("/cliente/login");
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-950/40 backdrop-blur-[2px]"
      onClick={closePalette}
    >
      <div
        className="mx-auto mt-[12vh] w-full max-w-xl px-4"
        onClick={(event) => event.stopPropagation()}
      >
        <Command className="overflow-hidden rounded-[12px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-hard)]">
          <div className="flex items-center gap-2.5 border-b border-[var(--cliente-border)] px-3.5 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-[var(--cliente-text-soft)]" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Ir para seção ou executar ação..."
              className="h-7 w-full bg-transparent text-[13.5px] text-[var(--cliente-text)] outline-none placeholder:text-[var(--cliente-text-soft)]"
            />
            <kbd className="rounded-[5px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--cliente-text-soft)]">
              ESC
            </kbd>
          </div>

          <Command.List className="client-scrollbar max-h-[54vh] overflow-y-auto p-1.5">
            <Command.Empty className="px-3 py-6 text-center text-xs text-[var(--cliente-text-soft)]">
              Nenhum comando encontrado.
            </Command.Empty>

            <Command.Group
              heading="Ir para"
              className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-[var(--cliente-text-soft)]"
            >
              {items.map((item) => (
                <PaletteItem
                  key={item.key}
                  icon={item.icon}
                  label={item.label}
                  hint={item.href.replace("/cliente/painel", "") || "/"}
                  onSelect={() => go(item.href)}
                />
              ))}
            </Command.Group>

            <Command.Separator className="my-1.5 h-px bg-[var(--cliente-border-subtle)]" />

            <Command.Group
              heading="Preferências"
              className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-[var(--cliente-text-soft)]"
            >
              <PaletteItem
                icon={theme === "dark" ? <SunMedium className="h-4 w-4" /> : <MoonStar className="h-4 w-4" />}
                label={theme === "dark" ? "Alternar para modo claro" : "Alternar para modo escuro"}
                hint="Tema"
                onSelect={() => {
                  toggleTheme();
                  closePalette();
                }}
              />
              <PaletteItem
                icon={<SlidersHorizontal className="h-4 w-4" />}
                label={density === "compact" ? "Usar densidade padrão" : "Usar densidade compacta"}
                hint="Layout"
                onSelect={() => {
                  toggleDensity();
                  closePalette();
                }}
              />
              <PaletteItem
                icon={<LogOut className="h-4 w-4" />}
                label="Encerrar sessão"
                hint="Conta"
                onSelect={() => {
                  void performSignOut();
                }}
              />
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}

function PaletteItem({
  icon,
  label,
  hint,
  onSelect,
}: {
  icon: React.ReactNode;
  label: string;
  hint: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex cursor-pointer items-center justify-between rounded-[7px] px-2.5 py-2 text-[13px] text-[var(--cliente-text-muted)] data-[selected=true]:bg-[var(--cliente-surface-hover)] data-[selected=true]:text-[var(--cliente-text)]"
    >
      <span className="inline-flex items-center gap-2.5">
        <span className="text-[var(--cliente-text-soft)]">{icon}</span>
        <span className="font-medium">{label}</span>
      </span>
      <span className="text-[11px] text-[var(--cliente-text-soft)]">{hint}</span>
    </Command.Item>
  );
}
