"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import {
  CalendarDays,
  Columns3,
  FileText,
  List,
  Sparkles,
  Video,
} from "lucide-react";
import { ClientContactAvatar } from "@/app/cliente/painel/components/ui";
import { crmLeadSelection } from "@/lib/client-commercial-navigation";

export type CrmTone = "neutral" | "blue" | "green" | "purple" | "orange" | "red";

const toneClasses: Record<CrmTone, string> = {
  neutral:
    "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-card-text-muted)]",
  blue:
    "border-[color:color-mix(in_srgb,var(--cliente-primary)_20%,transparent)] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]",
  green:
    "border-[color:color-mix(in_srgb,var(--cliente-success)_22%,transparent)] bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]",
  purple:
    "border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]",
  orange:
    "border-[color:color-mix(in_srgb,var(--cliente-warning)_24%,transparent)] bg-[var(--cliente-warning-soft)] text-[var(--cliente-warning)]",
  red:
    "border-[color:color-mix(in_srgb,var(--cliente-danger)_24%,transparent)] bg-[var(--cliente-danger-soft)] text-[var(--cliente-danger)]",
};

export const CRM_ROUTES = [
  { label: "Funil", href: "/cliente/painel/crm", icon: Columns3 },
  { label: "Lista", href: "/cliente/painel/crm", icon: List },
  { label: "Propostas", href: "/cliente/painel/comercial", icon: FileText },
  { label: "Agenda", href: "/cliente/painel/agenda", icon: CalendarDays },
  { label: "Reunioes IA", href: "/cliente/painel/reunioes-assistidas", icon: Video, hidden: true },
  { label: "Retornos", href: "/cliente/painel/follow-ups", icon: Sparkles, hidden: true },
] as const;

const visibleCrmRoutes = CRM_ROUTES.filter((item) => !("hidden" in item && item.hidden));
const customerViews = visibleCrmRoutes.filter(item => item.label === "Funil" || item.label === "Lista").reverse();

export type CrmRouteLabel = (typeof CRM_ROUTES)[number]["label"];

export function CrmWorkspace({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`crm-workspace client-daily-page space-y-3.5 pb-[calc(env(safe-area-inset-bottom)+5rem)] sm:pb-8 text-[var(--cliente-card-text)] ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * High-density Linear/Attio page header replacing the old multi-tier CrmHero + AI banner.
 * Keeps full signature compatibility with existing CRM, Pipeline, Proposals, and Agenda pages.
 */
export function CrmHero({
  active,
  eyebrow,
  title,
  description,
  children,
  action,
  actions,
  compact = false,
}: {
  active: CrmRouteLabel;
  eyebrow?: string;
  title: string;
  description: string;
  children?: ReactNode;
  action?: ReactNode;
  actions?: ReactNode;
  assistantTitle?: string;
  assistantSubtitle?: string;
  assistantText?: string;
  assistantBadge?: string;
  compact?: boolean;
}) {
  const resolvedAction = actions || action;
  return (
    <section className="space-y-3">
      <div className="flex flex-col gap-2.5 border-b border-[var(--cliente-border)] pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          {eyebrow ? (
            <p className="mb-0.5 text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--cliente-text-soft)]">
              {eyebrow}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-[18px] font-semibold tracking-[-0.015em] text-[var(--cliente-text)]">
              {title}
            </h1>
          </div>
          {!compact && description ? (
            <p className="mt-0.5 max-w-2xl truncate text-[12.5px] text-[var(--cliente-text-soft)]">
              {description}
            </p>
          ) : null}
        </div>
        {resolvedAction ? (
          <div className="flex flex-wrap items-center gap-2">{resolvedAction}</div>
        ) : null}
      </div>

      <CrmTabs active={active} />

      {children ? (
        compact ? (
          <details className="rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5">
            <summary className="cursor-pointer text-xs font-medium text-[var(--cliente-card-text-soft)]">
              Indicadores desta visão
            </summary>
            <div className="mt-2.5">{children}</div>
          </details>
        ) : (
          <div>{children}</div>
        )
      ) : null}
    </section>
  );
}

export function CrmTabs({ active, viewsOnly = false }: { active: CrmRouteLabel; viewsOnly?: boolean }) {
  const searchParams = useSearchParams();
  const isCrmPage = usePathname() === "/cliente/painel/crm";
  const { id: leadId } = crmLeadSelection(searchParams);
  const tenantId = searchParams.get("tenantId");
  const returnTo = leadId && leadId === searchParams.get("returnLeadId") ? searchParams.get("returnTo") : null;

  return (
    <nav aria-label="Clientes e oportunidades" className="-mx-1 flex gap-2 overflow-x-auto px-1 [scrollbar-width:none]">
      {(viewsOnly ? customerViews : visibleCrmRoutes).map((item) => {
        const isCrmView = item.label === "Funil" || item.label === "Lista";
        const query = new URLSearchParams(isCrmView && isCrmPage ? searchParams.toString() : "");
        if (tenantId) query.set("tenantId", tenantId);
        if (leadId) query.set("leadId", leadId);
        else query.delete("leadId");
        if (leadId && returnTo) {
          query.set("returnLeadId", leadId);
          query.set("returnTo", returnTo);
        } else {
          query.delete("returnLeadId");
          query.delete("returnTo");
        }
        if (item.label === "Funil") query.set("view", "pipeline");
        if (item.label === "Lista") query.set("view", "list");
        const href = `${item.href}${query.size ? `?${query}` : ""}`;
        const Icon = item.icon;
        const isActive = active === item.label;
        const changesView = isCrmView && isCrmPage;

        return (
          <Link
            key={item.label}
            href={href}
            aria-current={isActive ? "page" : undefined}
            prefetch={changesView ? false : undefined}
            scroll={!changesView}
            onNavigate={changesView ? (event) => {
              event.preventDefault();
              const previous = new URL(window.location.href);
              if (!previous.searchParams.has("view") && (active === "Lista" || active === "Funil")) {
                previous.searchParams.set("view", active === "Lista" ? "list" : "pipeline");
                window.history.replaceState(null, "", previous);
              }
              if (`${previous.pathname}${previous.search}` !== href) window.history.pushState(null, "", href);
            } : undefined}
            className={`inline-flex min-h-8 max-sm:min-h-11 min-w-max items-center justify-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs transition ${
              isActive
                ? "bg-[var(--cliente-card)] font-semibold text-[var(--cliente-text)] shadow-[var(--cliente-shadow-soft)]"
                : "font-medium text-[var(--cliente-text-soft)] hover:text-[var(--cliente-text)]"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function CrmPanel({
  children,
  className = "",
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section
      className={`rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] shadow-[var(--cliente-shadow-soft)] ${
        padded ? "p-3.5" : ""
      } ${className}`}
    >
      {children}
    </section>
  );
}

export function CrmSectionTitle({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="text-[11px] font-medium text-[var(--cliente-primary)]">{eyebrow}</p>
        ) : null}
        <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--cliente-card-text)]">
          {title}
        </h2>
        {description ? (
          <p className="client-context-copy mt-0.5 max-w-2xl text-xs leading-5 text-[var(--cliente-card-text-soft)]">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function CrmMetric({
  label,
  value,
  detail,
  icon: Icon,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail?: string;
  icon?: LucideIcon;
  tone?: CrmTone;
}) {
  return (
    <CrmPanel className="p-3">
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0">
          <p className="truncate text-[11.5px] font-medium text-[var(--cliente-card-text-soft)]">
            {label}
          </p>
          <p className="mt-1 truncate text-[19px] font-semibold tracking-[-0.02em] text-[var(--cliente-card-text)] tabular-nums">
            {value}
          </p>
          {detail ? (
            <p className="mt-0.5 truncate text-[11px] text-[var(--cliente-card-text-soft)]">
              {detail}
            </p>
          ) : null}
        </div>
        {Icon ? (
          <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border ${toneClasses[tone]}`}>
            <Icon className="h-3.5 w-3.5" />
          </span>
        ) : null}
      </div>
    </CrmPanel>
  );
}

export function CrmBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: CrmTone }) {
  return (
    <span
      className={`inline-flex max-w-full items-center rounded-[6px] border px-2 py-0.5 text-[11px] font-medium leading-4 ${toneClasses[tone]}`}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

export function CrmButton({
  children,
  tone = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "primary" | "secondary" | "subtle" | "green" | "purple" | "danger";
}) {
  const classes = {
    primary: "border-transparent bg-[var(--cliente-primary)] text-white hover:bg-[var(--cliente-primary-hover)]",
    secondary:
      "border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text)] hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)]",
    subtle:
      "border-transparent bg-transparent text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-card-text)]",
    green: "border-transparent bg-[var(--cliente-success)] text-white hover:brightness-95",
    purple: "border-transparent bg-[var(--cliente-ai)] text-white hover:brightness-95",
    danger: "border-transparent bg-[var(--cliente-danger)] text-white hover:brightness-95",
  };
  const isSolid = tone !== "secondary" && tone !== "subtle";

  return (
    <button
      {...props}
      data-v4-solid={isSolid ? "" : undefined}
      className={`inline-flex min-h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[13px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cliente-primary)] disabled:cursor-not-allowed disabled:opacity-55 ${classes[tone]} ${className}`}
    >
      {children}
    </button>
  );
}

export function CrmLinkButton({
  href,
  children,
  tone = "secondary",
  className = "",
  target,
}: {
  href: string;
  children: ReactNode;
  tone?: "primary" | "secondary" | "green" | "purple" | "danger";
  className?: string;
  target?: string;
}) {
  const classes = {
    primary: "border-transparent bg-[var(--cliente-primary)] text-white hover:bg-[var(--cliente-primary-hover)]",
    secondary:
      "border-[var(--cliente-border)] bg-[var(--cliente-card)] text-[var(--cliente-card-text)] hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)]",
    green: "border-transparent bg-[var(--cliente-success)] text-white hover:brightness-95",
    purple: "border-transparent bg-[var(--cliente-ai)] text-white hover:brightness-95",
    danger: "border-transparent bg-[var(--cliente-danger)] text-white hover:brightness-95",
  };
  const isSolid = tone !== "secondary";

  return (
    <Link
      href={href}
      target={target}
      data-v4-solid={isSolid ? "" : undefined}
      className={`inline-flex min-h-9 max-sm:min-h-11 items-center justify-center gap-1.5 rounded-[8px] border px-3 py-1.5 text-[13px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--cliente-primary)] ${classes[tone]} ${className}`}
    >
      {children}
    </Link>
  );
}

export function CrmNotice({ children, tone = "blue" }: { children: ReactNode; tone?: CrmTone }) {
  const noticeTone: Record<CrmTone, string> = {
    neutral: "border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[var(--cliente-card-text)]",
    blue: "border-[color:color-mix(in_srgb,var(--cliente-primary)_22%,transparent)] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]",
    green: "border-[color:color-mix(in_srgb,var(--cliente-success)_22%,transparent)] bg-[var(--cliente-success-soft)] text-[var(--cliente-success)]",
    purple: "border-[color:color-mix(in_srgb,var(--cliente-ai)_22%,transparent)] bg-[var(--cliente-ai-soft)] text-[var(--cliente-ai)]",
    orange: "border-[color:color-mix(in_srgb,var(--cliente-warning)_24%,transparent)] bg-[var(--cliente-warning-soft)] text-[var(--cliente-warning)]",
    red: "border-[color:color-mix(in_srgb,var(--cliente-danger)_24%,transparent)] bg-[var(--cliente-danger-soft)] text-[var(--cliente-danger)]",
  };

  return (
    <div
      className={`rounded-[8px] border px-3.5 py-2.5 text-[13px] font-medium ${noticeTone[tone]}`}
      role={tone === "red" ? "alert" : "status"}
      aria-live={tone === "red" ? "assertive" : "polite"}
    >
      {children}
    </div>
  );
}

export function CrmAvatar({
  name,
  subtitle,
  photoUrl,
  size = "md",
}: {
  name?: string | null;
  subtitle?: string | null;
  photoUrl?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <ClientContactAvatar name={name || undefined} phone={subtitle || undefined} photoUrl={photoUrl} size={size} />
      <div className="min-w-0">
        <p className="truncate text-[13px] font-semibold text-[var(--cliente-card-text)]">
          {name || "Contato sem nome"}
        </p>
        {subtitle ? (
          <p className="truncate text-[11.5px] text-[var(--cliente-card-text-soft)]">{subtitle}</p>
        ) : null}
      </div>
    </div>
  );
}

export function CrmEmpty({ title, description }: { title: string; description?: string }) {
  return (
    <div className="rounded-[10px] border border-dashed border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-5 text-center">
      <p className="text-[13px] font-semibold text-[var(--cliente-card-text)]">{title}</p>
      {description ? (
        <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-[var(--cliente-card-text-soft)]">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function CrmInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`h-9 max-sm:h-11 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-input-bg)] px-3 text-[13px] text-[var(--cliente-card-text)] outline-none placeholder:text-[var(--cliente-card-text-soft)] focus:border-[var(--cliente-primary)] focus-visible:ring-2 focus-visible:ring-[var(--cliente-primary)]/15 ${props.className || ""}`}
    />
  );
}

export function CrmSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`h-9 max-sm:h-11 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-input-bg)] px-2.5 text-[13px] font-medium text-[var(--cliente-card-text)] outline-none focus:border-[var(--cliente-primary)] focus-visible:ring-2 focus-visible:ring-[var(--cliente-primary)]/15 ${props.className || ""}`}
    />
  );
}

export function CrmTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-input-bg)] px-3 py-2 text-[13px] text-[var(--cliente-card-text)] outline-none placeholder:text-[var(--cliente-card-text-soft)] focus:border-[var(--cliente-primary)] focus-visible:ring-2 focus-visible:ring-[var(--cliente-primary)]/15 ${props.className || ""}`}
    />
  );
}

export function toCrmDate(value: unknown) {
  if (!value) return null;
  if (typeof value === "number" || typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  return null;
}

export function formatCrmDate(value: unknown, fallback = "Sem data") {
  const date = toCrmDate(value);
  if (!date) return fallback;
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatCrmMoney(value?: number | null, currency: string | null = "BRL") {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  const code = currency?.trim().toUpperCase() || "BRL";
  return /^[A-Z]{3}$/.test(code)
    ? value.toLocaleString("pt-BR", { style: "currency", currency: code })
    : value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function initials(value?: string | null) {
  const text = String(value || "A").trim();
  const parts = text.split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] || "A";
  const second = parts.length > 1 ? parts[1]?.[0] : parts[0]?.[1];
  return `${first || "A"}${second || ""}`.toUpperCase();
}
