"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClienteBottomNav } from "@/app/cliente/painel/components/cliente-bottom-nav";
import { ClienteSidebar } from "@/app/cliente/painel/components/cliente-sidebar";
import { ClienteShellProvider, useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import { ClienteMobileTopbar } from "@/app/cliente/painel/components/cliente-mobile-topbar";
import { ClienteTopbar } from "@/app/cliente/painel/components/cliente-topbar";
import { ClienteSearchDialog } from "@/app/cliente/painel/components/cliente-search-dialog";
import { ClienteHelpWorkspace } from "@/app/cliente/components/cliente-help";
import { ClienteSupportWidget } from "@/app/cliente/components/cliente-support-widget";
import { ClienteFinanceScreenAlert } from "@/app/cliente/components/cliente-finance-screen-alert";
import { ClienteTrialBanner } from "@/app/cliente/components/cliente-trial-banner";
import { ClientePersonalProfileProvider } from "@/app/cliente/painel/components/cliente-personal-profile";
import { CLIENT_SETTINGS_INDEX, canOpenClientSettings, clientSettingsHref } from "@/lib/client-settings-index";
import { CLIENT_READINESS_PATH, clientReadinessHref } from "@/lib/client-readiness-navigation";
import { CLIENT_SUPPORT_PATH } from "@/lib/client-support";
import { availableClientGuides } from "@/lib/client-guides";
import { canManageClientBilling } from "@/lib/tenant-billing-access";
import { workspaceReturnHref } from "@/lib/client-workspaces";
import { inboxChannelReturnHref } from "@/lib/inbox-channel-setup";
import { InboxDraftSessionProvider } from "@/app/cliente/painel/hooks/use-inbox-media-draft";

const ClientePresenceHeartbeat = dynamic(
  () => import("@/app/cliente/painel/components/cliente-presence-heartbeat").then((mod) => mod.ClientePresenceHeartbeat),
  { ssr: false }
);
const ClienteGuidedTour = dynamic(
  () => import("@/app/cliente/painel/components/cliente-guided-tour").then((mod) => mod.ClienteGuidedTour),
  { ssr: false }
);
const ClienteCriticalNotifications = dynamic(
  () => import("@/app/cliente/components/cliente-critical-notifications").then((mod) => mod.ClienteCriticalNotifications),
  { ssr: false }
);

function TaskReturnLink() {
  const pathname = usePathname();
  const search = useSearchParams();
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  const channelsPath = `${CLIENT_SETTINGS_INDEX}/canais`;
  const isChannelPage = pathname === channelsPath || pathname === `${CLIENT_SETTINGS_INDEX}/meu-whatsapp`;
  if (pathname === `${CLIENT_SETTINGS_INDEX}/faturamento` ||
    (isChannelPage && inboxChannelReturnHref(tenant.tenantId, search))) return null;
  let href: string;
  let label: string;
  if (pathname === channelsPath && search.get("from") === "company-report" && hasCapability("manage_settings")) {
    const query = new URLSearchParams({ tenantId: tenant.tenantId, secao: "resumo" });
    const group = search.get("settingsGroup");
    const term = search.get("settingsSearch");
    if (group) {
      query.set("from", "settings");
      query.set("settingsGroup", group);
      if (term) query.set("settingsSearch", term);
    }
    href = `${CLIENT_SETTINGS_INDEX}/empresa?${query}`;
    label = "Voltar ao resumo diário";
  } else if (pathname === CLIENT_READINESS_PATH && search.get("from") === "suporte" && search.get("tenantId") === tenant.tenantId) {
    const query = new URLSearchParams({ tenantId: tenant.tenantId });
    const returnTo = workspaceReturnHref(search.get("voltar"), tenant.tenantId);
    if (returnTo && !returnTo.startsWith(CLIENT_SUPPORT_PATH)) query.set("voltar", returnTo);
    href = `${CLIENT_SUPPORT_PATH}?${query}`;
    label = "Voltar ao suporte";
  } else if (pathname !== CLIENT_READINESS_PATH && search.get("from") === "implantacao" &&
    search.get("tenantId") === tenant.tenantId && hasCapability("manage_settings")) {
    href = clientReadinessHref(tenant.tenantId, search.get("readinessItem"));
    label = "Voltar à implantação";
  } else if (search.get("from") === "onboarding" && hasCapability("manage_settings")) {
    href = `/cliente/painel/onboarding?${new URLSearchParams({ tenantId: tenant.tenantId })}`;
    label = "Voltar à preparação";
  } else if (pathname !== CLIENT_SETTINGS_INDEX && (
    search.get("from") === "settings" ||
    (pathname?.startsWith(`${CLIENT_SETTINGS_INDEX}/`) && canOpenClientSettings(hasCapability))
  )) {
    href = clientSettingsHref(tenant.tenantId, search.get("settingsSearch"), search.get("settingsGroup"));
    label = "Voltar às configurações";
  } else {
    return null;
  }
  return <Link href={href}
    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]">
    <ArrowLeft size={16} aria-hidden="true" /> {label}
  </Link>;
}

function ClientAppShell({ children }: { children: React.ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const openSidebar = useCallback(() => setSidebarOpen(true), []);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const [enhancementsReady, setEnhancementsReady] = useState(false);
  const pathname = usePathname() || "/cliente/painel";
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const helpWorkspace = tenant ? {
    tenantId: tenant.tenantId, pathname,
    companyChannels: hasCapability("manage_channels"),
    personalWhatsApp: hasModule("whatsapp") && hasCapability("manage_personal_channel"),
    billing: tenant.tenantRole === "client_owner" || tenant.tenantRole === "client_admin",
    guideIds: availableClientGuides({ hasCapability, hasModule, billing: canManageClientBilling(tenant.tenantRole) }).map(guide => guide.id),
  } : null;
  const { density } = useClienteShell();
  const compact = density === "compact";

  const isAssistantSurface = /^\/cliente\/painel\/(ia|automacoes|conhecimento|perguntar-cyprian)(\/|$)/.test(pathname);
  const isInboxSurface = /^\/cliente\/painel\/inbox(\/|$)/.test(pathname);
  const isCustomerWorkspace = /^\/cliente\/painel\/(crm|pipeline|comercial)(\/|$)/.test(pathname);
  const isFullWidthSurface = /^\/cliente\/painel\/(crm|pipeline|comercial|inbox)(\/|$)/.test(pathname);
  const clientArea = isInboxSurface ? "inbox" : isAssistantSurface ? "assistant" : "daily";

  const mainPaddingClass = isInboxSurface
    ? "px-0 pb-0 pt-0 lg:px-4 lg:pb-3 lg:pt-[60px]"
    : compact
      ? "px-3 pb-[calc(env(safe-area-inset-bottom)+5rem)] pt-[calc(env(safe-area-inset-top)+3.75rem)] sm:px-5 lg:px-6 lg:pb-8 lg:pt-[64px]"
      : "px-3.5 pb-[calc(env(safe-area-inset-bottom)+5.25rem)] pt-[calc(env(safe-area-inset-top)+3.75rem)] sm:px-5 lg:px-7 lg:pb-10 lg:pt-[68px]";

  useEffect(() => {
    window.addEventListener("altum:cliente-sidebar-open", openSidebar);
    return () => window.removeEventListener("altum:cliente-sidebar-open", openSidebar);
  }, [openSidebar]);

  useEffect(() => {
    const schedule =
      window.requestIdleCallback ??
      ((callback: IdleRequestCallback) => window.setTimeout(callback, 700) as unknown as number);
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const task = schedule(() => setEnhancementsReady(true), { timeout: 1_500 });
    return () => cancel(task);
  }, []);

  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname]);

  return (
    <ClienteHelpWorkspace.Provider value={helpWorkspace}>
    <div
      data-client-area={clientArea}
      className="relative min-h-[100dvh] overflow-x-clip bg-[var(--cliente-bg)] pb-[env(safe-area-inset-bottom)] text-[var(--cliente-text)] [font-family:var(--cliente-font-family)]"
    >
      <a href="#client-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:rounded-lg focus:bg-[var(--cliente-card)] focus:p-3">Pular para o conteúdo</a>
      <ClienteSidebar isOpen={sidebarOpen} onClose={closeSidebar} onOpenTour={() => setTourOpen(true)} />
      <ClienteMobileTopbar onOpenMenu={openSidebar} menuOpen={sidebarOpen} />
      <div className="hidden lg:block">
        <ClienteTopbar />
      </div>
      <ClienteSearchDialog />
      {enhancementsReady ? (
        <ClientePresenceHeartbeat />
      ) : null}
      {tourOpen && <ClienteGuidedTour onClose={() => setTourOpen(false)} onNavigate={() => {
        setTourOpen(false);
        closeSidebar();
      }} />}

      <div className="relative lg:pl-[var(--cliente-sidebar-width)]">
        <main id="client-main" tabIndex={-1} className={`min-h-[100dvh] min-w-0 ${mainPaddingClass}`}>
          <ClienteTrialBanner />
          <Suspense fallback={null}><TaskReturnLink /></Suspense>
          <div
            data-tour-key="page-content"
            className={`client-route-stage ${
              isFullWidthSurface ? "mx-0 max-w-none" : "mx-auto max-w-[1440px]"
            } ${compact ? "space-y-3" : "space-y-4"}`}
          >
            <Suspense fallback={null}><ClienteFinanceScreenAlert /></Suspense>
            <InboxDraftSessionProvider key={JSON.stringify([tenant?.tenantId, tenant?.userId, hasCapability("respond_inbox")])}>
              {children}
            </InboxDraftSessionProvider>
          </div>
        </main>
      </div>

      <Suspense fallback={null}>
        {!sidebarOpen && !tourOpen && <ClienteSupportWidget />}
        <ClienteBottomNav onOpenMenu={openSidebar} menuOpen={sidebarOpen} />
        {enhancementsReady ? <ClienteCriticalNotifications showPermissionPrompt={pathname !== "/cliente/painel" &&
          pathname !== "/cliente/painel/conta" && pathname !== "/cliente/painel/onboarding" &&
          pathname !== CLIENT_SETTINGS_INDEX && pathname !== `${CLIENT_SETTINGS_INDEX}/empresa` && pathname !== `${CLIENT_SETTINGS_INDEX}/canais` &&
          pathname !== `${CLIENT_SETTINGS_INDEX}/meu-whatsapp` && pathname !== `${CLIENT_SETTINGS_INDEX}/integracoes` &&
          pathname !== `${CLIENT_SETTINGS_INDEX}/social` && pathname !== `${CLIENT_SETTINGS_INDEX}/lixeira` &&
          pathname !== `${CLIENT_SETTINGS_INDEX}/mcp` &&
          !isInboxSurface && !isCustomerWorkspace} /> : null}
      </Suspense>
    </div>
    </ClienteHelpWorkspace.Provider>
  );
}

export default function ClientePainelLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClienteShellProvider>
      <ClientePersonalProfileProvider>
        <ClientAppShell>{children}</ClientAppShell>
      </ClientePersonalProfileProvider>
    </ClienteShellProvider>
  );
}
