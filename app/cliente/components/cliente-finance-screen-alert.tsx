"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { usePathname } from "next/navigation";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { agendaDateKey } from "@/lib/agenda-calendar";
import { upcomingSalesCharges, type SalesFinanceRecord } from "@/lib/client-commercial-finance";
import { fetchInboxJson } from "@/lib/inbox-request";

type UpcomingSummary = { count: number; total: number; firstDueDay: string };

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
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  if (!tenant?.tenantId || pathname !== "/cliente/painel" || !hasModule("crm") || !hasCapability("manage_commercial")) return null;
  return <UpcomingChargesAlert key={tenant.tenantId} tenantId={tenant.tenantId} subscriptionId={tenant.subscriptionId} />;
}

function UpcomingChargesAlert({ tenantId, subscriptionId }: { tenantId: string; subscriptionId?: string | null }) {
  const [financeAlert, setFinanceAlert] = useState<UpcomingSummary | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { response, payload } = await fetchInboxJson<{ tenantId?: string; items?: SalesFinanceRecord[] }>(signal =>
        authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/finance`, { signal, cache: "no-store" }), 15_000);
      if (!response.ok || payload?.tenantId !== tenantId || !Array.isArray(payload.items)) throw new Error("Finance records unavailable");
      const items = upcomingSalesCharges(payload.items, agendaDateKey(new Date()), subscriptionId);
      setFinanceAlert(items.length ? {
        count: items.length,
        total: items.reduce((total, { item }) => total + (Number(item.valor) || 0), 0),
        firstDueDay: items.map(({ dueDay }) => dueDay).sort()[0],
      } : null);
    } catch {
      setFinanceAlert(null);
    }
  }, [subscriptionId, tenantId]);

  useAdaptivePolling({
    enabled: true,
    onTick: refresh,
    fastIntervalMs: 60_000,
    slowIntervalMs: 180_000,
    runOnMount: true,
    source: "finance-screen-alert",
  });

  if (!financeAlert) return null;

  const { count, total, firstDueDay } = financeAlert;
  return <aside className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-4 py-3 text-[var(--cliente-text)]">
    <div className="flex min-w-0 items-start gap-2.5">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cliente-warning)]" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{count === 1 ? "1 cobrança vence nos próximos 5 dias" : `${count} cobranças vencem nos próximos 5 dias`}</p>
        <p className="mt-1 text-xs text-[var(--cliente-text-muted)]">Total de {brl(total)} · Próximo vencimento em {ymdToBr(firstDueDay)}</p>
      </div>
    </div>
    <Link href={commercialHref("proposals", { tenantId, salesTab: "finance", salesStatus: "due_soon" })}
      className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-semibold text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]">Ver cobranças</Link>
  </aside>;
}
