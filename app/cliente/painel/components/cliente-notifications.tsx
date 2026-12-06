"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Bell, CheckCheck, Loader2 } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";

type NotificationItem = {
  id: string;
  title: string;
  description: string;
  href: string;
  tone: "danger" | "warning" | "info" | "success";
  occurredAt: string;
  read: boolean;
};

type NotificationsPayload = {
  items?: NotificationItem[];
  unread?: number;
  error?: string;
};

function relativeTime(value: string) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "agora";
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return new Date(time).toLocaleDateString("pt-BR");
}

const toneClass = {
  danger: "bg-[var(--cliente-danger)]",
  warning: "bg-[var(--cliente-warning)]",
  info: "bg-[var(--cliente-primary)]",
  success: "bg-[var(--cliente-success)]",
};

const desktopQuery = "(min-width: 1024px)";

function subscribeToDesktop(change: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

export function ClienteNotifications({ compact = false }: { compact?: boolean }) {
  const { tenant } = useClienteTenant();
  const desktop = useSyncExternalStore<boolean | null>(subscribeToDesktop, () => window.matchMedia(desktopQuery).matches, () => null);
  const tenantId = tenant?.tenantId || "";
  if (!tenantId || desktop === null || desktop === compact) return null;
  return <TenantNotifications key={JSON.stringify([tenantId, tenant?.userId])} tenantId={tenantId} compact={compact} />;
}

function TenantNotifications({ tenantId, compact }: { tenantId: string; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  const loadNotifications = useCallback(
    async (silent = true) => {
      if (!tenantId) return;
      if (!silent) setLoading(true);
      try {
        const response = await authedFetch(`/api/tenant/${tenantId}/notifications`);
        const payload = ((await response.json().catch(() => ({}))) as NotificationsPayload);
        if (!response.ok) throw new Error(payload.error || "Falha ao carregar avisos.");
        setItems(payload.items || []);
        setUnread(Number(payload.unread || 0));
        setError("");
      } catch (loadError) {
        if (!silent) setError(loadError instanceof Error ? loadError.message : "Falha ao carregar avisos.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [tenantId]
  );

  const markRead = useCallback(
    async (notificationIds: string[]) => {
      if (!tenantId || !notificationIds.length) return;
      setItems((current) =>
        current.map((item) => (notificationIds.includes(item.id) ? { ...item, read: true } : item))
      );
      setUnread((current) => Math.max(0, current - notificationIds.length));
      await authedFetch(`/api/tenant/${tenantId}/notifications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notificationIds }),
      }).catch(() => undefined);
    },
    [tenantId]
  );

  useEffect(() => {
    if (!open) return;
    void loadNotifications(false);
    const close = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !panelRef.current?.contains(document.activeElement)) return;
      setOpen(false);
      launcher.current?.focus();
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [loadNotifications, open]);

  useEffect(() => {
    if (!tenantId) return;
    const timer = window.setTimeout(() => {
      void loadNotifications(true);
    }, 5_000);
    return () => window.clearTimeout(timer);
  }, [loadNotifications, tenantId]);

  useAdaptivePolling({
    enabled: Boolean(tenantId),
    onTick: () => loadNotifications(true),
    fastIntervalMs: 180_000,
    slowIntervalMs: 600_000,
    runOnMount: false,
    source: "cliente-notifications",
  });

  return (
    <div ref={panelRef} className={compact ? "shrink-0" : "relative"}>
      <button
        ref={launcher}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={unread ? `Notificações: ${unread} não lidas` : "Notificações"}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`relative inline-flex items-center justify-center text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)] ${compact
          ? "h-11 w-11 rounded-lg"
          : "h-8 w-8 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-soft)] hover:border-[var(--cliente-border-strong)]"}`}
      >
        <Bell className={compact ? "h-[18px] w-[18px]" : "h-3.5 w-3.5"} aria-hidden="true" />
        {unread ? (
          <span
            data-v4-solid
            aria-hidden="true"
            className={`absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--cliente-danger)] px-1 text-[9px] font-bold text-white tabular-nums ${compact ? "right-1 top-1" : "-right-1 -top-1"}`}
          >
            {Math.min(unread, 9)}
            {unread > 9 ? "+" : ""}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Central de notificações"
          className={`client-popover absolute top-[calc(100%+6px)] z-[70] overflow-hidden rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-hard)] ${compact ? "inset-x-3 ml-auto max-w-[372px]" : "right-0 w-[min(92vw,372px)]"}`}
        >
          <div className="flex items-center justify-between gap-3 border-b border-[var(--cliente-border)] px-3.5 py-2.5">
            <div>
              <p className="text-[13px] font-semibold text-[var(--cliente-text)]">Notificações</p>
              <p className="text-[11px] text-[var(--cliente-text-soft)]">
                {unread ? `${unread} pendente(s)` : "Tudo em dia"}
              </p>
            </div>
            {unread ? (
              <button
                type="button"
                onClick={() => void markRead(items.filter((item) => !item.read).map((item) => item.id))}
                className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]"
              >
                <CheckCheck className="h-3.5 w-3.5" /> Marcar lidas
              </button>
            ) : null}
          </div>

          <div className="client-scrollbar max-h-[min(68vh,460px)] overflow-y-auto p-1.5">
            {loading ? (
              <div className="flex items-center justify-center gap-2 px-4 py-8 text-xs text-[var(--cliente-text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" /> Atualizando...
              </div>
            ) : null}
            {!loading && error ? (
              <div className="m-1.5 rounded-[7px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_25%,transparent)] bg-[var(--cliente-danger-soft)] px-3 py-2 text-xs text-[var(--cliente-danger)]">
                {error}
              </div>
            ) : null}
            {!loading && !error && !items.length ? (
              <div className="px-4 py-8 text-center">
                <p className="text-xs font-medium text-[var(--cliente-text)]">Sem pendências agora</p>
                <p className="mt-0.5 text-[11px] text-[var(--cliente-text-soft)]">
                  Novas conversas, tarefas e alertas aparecerão aqui.
                </p>
              </div>
            ) : null}
            {!loading && !error
              ? items.map((item) => (
                  <Link
                    key={item.id}
                    href={item.href}
                    onClick={() => {
                      if (!item.read) void markRead([item.id]);
                      setOpen(false);
                    }}
                    className={`flex gap-2.5 rounded-[7px] px-2.5 py-2.5 hover:bg-[var(--cliente-surface-hover)] ${
                      item.read ? "opacity-65" : "bg-[var(--cliente-primary-soft)]/40"
                    }`}
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${toneClass[item.tone]}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] font-semibold leading-snug text-[var(--cliente-text)]">
                        {item.title}
                      </span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-[var(--cliente-text-muted)]">
                        {item.description}
                      </span>
                      <span className="mt-1 block text-[10.5px] text-[var(--cliente-text-soft)] tabular-nums">
                        {relativeTime(item.occurredAt)}
                      </span>
                    </span>
                  </Link>
                ))
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
