"use client";

import Link from "next/link";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { ClienteNotifications } from "@/app/cliente/painel/components/cliente-notifications";
import { Menu, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { workspaceReturnHref } from "@/lib/client-workspaces";
import {
  isRouteMatch,
  resolveActiveFamily,
} from "@/app/cliente/painel/components/cliente-navigation";

type Props = { onOpenMenu: () => void; menuOpen: boolean };

export function ClienteMobileTopbar({ onOpenMenu, menuOpen }: Props) {
  const pathname = usePathname() || "/cliente/painel";
  const { tenant, hasCapability, hasModule } = useClienteTenant();

  if (pathname.startsWith("/cliente/painel/inbox")) return null;

  const activeFamily = resolveActiveFamily(pathname);
  const pageLabel = isRouteMatch(pathname, "/cliente/painel/comercial") ? "Propostas e cobranças" : activeFamily.shortLabel || activeFamily.label;
  const subTabs = (activeFamily.subTabs ?? []).filter(
    (tab) =>
      (!tab.capability || hasCapability(tab.capability)) &&
      (!tab.anyCapability || tab.anyCapability.some(hasCapability)) &&
      (!tab.module || hasModule(tab.module))
  );

  return (
    <header className="sticky inset-x-0 top-0 z-40 border-b border-[var(--cliente-border)] bg-[var(--cliente-panel-solid)]/95 pt-[env(safe-area-inset-top)] backdrop-blur-md lg:hidden">
      <div className="flex h-12 items-center gap-2 px-3">
        <button
          type="button"
          onClick={onOpenMenu}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[8px] text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
          aria-label="Abrir menu"
          aria-haspopup="dialog"
          aria-controls="cliente-sidebar"
          aria-expanded={menuOpen}
        >
          <Menu className="h-5 w-5" />
        </button>

        <p className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight text-[var(--cliente-text)]">
          {pageLabel}
        </p>

        <button
          type="button"
          onClick={event => window.dispatchEvent(new CustomEvent("altum:cliente-command-open", { detail: event.currentTarget }))}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[8px] text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
          aria-label="Buscar na Cyprian"
          aria-haspopup="dialog"
        >
          <Search className="h-4.5 w-4.5" />
        </button>
        <ClienteNotifications compact />
        <ClienteHelp compact />
      </div>

      {subTabs.length > 1 ? (
        <nav
          aria-label={`Visões de ${activeFamily.label}`}
          className="flex gap-1 overflow-x-auto border-t border-[var(--cliente-border-subtle)] px-3 py-1.5 [scrollbar-width:none]"
        >
          {subTabs.map((tab) => {
            const active = isRouteMatch(pathname, tab.href, tab.exact);
            return (
              <Link
                key={tab.href}
                href={workspaceReturnHref(tab.href, tenant?.tenantId) || tab.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-[34px] items-center whitespace-nowrap rounded-[6px] px-2.5 text-xs transition ${
                  active
                    ? "bg-[var(--cliente-surface-muted)] font-semibold text-[var(--cliente-text)] shadow-[inset_0_0_0_1px_var(--cliente-border)]"
                    : "font-medium text-[var(--cliente-text-soft)]"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}
