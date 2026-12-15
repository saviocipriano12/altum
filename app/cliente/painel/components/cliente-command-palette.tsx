"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import {
  BarChart3,
  Bot,
  CalendarDays,
  CreditCard,
  BookOpen,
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
import { canOpenClientSettings, CLIENT_SETTINGS_INDEX, matchesSettingsSearch } from "@/lib/client-settings-index";
import { authedFetch } from "@/app/lib/authed-fetch";
import { panelSearchGroups, panelSearchHref, type PanelSearchResponse } from "@/lib/client-panel-search";
import { fetchInboxJson } from "@/lib/inbox-request";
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
  keywords?: string;
};

const NAV_ITEMS: NavItem[] = [
  { key: "conta", label: "Minha conta", href: "/cliente/painel/conta", icon: <Settings className="h-4 w-4" />, keywords: "perfil preferências foto nome" },
  { key: "acesso", label: "Minha conta · Acesso", href: "/cliente/painel/conta?secao=acesso", icon: <Settings className="h-4 w-4" />, keywords: "e-mail email senha segurança" },
  { key: "inicio", label: "Início", href: "/cliente/painel", icon: <LayoutGrid className="h-4 w-4" /> },
  { key: "conversas", label: "Conversas", href: "/cliente/painel/inbox", icon: <MessageSquare className="h-4 w-4" />, module: "inbox" },
  { key: "clientes", label: "Clientes & Oportunidades", href: "/cliente/painel/crm", icon: <Target className="h-4 w-4" />, module: "crm" },
  { key: "funil", label: "Funil de oportunidades", href: "/cliente/painel/crm?view=pipeline", icon: <TrendingUp className="h-4 w-4" />, module: "crm" },
  {
    key: "comercial",
    label: "Propostas e cobranças",
    href: "/cliente/painel/comercial",
    icon: <ListTodo className="h-4 w-4" />,
    capability: "manage_commercial",
    module: "crm",
    keywords: "financeiro orçamento pagamento",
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
  { key: "escaladas", label: "Pedidos de atendimento", href: "/cliente/painel/handoffs", icon: <Bot className="h-4 w-4" />, capability: "respond_inbox", module: "ai" },
  { key: "automacoes", label: "Automações", href: "/cliente/painel/automacoes", icon: <SlidersHorizontal className="h-4 w-4" />, capability: "manage_automations", module: "automation" },
  { key: "guias", label: "Guias de uso", href: "/cliente/painel/guias", icon: <BookOpen className="h-4 w-4" />, keywords: "tutorial ajuda como usar passo a passo" },
  { key: "onboarding", label: "Preparar empresa", href: "/cliente/painel/onboarding", icon: <ListTodo className="h-4 w-4" />, capability: "manage_settings" },
  { key: "go_live", label: "Implantação", href: "/cliente/painel/go-live", icon: <ListTodo className="h-4 w-4" />, capability: "manage_settings", keywords: "ativação prontidão validação checklist" },
  { key: "logs", label: "Diagnósticos da operação", href: "/cliente/painel/logs", icon: <SlidersHorizontal className="h-4 w-4" />, anyCapability: ["manage_ai", "manage_automations"] },
  { key: "canais", label: "Canais de atendimento", href: `${CLIENT_SETTINGS_INDEX}/canais`, icon: <MessageSquare className="h-4 w-4" />, capability: "manage_channels", keywords: "conectar whatsapp instagram messenger" },
  { key: "equipe", label: "Equipe e usuários", href: `${CLIENT_SETTINGS_INDEX}/usuarios`, icon: <Settings className="h-4 w-4" />, capability: "manage_users", keywords: "permissões convidar pessoas" },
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
    keywords: "plano cartão assinatura mensalidade cobrança pagamento nota fiscal",
  },
  {
    key: "lixeira",
    label: "Configurações · Lixeira",
    href: "/cliente/painel/configuracoes/lixeira",
    icon: <Trash2 className="h-4 w-4" />,
    capability: "manage_settings",
  },
];

const groupStyle = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--cliente-text-soft)]";

export function ClienteCommandPalette({ onClose }: { onClose: (reason?: "navigation") => void }) {
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{ key: string; data?: PanelSearchResponse; failed?: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const { theme, toggleTheme, density, toggleDensity } = useClienteShell();
  const tenantId = tenant?.tenantId;
  const canManageBilling = tenant?.tenantRole === "client_owner" || tenant?.tenantRole === "client_admin";
  const phrase = query.trim();
  const requestKey = JSON.stringify([tenantId, phrase, retry]);
  const willSearch = Boolean(tenantId) && phrase.length >= 2;
  const current = willSearch && response?.key === requestKey ? response : undefined;
  const recordGroups = useMemo(() => panelSearchGroups(current?.data ?? null, hasCapability("manage_channels")), [current?.data, hasCapability]);

  useEffect(() => {
    if (!willSearch || !tenantId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: phrase });
        const { response: result, payload: data } = await fetchInboxJson<PanelSearchResponse>(signal =>
          authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/search?${params}`, {
            signal: AbortSignal.any([controller.signal, signal]), cache: "no-store",
          }), 15_000);
        if (!result.ok) throw new Error("Falha na busca");
        if (data.tenantId !== tenantId) throw new Error("Resposta de outra empresa");
        if (!controller.signal.aborted) setResponse({ key: requestKey, data });
      } catch {
        if (!controller.signal.aborted) setResponse({ key: requestKey, failed: true });
      }
    }, 360);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [phrase, requestKey, tenantId, willSearch]);

  useEffect(() => { input.current?.focus(); }, []);

  function go(href: string) {
    const path = tenantId && panelSearchHref(href, tenantId);
    if (!path) return;
    onClose("navigation");
    router.push(path);
  }

  async function performSignOut() {
    await signOut(auth);
    onClose();
    router.push("/cliente/login");
  }

  const matches = (label: string, keywords = "") => matchesSettingsSearch(query, `${label} ${keywords}`);
  const navItems = NAV_ITEMS.filter(item =>
    (item.key !== "configuracoes" || canOpenClientSettings(hasCapability)) &&
    (item.key !== "faturamento" || canManageBilling) &&
    (!item.capability || hasCapability(item.capability)) &&
    (!item.anyCapability || item.anyCapability.some(hasCapability)) &&
    (!item.module || hasModule(item.module)) &&
    matches(item.label, item.keywords)
  );
  const preferences = [
    { id: "tema", label: theme === "dark" ? "Alternar para modo claro" : "Alternar para modo escuro", hint: "Tema", icon: theme === "dark" ? <SunMedium size={16} /> : <MoonStar size={16} />, action: () => { toggleTheme(); onClose(); } },
    { id: "densidade", label: density === "compact" ? "Usar densidade padrão" : "Usar densidade compacta", hint: "Layout", icon: <SlidersHorizontal size={16} />, action: () => { toggleDensity(); onClose(); } },
    { id: "sair", label: "Encerrar sessão", hint: "Conta", icon: <LogOut size={16} />, action: () => void performSignOut() },
  ].filter(item => matches(item.label, item.hint));

  return (
    <Command shouldFilter={false} label="Busca da Cyprian">
      <div className="border-b border-[var(--cliente-border)] px-3 pb-3 sm:px-4">
        <div className="flex min-h-11 items-center gap-2 rounded-lg bg-[var(--cliente-surface-muted)] px-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--cliente-primary)]">
          <Search size={17} aria-hidden="true" className="shrink-0 text-[var(--cliente-text-soft)]" />
          <Command.Input ref={input} value={query} onValueChange={setQuery} maxLength={120} enterKeyHint="search"
            placeholder="Buscar conversas, clientes ou telas"
            className="min-w-0 flex-1 bg-transparent text-base outline-none focus-visible:outline-none! focus-visible:shadow-none! sm:text-sm" />
        </div>
      </div>
      {willSearch && !current ? <p role="status" className="px-4 py-3 text-sm text-[var(--cliente-text-muted)]">Buscando na empresa…</p> : null}
      {current?.failed ? <div role="alert" className="mx-3 my-2 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--cliente-danger-soft)] px-3 py-2 text-sm">
        <span>Não foi possível consultar os registros.</span>
        <button type="button" className="min-h-9 font-semibold underline"
          onKeyDown={event => { if (event.key === "Enter") event.stopPropagation(); }}
          onClick={() => { setRetry(value => value + 1); input.current?.focus(); }}>
          Tentar novamente
        </button>
      </div> : null}
      <Command.List label="Resultados da busca" className="client-scrollbar max-h-[calc(100dvh-12rem)] overflow-y-auto overscroll-contain px-2 pb-[max(.5rem,env(safe-area-inset-bottom))] sm:max-h-[min(58dvh,29rem)]">
        {!recordGroups.length && !navItems.length && !preferences.length && !current?.failed && (!willSearch || current?.data) ?
          <p role="status" className="p-4 text-sm text-[var(--cliente-text-muted)]">{phrase.length < 2
            ? "Digite pelo menos dois caracteres para buscar registros."
            : "Nenhum resultado encontrado. Tente outro termo."}</p> : null}

        {recordGroups.map(group => <Command.Group key={group.label} heading={group.label} className={groupStyle}>
          {group.items.map(item => <PaletteItem key={item.id} id={`${group.label}-${item.id}`}
            label={item.label} hint={item.hint} onSelect={() => go(item.href)} />)}
        </Command.Group>)}

        {navItems.length ? <Command.Group heading="Ir para" className={groupStyle}>
          {navItems.map(item => <PaletteItem key={item.key} id={item.key} icon={item.icon} label={item.label}
            onSelect={() => go(item.href)} />)}
        </Command.Group> : null}

        {preferences.length ? <Command.Group heading="Preferências" className={groupStyle}>
          {preferences.map(item => <PaletteItem key={item.id} id={item.id} icon={item.icon}
            label={item.label} onSelect={item.action} />)}
        </Command.Group> : null}
      </Command.List>
    </Command>
  );
}

function PaletteItem({ id, icon, label, hint, onSelect }: {
  id: string;
  icon?: React.ReactNode;
  label: string;
  hint?: string;
  onSelect: () => void;
}) {
  return <Command.Item value={id} onSelect={onSelect}
    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[var(--cliente-text)] data-[selected=true]:bg-[var(--cliente-selection-soft)] hover:bg-[var(--cliente-surface-hover)]">
    {icon ? <span className="shrink-0 text-[var(--cliente-text-soft)]" aria-hidden="true">{icon}</span> : null}
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium">{label}</p>
      {hint ? <p className="truncate text-xs text-[var(--cliente-text-muted)]">{hint}</p> : null}
    </div>
  </Command.Item>;
}
