"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  Download,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import {
  ClientActionButton,
  EmptyState,
  PageHeader,
  PanelCard,
  SectionHeader,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type AttributionGroup = {
  key: string;
  label: string;
  source?: string | null;
  lastTouchLeads: number;
  qualifiedLeads: number;
  wonLeads: number;
  meetings: number;
  spend: number;
  cpl: number;
  costPerSale: number;
};

type MetricsSummaryResponse = {
  rangeDays?: number;
  metrics?: {
    conversionRate?: number;
    avgFirstResponseMinutes?: number;
    roi?: number;
    cpl?: number;
    costPerSale?: number;
    wonLeads?: number;
    qualifiedLeads?: number;
    meetings?: number;
    totalLeads?: number;
    paidRevenue?: number;
  };
  traffic?: {
    spend?: number;
    cpl?: number;
  };
  funnel?: Array<{
    stage: string;
    label: string;
    total: number;
    value: number;
  }>;
  commercialAttribution?: {
    byChannel?: AttributionGroup[];
    byCampaign?: AttributionGroup[];
  };
  operations?: {
    activeChats?: number;
    overdueChats?: number;
    unassignedChats?: number;
    teamPerformance?: Array<{
      ownerId: string;
      ownerName: string;
      activeChats: number;
      overdueChats: number;
      pendingChats: number;
      handoffChats: number;
      totalLeads: number;
      wonLeads: number;
      winRate: number;
    }>;
  };
  windows?: {
    current?: { start?: string; end?: string };
  };
  error?: string;
};

const RANGE_OPTIONS = [7, 30, 90] as const;

function currency(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function percent(value: number) {
  return `${value.toFixed(1)}%`;
}

function ratioLabel(value: number) {
  return `${value.toFixed(2)}x`;
}

function formatDateRange(start?: string, end?: string) {
  if (!start || !end) return "Período atual";
  const startDate = new Date(`${start}T00:00:00`);
  const endDate = new Date(`${end}T00:00:00`);
  return `${startDate.toLocaleDateString("pt-BR")} – ${endDate.toLocaleDateString("pt-BR")}`;
}

export default function ClienteMetricasPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rangeFromQuery = Number(searchParams.get("range") || 30);
  const [rangeDays, setRangeDays] = useState<(typeof RANGE_OPTIONS)[number]>(
    RANGE_OPTIONS.includes(rangeFromQuery as (typeof RANGE_OPTIONS)[number])
      ? (rangeFromQuery as (typeof RANGE_OPTIONS)[number])
      : 30
  );
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<MetricsSummaryResponse>({});
  const [attribView, setAttribView] = useState<"campaign" | "channel">("campaign");

  const canSyncCampaigns = hasCapability("manage_channels");

  const loadMetrics = useCallback(
    async (silent = false) => {
      if (!tenant?.tenantId) return;
      try {
        if (!silent) {
          setLoading(true);
          setError(null);
        }
        const res = await authedFetch(`/api/tenant/${tenant.tenantId}/metrics-summary?rangeDays=${rangeDays}`);
        const payload = (await res.json()) as MetricsSummaryResponse;
        if (!res.ok) {
          if (!silent) setError(payload.error || "Falha ao carregar relatórios.");
          return;
        }
        setData(payload);
        setError(null);
      } catch {
        if (!silent) setError("Falha ao carregar relatórios.");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [rangeDays, tenant?.tenantId]
  );

  useEffect(() => {
    void loadMetrics(false);
  }, [loadMetrics]);

  useAdaptivePolling({
    enabled: Boolean(tenant?.tenantId),
    onTick: () => loadMetrics(true),
    fastIntervalMs: 30_000,
    slowIntervalMs: 120_000,
    runOnMount: false,
    source: "metricas",
  });

  const metrics = data.metrics || {};
  const traffic = data.traffic || {};
  const operations = data.operations || {};
  const funnel = useMemo(() => data.funnel || [], [data.funnel]);
  const channels = useMemo(() => data.commercialAttribution?.byChannel || [], [data.commercialAttribution?.byChannel]);
  const campaigns = useMemo(
    () => data.commercialAttribution?.byCampaign || [],
    [data.commercialAttribution?.byCampaign]
  );
  const team = useMemo(() => operations.teamPerformance || [], [operations.teamPerformance]);

  const revenue = Number(metrics.paidRevenue || 0);
  const spend = Number(traffic.spend || 0);
  const totalLeads = Number(metrics.totalLeads || 0);
  const qualifiedLeads = Number(metrics.qualifiedLeads || 0);
  const meetings = Number(metrics.meetings || 0);
  const wonLeads = Number(metrics.wonLeads || 0);
  const conversionRate = Number(metrics.conversionRate || 0);
  const roi = Number(metrics.roi || 0);
  const cpl = Number(metrics.cpl || traffic.cpl || 0);
  const costPerSale = Number(metrics.costPerSale || 0);
  const maxFunnel = useMemo(() => Math.max(1, ...funnel.map((item) => item.total || 0)), [funnel]);

  async function handleSyncCampaigns() {
    if (!tenant?.tenantId || !canSyncCampaigns) return;
    setSyncing(true);
    setNotice(null);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/campaigns/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: rangeDays >= 30 ? 30 : 7 }),
      });
      const payload = (await res.json()) as { error?: string; synced?: number };
      if (!res.ok) {
        setError(payload.error || "Falha ao sincronizar campanhas.");
        return;
      }
      setNotice(`Campanhas sincronizadas (${payload.synced || 0} atualizadas).`);
      await loadMetrics(false);
    } catch {
      setError("Falha ao sincronizar campanhas.");
    } finally {
      setSyncing(false);
    }
  }

  function exportCsv() {
    const escapeCell = (value: unknown) => {
      const text = String(value ?? "");
      if (text.includes(",") || text.includes('"') || text.includes("\n")) return `"${text.replaceAll('"', '""')}"`;
      return text;
    };
    const rows = [
      ["secao", "campo", "valor"],
      ["resultado", "receita", revenue],
      ["resultado", "investimento", spend],
      ["resultado", "roi", roi],
      ["aquisicao", "contatos", totalLeads],
      ["aquisicao", "qualificados", qualifiedLeads],
      ["vendas", "reunioes", meetings],
      ["vendas", "vendas", wonLeads],
      ["vendas", "conversao", conversionRate],
      ["midia", "cpl", cpl],
      ["midia", "custo_por_venda", costPerSale],
    ];
    const csv = `${rows.map((row) => row.map(escapeCell).join(",")).join("\n")}\n`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `relatorio-cyprian-${rangeDays}d.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }

  function handleRangeChange(option: (typeof RANGE_OPTIONS)[number]) {
    setRangeDays(option);
    const next = new URLSearchParams(searchParams.toString());
    next.set("range", String(option));
    router.replace(`/cliente/painel/metricas?${next.toString()}`);
  }

  if (loading) {
    return (
      <div className="flex min-h-[45vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--cliente-primary)]" />
      </div>
    );
  }

  if (error) {
    return <EmptyState title="Falha ao carregar relatórios" description={error} />;
  }

  const attributionRows = attribView === "campaign" ? campaigns : channels;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Relatórios"
        title="Resultados comerciais"
        subtitle="Acompanhe vendas, retorno sobre mídia, avanço do funil e desempenho da equipe."
        badge={<StateBadge label={formatDateRange(data.windows?.current?.start, data.windows?.current?.end)} tone="neutral" />}
        actions={
          <>
            <div className="flex items-center gap-0.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-0.5">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => handleRangeChange(opt)}
                  className={
                    rangeDays === opt
                      ? "rounded-[6px] bg-[var(--cliente-card)] px-2.5 py-1 text-[12px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                      : "rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-[var(--cliente-card-text-muted)] hover:text-[var(--cliente-card-text)]"
                  }
                >
                  {opt} dias
                </button>
              ))}
            </div>

            {canSyncCampaigns ? (
              <ClientActionButton
                type="button"
                variant="secondary"
                disabled={syncing}
                onClick={() => void handleSyncCampaigns()}
              >
                {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Sincronizar anúncios
              </ClientActionButton>
            ) : null}

            <ClientActionButton type="button" variant="secondary" onClick={exportCsv}>
              <Download className="h-3.5 w-3.5" />
              CSV
            </ClientActionButton>
          </>
        }
      />

      <StatStrip
        items={[
          {
            label: "Receita fechada",
            value: currency(revenue),
            subvalue: `${wonLeads} venda(s)`,
            tone: "success",
          },
          {
            label: "Investimento em mídia",
            value: currency(spend),
            subvalue: cpl > 0 ? `CPL ${currency(cpl)}` : undefined,
            tone: "info",
          },
          {
            label: "Retorno (ROI)",
            value: spend > 0 ? ratioLabel(roi) : "—",
            tone: spend > 0 ? (roi >= 1 ? "success" : "warning") : "neutral",
          },
          {
            label: "Novos leads",
            value: String(totalLeads),
            subvalue: `${qualifiedLeads} qualificados`,
          },
          {
            label: "Taxa de conversão",
            value: percent(conversionRate),
            subvalue: meetings ? `${meetings} reuniões` : undefined,
          },
        ]}
      />

      {notice ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[var(--cliente-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {notice}
        </div>
      ) : null}

      {/* Alerta operacional objetivo apenas quando houver gargalo real */}
      {(Number(operations.overdueChats || 0) > 0 || Number(operations.unassignedChats || 0) > 0) ? (
        <PanelCard className="flex flex-wrap items-center justify-between gap-3 p-3.5">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--cliente-card-text)]">
            <StateBadge label="Atenção na fila" tone="warning" />
            <span>
              {Number(operations.overdueChats || 0) > 0
                ? `${operations.overdueChats} conversa(s) aguardando resposta além do prazo.`
                : `${operations.unassignedChats} conversa(s) sem responsável atribuído.`}
            </span>
          </div>
          <Link
            href="/cliente/painel/inbox"
            className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[var(--cliente-primary)] hover:underline"
          >
            Abrir Conversas <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </PanelCard>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-2">
        {/* Funil Comercial */}
        <PanelCard className="space-y-3.5 p-4">
          <SectionHeader
            eyebrow="Funil"
            title="Avanço por etapa"
            subtitle="Volume e valor acumulado em cada etapa do funil comercial."
            action={
              <Link
                href="/cliente/painel/crm?view=pipeline"
                className="text-[12px] font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir Kanban
              </Link>
            }
          />

          {funnel.length === 0 ? (
            <EmptyState title="Sem dados de funil" description="Movimente negócios para acompanhar o avanço por etapa." />
          ) : (
            <div className="space-y-2.5">
              {funnel.map((stage) => {
                const widthPct = Math.max(4, Math.round(((stage.total || 0) / maxFunnel) * 100));
                return (
                  <div key={stage.stage} className="space-y-1">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="font-medium text-[var(--cliente-card-text)]">{stage.label}</span>
                      <span className="tabular-nums text-[var(--cliente-card-text-muted)]">
                        <strong className="text-[var(--cliente-card-text)]">{stage.total}</strong> ·{" "}
                        {currency(stage.value || 0)}
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-[var(--cliente-surface-muted)]">
                      <div
                        className="h-full rounded-full bg-[var(--cliente-primary)]"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </PanelCard>

        {/* Desempenho da Equipe */}
        <PanelCard className="overflow-hidden p-0">
          <div className="border-b border-[var(--cliente-border)] p-4">
            <SectionHeader
              eyebrow="Time comercial"
              title="Conversão por responsável"
              subtitle="Atendimentos ativos, oportunidades e fechamentos por pessoa."
            />
          </div>

          {team.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="Sem dados de equipe no período"
                description="Distribua conversas e clientes para comparar resultados por vendedor."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--cliente-card-text-soft)]">
                    <th className="px-4 py-2.5">Responsável</th>
                    <th className="px-3 py-2.5 text-right">Chats ativos</th>
                    <th className="px-3 py-2.5 text-right">Clientes</th>
                    <th className="px-3 py-2.5 text-right">Vendas</th>
                    <th className="px-4 py-2.5 text-right">Conversão</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cliente-border)]">
                  {team.map((member) => (
                    <tr key={member.ownerId} className="hover:bg-[var(--cliente-surface-muted)]">
                      <td className="px-4 py-2.5">
                        <p className="font-semibold text-[var(--cliente-card-text)]">{member.ownerName}</p>
                        {member.overdueChats > 0 ? (
                          <p className="text-[11px] text-[var(--cliente-warning)]">
                            {member.overdueChats} aguardando retorno
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                        {member.activeChats}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                        {member.totalLeads}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-[var(--cliente-card-text)]">
                        {member.wonLeads}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-[var(--cliente-success)]">
                        {percent(member.winRate || 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelCard>
      </div>

      {/* Atribuição por Campanha / Canal */}
      <PanelCard className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cliente-border)] p-4">
          <SectionHeader
            eyebrow="Aquisição"
            title="Origem das vendas e retorno de anúncios"
            subtitle="Quais campanhas e canais geraram leads qualificados, reuniões e vendas reais."
          />

          <div className="flex items-center gap-0.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-0.5">
            <button
              type="button"
              onClick={() => setAttribView("campaign")}
              className={
                attribView === "campaign"
                  ? "rounded-[6px] bg-[var(--cliente-card)] px-2.5 py-1 text-[12px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                  : "rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-[var(--cliente-card-text-muted)]"
              }
            >
              Por campanha
            </button>
            <button
              type="button"
              onClick={() => setAttribView("channel")}
              className={
                attribView === "channel"
                  ? "rounded-[6px] bg-[var(--cliente-card)] px-2.5 py-1 text-[12px] font-semibold text-[var(--cliente-card-text)] shadow-xs"
                  : "rounded-[6px] px-2.5 py-1 text-[12px] font-medium text-[var(--cliente-card-text-muted)]"
              }
            >
              Por canal
            </button>
          </div>
        </div>

        {attributionRows.length === 0 ? (
          <div className="p-8">
            <EmptyState
              title="Sem campanhas atribuídas no período"
              description="Conecte Meta Ads ou Google Ads em Campanhas para cruzar investimento com vendas fechadas."
              action={
                <Link
                  href="/cliente/painel/campanhas"
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[12.5px] font-medium text-[var(--cliente-card-text)]"
                >
                  Abrir Campanhas
                </Link>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--cliente-card-text-soft)]">
                  <th className="px-4 py-2.5">{attribView === "campaign" ? "Campanha" : "Canal"}</th>
                  <th className="px-3 py-2.5 text-right">Investido</th>
                  <th className="px-3 py-2.5 text-right">Leads</th>
                  <th className="px-3 py-2.5 text-right">Qualificados</th>
                  <th className="px-3 py-2.5 text-right">Vendas</th>
                  <th className="px-4 py-2.5 text-right">CPL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cliente-border)]">
                {attributionRows.map((row) => (
                  <tr key={row.key} className="hover:bg-[var(--cliente-surface-muted)]">
                    <td className="px-4 py-2.5 font-semibold text-[var(--cliente-card-text)]">{row.label}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                      {row.spend > 0 ? currency(row.spend) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text)]">
                      {row.lastTouchLeads}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                      {row.qualifiedLeads}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-[var(--cliente-success)]">
                      {row.wonLeads}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                      {row.cpl > 0 ? currency(row.cpl) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelCard>
    </div>
  );
}
