"use client";

import { ReactNode, useEffect, useRef, type RefObject } from "react";
import { X } from "lucide-react";
import { CrmAvatar, CrmBadge, type CrmTone } from "@/app/cliente/painel/components/crm-workspace";

type CustomerProfileDrawerProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  photoUrl?: string | null;
  showAvatar?: boolean;
  status?: string;
  statusTone?: CrmTone;
  headerActions?: ReactNode;
  headerSummary?: ReactNode;
  tabs?: ReactNode;
  meta?: ReactNode;
  footer?: ReactNode;
  width?: "md" | "lg";
  scrollKey?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
};

export function CustomerProfileDrawer({
  open,
  onClose,
  title,
  subtitle,
  photoUrl,
  showAvatar = true,
  status,
  statusTone = "blue",
  headerActions,
  headerSummary,
  tabs,
  meta,
  footer,
  width = "lg",
  scrollKey,
  initialFocusRef,
  children,
}: CustomerProfileDrawerProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (open && scrollKey) contentRef.current?.scrollTo({ top: 0 });
  }, [open, scrollKey]);

  useEffect(() => {
    if (!open) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const focusDrawer = window.requestAnimationFrame(() => {
      const initialFocus = initialFocusRef?.current;
      (initialFocus && drawerRef.current?.contains(initialFocus) ? initialFocus : closeButtonRef.current)?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = Array.from(
        drawerRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);

    return () => {
      window.cancelAnimationFrame(focusDrawer);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  const widthClass = width === "md" ? "sm:max-w-[32rem]" : "sm:max-w-[38rem]";

  return (
    <div className="client-drawer-root fixed inset-0 z-[70] is-open">
      <button
        type="button"
        onClick={onClose}
        tabIndex={-1}
        aria-hidden="true"
        className="client-drawer-backdrop absolute inset-0 bg-slate-950/35 backdrop-blur-[2px]"
      />

      <aside
        ref={drawerRef}
        className={`client-customer-drawer absolute right-0 flex w-full ${widthClass} flex-col border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-hard)] max-sm:inset-0 max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0 max-sm:pt-[env(safe-area-inset-top)] sm:inset-y-0 sm:border-l`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="shrink-0 border-b border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 py-3.5 sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              {showAvatar ? <CrmAvatar name={title} subtitle={subtitle} photoUrl={photoUrl} size="md" /> : (
                <>
                  <h2 className="break-words text-base font-semibold text-[var(--cliente-card-text)]">{title}</h2>
                  {subtitle ? <p className="mt-0.5 break-words text-sm text-[var(--cliente-card-text-soft)]">{subtitle}</p> : null}
                </>
              )}
              {status || headerActions ? (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {status ? <CrmBadge tone={statusTone}>{status}</CrmBadge> : null}
                  {headerActions}
                </div>
              ) : null}
            </div>

            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              className="inline-flex h-9 w-9 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-card-text)]"
              aria-label="Fechar painel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {headerSummary ? <div className="mt-3">{headerSummary}</div> : null}
          {tabs ? <div className="mt-3">{tabs}</div> : null}
        </header>

        <div ref={contentRef} className="client-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {meta ? <div className="mb-3.5">{meta}</div> : null}
          {children}
        </div>

        {footer ? (
          <div className="shrink-0 border-t border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5">
            {footer}
          </div>
        ) : null}
      </aside>
    </div>
  );
}
