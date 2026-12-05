"use client";

import Link from "next/link";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Search, Sparkles } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { BUSINESS_ASK_CAPABILITIES, BUSINESS_ASK_PATH } from "@/lib/client-business-chat";
import {
  isRouteMatch,
  resolveActiveFamily,
} from "@/app/cliente/painel/components/cliente-navigation";

const ClienteGlobalSearch = dynamic(
  () => import("@/app/cliente/painel/components/cliente-global-search").then((mod) => mod.ClienteGlobalSearch),
  { ssr: false, loading: () => null }
);
const ClienteNotifications = dynamic(
  () => import("@/app/cliente/painel/components/cliente-notifications").then((mod) => mod.ClienteNotifications),
  { ssr: false, loading: () => null }
);

export function ClienteTopbar() {
  const pathname = usePathname() || "/cliente/painel";
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const workspaceName = tenant?.tenantName || tenant?.clientName || "Cyprian";

  const activeFamily = resolveActiveFamily(pathname);
  const subTabs = (activeFamily.subTabs ?? []).filter(
    (tab) =>
      (!tab.capability || hasCapability(tab.capability)) &&
      (!tab.anyCapability || tab.anyCapability.some(hasCapability)) &&
      (!tab.module || hasModule(tab.module))
  );

  const isInbox = pathname.startsWith("/cliente/painel/inbox");
  const canAskCyprian = hasModule("ai") && BUSINESS_ASK_CAPABILITIES.some(hasCapability);

  return (
    <header className="client-glass client-topbar fixed left-0 right-0 top-0 z-40 h-12 border-b border-[var(--cliente-border)] bg-[var(--cliente-topbar)] lg:left-[var(--cliente-sidebar-width)]">
      <div className="flex h-full items-center justify-between gap-2.5 px-4 lg:px-5">
        {/* Breadcrumb + Contextual Family View Switcher */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-1.5 text-[13px]">
            {subTabs.length <= 2 ? (
              <>
                <span className="hidden max-w-[140px] truncate font-medium text-[var(--cliente-text-soft)] 2xl:inline">
                  {workspaceName}
                </span>
                <span className="hidden text-[var(--cliente-border-strong)] 2xl:inline">/</span>
              </>
            ) : null}
            <span className="whitespace-nowrap font-semibold text-[var(--cliente-text)]">
              {activeFamily.label}
            </span>
          </div>

          {subTabs.length > 1 ? (
            <>
              <span className="h-4 w-px shrink-0 bg-[var(--cliente-border)]" aria-hidden="true" />
              <nav
                aria-label={`Visões de ${activeFamily.label}`}
                className="flex min-w-0 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
              >
                {subTabs.map((tab) => {
                  const active = isRouteMatch(pathname, tab.href, tab.exact);
                  return (
                    <Link
                      key={tab.href}
                      href={tab.href}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2.5 text-[12px] transition ${
                        active
                          ? "bg-[var(--cliente-surface-muted)] font-semibold text-[var(--cliente-text)] shadow-[inset_0_0_0_1px_var(--cliente-border)]"
                          : "font-medium text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
                      }`}
                    >
                      {tab.label}
                    </Link>
                  );
                })}
              </nav>
            </>
          ) : null}
        </div>

        {/* Right Controls: Search + Copilot + Notifications */}
        <div className="flex shrink-0 items-center gap-1.5">
          {!isInbox ? (
            <>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event("altum:cliente-command-open"))}
                className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-[12px] font-medium text-[var(--cliente-text-muted)] shadow-[var(--cliente-shadow-soft)] hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-text)] 2xl:hidden"
                title="Buscar ou navegar (Ctrl+K)"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="text-[11px] text-[var(--cliente-text-soft)]">⌘K</span>
              </button>
              <div className="hidden 2xl:block">
                <ClienteGlobalSearch />
              </div>
            </>
          ) : null}

          {canAskCyprian && !pathname.startsWith(BUSINESS_ASK_PATH) ? (
            <Link
              href={BUSINESS_ASK_PATH}
              className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-[12px] font-medium text-[var(--cliente-text-muted)] shadow-[var(--cliente-shadow-soft)] hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
              title="Perguntar à Cyprian"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
              <span className="hidden 2xl:inline">Perguntar à IA</span>
            </Link>
          ) : null}

          <ClienteHelp />
          {!isInbox ? <ClienteNotifications /> : null}
        </div>
      </div>
    </header>
  );
}
