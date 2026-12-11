"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import {
  ChevronsUpDown,
  Building2,
  Compass,
  LogOut,
  UserRound,
  MoonStar,
  PanelLeftClose,
  PanelLeftOpen,
  Rocket,
  Search,
  SlidersHorizontal,
  SunMedium,
  X,
} from "lucide-react";
import { ClienteHelp } from "@/app/cliente/components/cliente-help";
import { auth } from "@/firebaseConfig";
import { workspaceChooserHref, workspaceReturnHref } from "@/lib/client-workspaces";
import { canOpenClientSettings, clientSettingsHref } from "@/lib/client-settings-index";
import { clientReadinessHref } from "@/lib/client-readiness-navigation";
import { BUSINESS_ASK_CAPABILITIES, BUSINESS_ASK_PATH } from "@/lib/client-business-chat";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useClienteShell } from "@/app/cliente/painel/components/cliente-shell";
import { ClientePersonalAvatar, useClientePersonalProfile } from "@/app/cliente/painel/components/cliente-personal-profile";
import {
  CLIENTE_NAV_GROUPS,
  CLIENTE_PRIMARY_NAV,
  CLIENTE_SETTINGS_NAV,
  isNavItemActive,
} from "@/app/cliente/painel/components/cliente-navigation";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onOpenTour: () => void;
};

export function ClienteSidebar({ isOpen, onClose, onOpenTour }: Props) {
  const pathname = usePathname() || "/cliente/painel";
  const query = useSearchParams().toString();
  const router = useRouter();
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const { profile } = useClientePersonalProfile();
  const {
    theme,
    toggleTheme,
    density,
    toggleDensity,
    sidebarCollapsed,
    setSidebarCollapsed,
  } = useClienteShell();

  const [isDesktop, setIsDesktop] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const layoutToggle = useRef<HTMLButtonElement>(null);
  const restoreToggleFocus = useRef(false);
  const accountButton = useRef<HTMLButtonElement>(null);
  const accountRef = useRef<HTMLDivElement | null>(null);

  const compactMode = isDesktop && sidebarCollapsed;
  const canManageSettings = hasCapability("manage_settings");
  const workspaceName = tenant?.tenantName || tenant?.clientName || "Operação";
  const operatorName = profile?.name || tenant?.userName || "Operador";

  function toggleSidebarLayout() {
    restoreToggleFocus.current = document.activeElement === layoutToggle.current;
    setSidebarCollapsed(!compactMode);
  }

  useLayoutEffect(() => {
    if (!restoreToggleFocus.current) return;
    restoreToggleFocus.current = false;
    layoutToggle.current?.focus({ preventScroll: true });
  }, [compactMode]);

  function openSearch(trigger: HTMLButtonElement) {
    onClose();
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent("altum:cliente-command-open", {
        detail: isDesktop ? trigger : document.activeElement,
      }));
    });
  }

  useEffect(() => {
    if (!isOpen || isDesktop) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previousFocus = document.activeElement;
    sidebarRef.current?.querySelector<HTMLElement>("[data-menu-close]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
      if (event.key !== "Tab" || !sidebarRef.current) return;
      const focusable = Array.from(sidebarRef.current.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)"))
        .filter((element) => element.offsetWidth > 0 && !element.closest("dialog:not([open])"));
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && (document.activeElement === first || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      window.removeEventListener("keydown", onKey);
    };
  }, [isOpen, isDesktop, onClose]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!accountOpen) return;
    const closeOutside = (event: MouseEvent) => {
      if (!accountRef.current?.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setAccountOpen(false);
        accountButton.current?.focus();
      }
    };
    document.addEventListener("mousedown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("mousedown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [accountOpen]);

  const visibleNav = useMemo(
    () =>
      CLIENTE_PRIMARY_NAV.flatMap(item => {
        if (item.sellerPersonalOnly && canManageSettings) return [];
        if (item.capability && !hasCapability(item.capability)) return [];
        if (item.module && !hasModule(item.module)) return [];
        if (item.id !== "assistente" || hasCapability("manage_ai")) return [item];
        if (BUSINESS_ASK_CAPABILITIES.some(hasCapability)) return [{ ...item, href: BUSINESS_ASK_PATH, label: "Perguntar à Cyprian" }];
        if (hasModule("automation") && hasCapability("manage_automations")) return [{ ...item, href: "/cliente/painel/automacoes", label: "Automações" }];
        return [];
      }),
    [canManageSettings, hasCapability, hasModule]
  );

  const groupedNav = useMemo(
    () =>
      CLIENTE_NAV_GROUPS.map((group) => ({
        ...group,
        items: visibleNav.filter((item) => item.group === group.id),
      })).filter((group) => group.items.length > 0),
    [visibleNav]
  );

  async function handleSignOut() {
    setAccountOpen(false);
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Falha ao encerrar sessao do cliente:", error);
    }
    router.push("/cliente/login");
  }

  const settingsActive = isNavItemActive(pathname, CLIENTE_SETTINGS_NAV);

  return (
    <>
      <div
        aria-hidden="true"
        className={`fixed inset-0 z-40 bg-slate-950/35 backdrop-blur-[2px] transition-opacity lg:hidden ${
          isOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={onClose}
      />

      <aside
        ref={sidebarRef}
        id="cliente-sidebar"
        role={isOpen && !isDesktop ? "dialog" : undefined}
        aria-modal={isOpen && !isDesktop ? true : undefined}
        aria-label="Menu da Cyprian"
        data-client-nav="sidebar"
        aria-hidden={!isOpen && !isDesktop}
        inert={!isOpen && !isDesktop ? true : undefined}
        className={`fixed inset-y-0 left-0 z-50 flex h-[100dvh] flex-col border-r border-[var(--cliente-border)] bg-[var(--cliente-sidebar)] max-lg:pb-[env(safe-area-inset-bottom)] max-lg:pt-[env(safe-area-inset-top)] lg:translate-x-0 ${
          compactMode ? "w-[264px] lg:w-[56px]" : "w-[264px] lg:w-[232px]"
        } ${isOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        {/* Workspace Header */}
        <div
          className={`flex h-12 shrink-0 items-center border-b border-[var(--cliente-border)] ${
            compactMode ? "justify-center px-1.5" : "justify-between gap-2 px-3"
          }`}
        >
          <Link
            href={workspaceReturnHref("/cliente/painel", tenant?.tenantId) || "/cliente/painel"}
            onClick={onClose}
            className={`flex min-w-0 items-center gap-2.5 rounded-[7px] py-1 transition hover:opacity-90 ${
              compactMode ? "justify-center" : ""
            }`}
            title={compactMode ? workspaceName : undefined}
          >
            <span
              data-v4-solid
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] bg-[var(--cliente-primary)] text-[11px] font-bold text-white shadow-[0_1px_2px_rgba(15,23,42,0.16)]"
            >
              {workspaceName.slice(0, 1).toUpperCase()}
            </span>
            {!compactMode ? (
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold leading-tight text-[var(--cliente-text)]">
                  {workspaceName}
                </p>
                <p className="truncate text-[11px] leading-tight text-[var(--cliente-text-soft)]">
                  Cyprian
                </p>
              </div>
            ) : null}
          </Link>

          {!compactMode ? (
            <button
              type="button"
              ref={layoutToggle}
              onClick={toggleSidebarLayout}
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)] lg:inline-flex"
              aria-label="Recolher barra lateral"
              title="Recolher menu"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[7px] text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)] lg:hidden"
            aria-label="Fechar menu"
            data-menu-close
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Command / Search Trigger + Expand button in collapsed mode */}
        <div className={`px-2.5 pt-2.5 ${compactMode ? "flex flex-col items-center gap-1.5 px-1.5" : ""}`}>
          {compactMode ? (
            <>
              <button
                type="button"
                ref={layoutToggle}
                onClick={toggleSidebarLayout}
                className="hidden h-8 w-8 items-center justify-center rounded-[7px] text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)] lg:inline-flex"
                aria-label="Expandir barra lateral"
                title="Expandir menu"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={event => openSearch(event.currentTarget)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-text-soft)] shadow-[var(--cliente-shadow-soft)] hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-text)]"
                aria-label="Abrir busca rápida"
                aria-haspopup="dialog"
                title="Buscar (⌘K)"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={event => openSearch(event.currentTarget)}
              aria-haspopup="dialog"
              className="flex h-8 w-full items-center justify-between gap-2 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-[12.5px] text-[var(--cliente-text-soft)] shadow-[var(--cliente-shadow-soft)] hover:border-[var(--cliente-border-strong)] hover:text-[var(--cliente-text)]"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--cliente-text-soft)]" />
                <span className="truncate">Ir para ou buscar...</span>
              </span>
              <kbd className="rounded-[4px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--cliente-text-soft)]">
                ⌘K
              </kbd>
            </button>
          )}
        </div>

        {/* Navigation Groups */}
        <nav className="client-scrollbar mt-3 flex-1 overflow-y-auto px-2 pb-3" aria-label="Navegação principal">
          <div className="space-y-4">
            {groupedNav.map((group) => (
              <div key={group.id} className="space-y-0.5">
                {!compactMode ? (
                  <p className="px-2 pb-1 text-[11px] font-medium text-[var(--cliente-text-soft)]">
                    {group.label}
                  </p>
                ) : null}

                {group.items.map((item) => {
                  const active = isNavItemActive(pathname, item);
                  const Icon = item.icon;
                  const iconColor = active
                    ? item.accent === "whatsapp"
                      ? "text-[var(--cliente-whatsapp)]"
                      : item.accent === "ai"
                        ? "text-[var(--cliente-ai)]"
                        : "text-[var(--cliente-primary)]"
                    : "text-[var(--cliente-text-soft)] group-hover:text-[var(--cliente-text-muted)]";

                  return (
                    <Link
                      key={item.id}
                      href={workspaceReturnHref(item.href, tenant?.tenantId) || item.href}
                      prefetch={isDesktop}
                      onClick={onClose}
                      aria-current={active ? "page" : undefined}
                      title={compactMode ? item.label : undefined}
                      data-tour-key={item.tourKey}
                      className={`group relative flex items-center rounded-[7px] text-[13px] ${
                        compactMode
                          ? "mx-auto h-9 w-9 justify-center"
                          : "min-h-[34px] max-lg:min-h-[42px] gap-2.5 px-2.5 py-1.5"
                      } ${
                        active
                          ? "border border-[var(--cliente-border)] bg-[var(--cliente-card)] font-semibold text-[var(--cliente-text)] shadow-[var(--cliente-shadow-soft)]"
                          : "border border-transparent font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
                      {!compactMode ? <span className="truncate">{item.label}</span> : null}

                      {compactMode ? (
                        <span className="pointer-events-none absolute left-[calc(100%+8px)] top-1/2 z-50 hidden -translate-y-1/2 whitespace-nowrap rounded-[6px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 py-1 text-xs font-medium text-[var(--cliente-text)] shadow-[var(--cliente-shadow-hard)] group-hover:block">
                          {item.label}
                        </span>
                      ) : null}
                    </Link>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>

        {/* Footer: Settings + Operator Account Menu */}
        <div ref={accountRef} className="relative border-t border-[var(--cliente-border)] p-2 space-y-1">
          {canOpenClientSettings(hasCapability) ? (
            <Link
              href={clientSettingsHref(tenant?.tenantId)}
              prefetch={isDesktop}
              onClick={onClose}
              aria-current={settingsActive ? "page" : undefined}
              title={compactMode ? CLIENTE_SETTINGS_NAV.label : undefined}
              data-tour-key={CLIENTE_SETTINGS_NAV.tourKey}
              className={`group flex items-center rounded-[7px] text-[13px] ${
                compactMode
                  ? "mx-auto h-9 w-9 justify-center"
                  : "min-h-[34px] max-lg:min-h-[42px] gap-2.5 px-2.5 py-1.5"
              } ${
                settingsActive
                  ? "border border-[var(--cliente-border)] bg-[var(--cliente-card)] font-semibold text-[var(--cliente-text)] shadow-[var(--cliente-shadow-soft)]"
                  : "border border-transparent font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
              }`}
            >
              <CLIENTE_SETTINGS_NAV.icon
                className={`h-4 w-4 shrink-0 ${
                  settingsActive ? "text-[var(--cliente-primary)]" : "text-[var(--cliente-text-soft)]"
                }`}
              />
              {!compactMode ? <span className="truncate">{CLIENTE_SETTINGS_NAV.label}</span> : null}
            </Link>
          ) : null}

          <div className={compactMode ? "grid justify-center" : "lg:hidden"}>
            <ClienteHelp compact={compactMode} />
          </div>

          <button
            ref={accountButton}
            type="button"
            aria-label="Minha conta"
            data-tour-key="account-control"
            onClick={() => setAccountOpen((prev) => !prev)}
            aria-expanded={accountOpen}
            aria-controls={accountOpen ? "cliente-account-options" : undefined}
            title={compactMode ? `${operatorName} · Conta e preferências` : undefined}
            className={`flex w-full items-center rounded-[7px] border border-transparent text-left hover:bg-[var(--cliente-surface-hover)] ${
              compactMode ? "mx-auto h-9 w-9 justify-center" : "min-h-[38px] gap-2.5 px-2 py-1.5"
            }`}
          >
            <ClientePersonalAvatar name={operatorName} image={profile?.avatar ?? null} />
            {!compactMode ? (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-semibold leading-tight text-[var(--cliente-text)]">
                    {operatorName}
                  </span>
                  <span className="block truncate text-[11px] leading-tight text-[var(--cliente-text-soft)]">
                    Minha conta
                  </span>
                </span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--cliente-text-soft)]" />
              </>
            ) : null}
          </button>

          {accountOpen ? (
            <div
              id="cliente-account-options"
              role="group"
              aria-label="Menu da conta"
              className={`absolute bottom-[calc(100%+6px)] z-50 w-[236px] rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-1.5 shadow-[var(--cliente-shadow-hard)] ${
                compactMode ? "left-2" : "left-2 right-2 w-auto"
              }`}
            >
              <div className="border-b border-[var(--cliente-border-subtle)] px-2.5 py-2">
                <p className="truncate text-xs font-semibold text-[var(--cliente-text)]">{operatorName}</p>
                <p className="truncate text-[11px] text-[var(--cliente-text-soft)]">{workspaceName}</p>
              </div>

              <div className="py-1 space-y-0.5">
                <Link href={workspaceReturnHref("/cliente/painel/conta", tenant?.tenantId) || "/cliente/painel/conta"}
                  onClick={() => { setAccountOpen(false); onClose(); }}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-2.5 text-sm font-medium hover:bg-[var(--cliente-surface-hover)]">
                  <UserRound size={16} aria-hidden="true" /> Perfil e preferências
                </Link>
                <Link href={workspaceChooserHref(tenant?.tenantId, pathname + (query ? `?${query}` : ""))}
                  onClick={() => { setAccountOpen(false); onClose(); }}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-2.5 text-sm font-medium hover:bg-[var(--cliente-surface-hover)]">
                  <Building2 size={16} aria-hidden="true" /> Trocar empresa
                </Link>
                {tenant?.tenantId && canManageSettings && <Link
                  href={clientReadinessHref(tenant.tenantId)}
                  onClick={() => { setAccountOpen(false); onClose(); }}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-2.5 text-sm font-medium hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Rocket size={16} aria-hidden="true" /> Implantação da conta
                </Link>}
                <button
                  type="button"
                  onClick={() => {
                    setAccountOpen(false);
                    accountButton.current?.focus();
                    onOpenTour();
                  }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-start text-sm font-medium hover:bg-[var(--cliente-surface-hover)]"
                >
                  <Compass size={16} aria-hidden="true" /> Conhecer a Cyprian
                </button>

                <button
                  type="button"

                  onClick={() => toggleTheme()}
                  className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-2 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
                >
                  <span className="flex items-center gap-2">
                    {theme === "dark" ? (
                      <SunMedium className="h-3.5 w-3.5 text-[var(--cliente-warning)]" />
                    ) : (
                      <MoonStar className="h-3.5 w-3.5 text-[var(--cliente-text-soft)]" />
                    )}
                    Tema {theme === "dark" ? "claro" : "escuro"}
                  </span>
                  <span className="text-[11px] text-[var(--cliente-text-soft)]">
                    {theme === "dark" ? "Escuro" : "Claro"}
                  </span>
                </button>

                <button
                  type="button"

                  onClick={() => toggleDensity()}
                  className="flex w-full items-center justify-between rounded-[6px] px-2.5 py-2 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
                >
                  <span className="flex items-center gap-2">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--cliente-text-soft)]" />
                    Densidade
                  </span>
                  <span className="text-[11px] text-[var(--cliente-text-soft)]">
                    {density === "compact" ? "Compacta" : "Padrão"}
                  </span>
                </button>

              </div>

              <div className="border-t border-[var(--cliente-border-subtle)] pt-1">
                <button
                  type="button"

                  onClick={() => void handleSignOut()}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-xs font-medium text-[var(--cliente-danger)] hover:bg-[var(--cliente-danger-soft)]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sair da conta
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}
