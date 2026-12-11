"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Building2, X } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { workspaceChooserHref } from "@/lib/client-workspaces";

const openEvent = "altum:cliente-command-open";
const modalSelector = 'dialog:modal, [role="dialog"][aria-modal="true"]';
type SearchContent = typeof import("./cliente-command-palette").ClienteCommandPalette;

export function ClienteSearchDialog() {
  const { tenant } = useClienteTenant();
  return <SearchDialog key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole])} />;
}

function SearchDialog() {
  const { tenant } = useClienteTenant();
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [Content, setContent] = useState<SearchContent | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const close = useCallback((reason?: "navigation") => {
    const modal = dialog.current;
    if (!modal?.open) return;
    modal.close(reason);
    setOpen(false);
  }, []);
  const closeForNavigation = useCallback(() => close("navigation"), [close]);

  useLayoutEffect(() => {
    const show = (event?: Event) => {
      const modal = dialog.current;
      if (!modal || modal.open || document.querySelector(modalSelector)) return;
      const trigger = event instanceof CustomEvent ? event.detail : document.activeElement;
      launcher.current = trigger instanceof HTMLElement ? trigger : null;
      modal.returnValue = "";
      modal.showModal();
      setOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey) return;
      const commandKey = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
      const editing = event.target instanceof HTMLElement &&
        (event.target.isContentEditable || Boolean(event.target.closest("input, textarea, select, [role=textbox]")));
      const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !editing;
      if (!commandKey && !slash) return;
      if (!dialog.current?.open && document.querySelector(modalSelector)) return;
      event.preventDefault();
      if (dialog.current?.open) close();
      else show();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(openEvent, show);
    window.addEventListener("popstate", closeForNavigation);
    window.addEventListener("pagehide", closeForNavigation);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(openEvent, show);
      window.removeEventListener("popstate", closeForNavigation);
      window.removeEventListener("pagehide", closeForNavigation);
    };
  }, [close, closeForNavigation]);

  useEffect(() => {
    if (!open || Content) return;
    let active = true;
    void import("./cliente-command-palette")
      .then(module => { if (active) setContent(() => module.ClienteCommandPalette); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, Content, attempt]);

  return (
    <dialog ref={dialog} aria-labelledby="cyprian-search-title"
      aria-describedby={tenant?.tenantName ? "cyprian-search-company" : undefined}
      onClose={event => {
        if (dialog.current?.open) return;
        setOpen(false);
        setFailed(false);
        const trigger = launcher.current;
        if (event.currentTarget.returnValue === "navigation" || !trigger?.isConnected || !trigger.getClientRects().length) {
          document.querySelector<HTMLElement>("#client-main")?.focus({ preventScroll: true });
        } else {
          trigger.focus();
        }
      }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="fixed inset-x-0 top-[env(safe-area-inset-top)] m-0 max-h-[calc(100dvh-env(safe-area-inset-top))] w-full max-w-none overflow-hidden border-0 bg-[var(--cliente-card)] text-[var(--cliente-text)] backdrop:bg-black/45 sm:inset-x-auto sm:left-1/2 sm:top-[10dvh] sm:w-[min(37rem,calc(100%_-_2rem))] sm:max-h-[80dvh] sm:-translate-x-1/2 sm:rounded-2xl sm:border sm:border-[var(--cliente-border)] sm:shadow-[var(--cliente-shadow-hard)]">
      <header className="flex items-center justify-between gap-2 px-3 pt-2 sm:px-4">
        <div className="min-w-0">
          <h2 id="cyprian-search-title" className="text-sm font-semibold">Buscar na Cyprian</h2>
          {tenant?.tenantName ? <p id="cyprian-search-company" className="truncate text-xs text-[var(--cliente-text-muted)]">
            {tenant.tenantName}
          </p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {tenant?.tenantId ? <Link href={workspaceChooserHref(tenant.tenantId, pathname + (query ? `?${query}` : ""))}
            prefetch={false} onNavigate={closeForNavigation}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]">
            <Building2 size={15} aria-hidden="true" /> Trocar empresa
          </Link> : null}
          <button type="button" onClick={() => close()} aria-label="Fechar busca"
            className="grid size-11 place-items-center rounded-lg hover:bg-[var(--cliente-surface-hover)]">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      {open && (Content ? <Content onClose={close} /> : failed ? (
        <div className="px-4 pb-4 text-sm">
          <p role="alert">Não foi possível abrir a busca.</p>
          <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}
            className="min-h-11 font-semibold underline">
            Tentar novamente
          </button>
        </div>
      ) : <p role="status" className="px-4 pb-4 text-sm text-[var(--cliente-text-muted)]">Abrindo busca…</p>)}
    </dialog>
  );
}
