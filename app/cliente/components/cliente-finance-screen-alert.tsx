"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import { commercialHref } from "@/lib/client-commercial-navigation";

type AutomationSummaryPayload = {
  summary?: {
    finance?: {
      dueSoonCount?: number;
      dueSoonTotal?: number;
      nextDueDate?: string | null;
    };
  };
};

function brl(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function ymdToBr(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "sem data";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

export function ClienteFinanceScreenAlert() {
  const pathname = usePathname();
  const search = useSearchParams();
  const { tenant, hasCapability } = useClienteTenant();
  const tenantId = tenant?.tenantId || "";
  const enabled = Boolean(tenantId) && hasCapability("manage_commercial") &&
    (pathname === "/cliente/painel" || (pathname === "/cliente/painel/comercial" && search.get("tab") === "finance"));
  const [financeAlert, setFinanceAlert] = useState({
    dueSoonCount: 0,
    dueSoonTotal: 0,
    nextDueDate: "",
  });

  const refresh = useCallback(async () => {
    if (!tenantId) return;
    const res = await authedFetch(`/api/tenant/${tenantId}/automation-summary`);
    const payload = (await res.json()) as AutomationSummaryPayload;
    if (!res.ok) return;

    const finance = payload.summary?.finance || {};
    setFinanceAlert({
      dueSoonCount: Number(finance.dueSoonCount || 0),
      dueSoonTotal: Number(finance.dueSoonTotal || 0),
      nextDueDate: String(finance.nextDueDate || ""),
    });
  }, [tenantId]);

  useAdaptivePolling({
    enabled,
    onTick: refresh,
    fastIntervalMs: 60_000,
    slowIntervalMs: 180_000,
    runOnMount: true,
    source: "finance-screen-alert",
  });

  if (!enabled || financeAlert.dueSoonCount <= 0) return null;

  const count = financeAlert.dueSoonCount;
  return <aside className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 py-3 text-[var(--cliente-text)]">
    <div className="flex min-w-0 items-start gap-2.5">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cliente-warning)]" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{count === 1 ? "1 cobrança vence nos próximos 5 dias" : `${count} cobranças vencem nos próximos 5 dias`}</p>
        <p className="mt-1 text-xs text-[var(--cliente-text-muted)]">Total de {brl(financeAlert.dueSoonTotal)} · Próximo vencimento em {ymdToBr(financeAlert.nextDueDate)}</p>
      </div>
    </div>
    {pathname === "/cliente/painel" && <Link href={commercialHref("proposals", { tenantId, salesTab: "finance" })}
      className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]">Ver cobranças</Link>}
  </aside>;
}
