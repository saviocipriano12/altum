"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { CalendarDays, LayoutGrid, MessageSquare, Menu, Users } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import type { TenantModuleId } from "@/lib/tenant-entitlements";
import { workspaceReturnHref } from "@/lib/client-workspaces";

type BottomItem = {
  href: string;
  label: string;
  icon: typeof LayoutGrid;
  matches?: string[];
  module?: TenantModuleId;
};

const ITEMS: BottomItem[] = [
  { href: "/cliente/painel", label: "Início", icon: LayoutGrid },
  { href: "/cliente/painel/inbox", label: "Conversas", icon: MessageSquare, module: "inbox" },
  {
    href: "/cliente/painel/crm",
    label: "Clientes",
    icon: Users,
    matches: ["/cliente/painel/pipeline", "/cliente/painel/comercial"],
    module: "crm",
  },
  {
    href: "/cliente/painel/agenda",
    label: "Agenda",
    icon: CalendarDays,
    matches: ["/cliente/painel/follow-ups", "/cliente/painel/reunioes-assistidas"],
    module: "crm",
  },
];

function isActive(pathname: string, href: string, matches: string[] = []) {
  if (href === "/cliente/painel") return pathname === href;
  if (pathname === href || pathname.startsWith(`${href}/`)) return true;
  return matches.some((match) => pathname === match || pathname.startsWith(`${match}/`));
}

export function ClienteBottomNav({ onOpenMenu, menuOpen }: { onOpenMenu: () => void; menuOpen: boolean }) {
  const pathname = usePathname() || "/cliente/painel";
  const searchParams = useSearchParams();
  const { tenant, hasModule } = useClienteTenant();

  const chatOpenOnMobile = pathname.startsWith("/cliente/painel/inbox") && Boolean(searchParams.get("chatId"));
  if (chatOpenOnMobile) return null;

  const visibleItems = ITEMS.filter((item) => !item.module || hasModule(item.module)).slice(0, 5);
  if (!visibleItems.length) return null;

  return (
    <nav
      aria-label="Navegação rápida mobile"
      className="client-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--cliente-border)] bg-[var(--cliente-panel-solid)] px-2 pb-[env(safe-area-inset-bottom)] pt-1 lg:hidden"
    >
      <ul
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${visibleItems.length + 1}, minmax(0, 1fr))` }}
      >
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(pathname, item.href, item.matches);

          return (
            <li key={item.href}>
              <Link
                href={workspaceReturnHref(item.href, tenant?.tenantId) || item.href}
                prefetch={item.module === "inbox" ? undefined : false}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-[52px] flex-col items-center justify-center rounded-[8px] px-1 py-1 text-[11px] transition ${
                  active
                    ? "font-semibold text-[var(--cliente-primary)]"
                    : "font-medium text-[var(--cliente-text-soft)] hover:text-[var(--cliente-text)]"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="mt-1 truncate">{item.label}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={onOpenMenu}
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            aria-controls="cliente-sidebar"
            className="flex min-h-[52px] w-full flex-col items-center justify-center rounded-lg px-1 py-1 text-[11px] font-medium text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)]"
          >
            <Menu size={16} aria-hidden="true" />
            <span className="mt-1">Mais</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}
