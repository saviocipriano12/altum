"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileInput,
  Instagram,
  Loader2,
  MessageCircle,
  Plug,
  Plus,
  RefreshCw,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  EmptyState,
  PageHeader,
  PanelCard,
  SectionHeader,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";

type CampaignStatus = "draft" | "active" | "paused";

type Campaign = {
  id: string;
  name: string;
  status: CampaignStatus;
  channel: "whatsapp";
  lastRunAt?: string | null;
  lastRunSummary?: {
    sent: number;
    skipped: number;
    failed: number;
    totalMatched: number;
  } | null;
};

type RunItem = {
  id: string;
  campaignId: string;
  campaignName: string;
  createdAt?: string | null;
  summary: {
    sent: number;
    skipped: number;
    failed: number;
    totalMatched: number;
  };
};

type PaidCampaign = {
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

type MetricsSummary = {
  traffic?: {
    spend: number;
    leads: number;
    cpl: number;
  };
  commercialAttribution?: {
    byCampaign?: PaidCampaign[];
  };
};

type ConversionHealthResponse = {
  summary?: {
    total: number;
    ready: number;
    failedRecent: number;
    processedRecent: number;
  };
};

type CaptureFormsPayload = {
  forms?: Array<{
    id: string;
    name: string;
    status?: string;
    submissionsCount?: number;
  }>;
};

function money(value?: number | null) {
  return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function ClienteCampanhasPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const canManage = hasCapability("manage_automations");
  const canSyncCampaigns = hasCapability("manage_channels") || hasCapability("manage_automations");

  const [loading, setLoading] = useState(true);
  const [syncingCampaigns, setSyncingCampaigns] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState<Campaign[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [metrics, setMetrics] = useState<MetricsSummary | null>(null);
  const [conversionHealth, setConversionHealth] = useState<ConversionHealthResponse | null>(null);
  const [formsPayload, setFormsPayload] = useState<CaptureFormsPayload | null>(null);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    setLoading(true);
    setError(null);
    try {
      const campaignsRes = await authedFetch(`/api/tenant/${tenant.tenantId}/outbound-campaigns`);
      const campaignsPayload = (await campaignsRes.json()) as {
        items?: Campaign[];
        runs?: RunItem[];
        error?: string;
      };
      if (!campaignsRes.ok) {
        setError(campaignsPayload.error || "Falha ao carregar campanhas.");
        setItems([]);
        setRuns([]);
        return;
      }
      setItems(campaignsPayload.items || []);
      setRuns(campaignsPayload.runs || []);

      void Promise.all([
        authedFetch(`/api/tenant/${tenant.tenantId}/metrics-summary?rangeDays=30`),
        authedFetch(`/api/tenant/${tenant.tenantId}/capture/forms`),
        authedFetch(`/api/tenant/${tenant.tenantId}/campaigns/conversions/health`),
      ])
        .then(async ([metricsRes, formsRes, healthRes]) => {
          const [metricsData, formsData, healthData] = await Promise.all([
            metricsRes.json().catch(() => null) as Promise<MetricsSummary | null>,
            formsRes.json().catch(() => null) as Promise<CaptureFormsPayload | null>,
            healthRes.json().catch(() => null) as Promise<ConversionHealthResponse | null>,
          ]);
          if (metricsRes.ok) setMetrics(metricsData);
          if (formsRes.ok) setFormsPayload(formsData);
          if (healthRes.ok) setConversionHealth(healthData);
        })
        .catch(() => undefined);
    } catch {
      setError("Falha ao carregar campanhas.");
    } finally {
      setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const paidCampaigns = useMemo(
    () => metrics?.commercialAttribution?.byCampaign || [],
    [metrics?.commercialAttribution?.byCampaign]
  );
  const paidSales = useMemo(
    () => paidCampaigns.reduce((sum, item) => sum + Number(item.wonLeads || 0), 0),
    [paidCampaigns]
  );
  const sentMessages = useMemo(
    () => items.reduce((sum, item) => sum + Number(item.lastRunSummary?.sent || 0), 0),
    [items]
  );
  const activeForms = useMemo(
    () => formsPayload?.forms?.filter((f) => f.status === "active").length || 0,
    [formsPayload?.forms]
  );
  const formSubmissions = useMemo(
    () => formsPayload?.forms?.reduce((sum, f) => sum + Number(f.submissionsCount || 0), 0) || 0,
    [formsPayload?.forms]
  );

  async function handleSyncPaidCampaigns() {
    if (!tenant?.tenantId || !canSyncCampaigns) return;
    setSyncingCampaigns(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/campaigns/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: 30 }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; synced?: number };
      if (!res.ok) {
        setError(payload.error || "Falha ao sincronizar anúncios.");
        return;
      }
      await loadData();
      setNotice(`Anúncios sincronizados (${payload.synced || 0} fonte(s) revisadas).`);
    } catch {
      setError("Falha ao sincronizar anúncios.");
    } finally {
      setSyncingCampaigns(false);
    }
  }

  const pixelReady = (conversionHealth?.summary?.ready || 0) > 0;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Campanhas"
        title="Aquisição, anúncios e disparos"
        subtitle="Acompanhe anúncios pagos, páginas de captura e disparos ativos de WhatsApp em uma única mesa."
        badge={
          <StateBadge
            label={pixelReady ? "Conversões conectadas" : "Sem pixel ativo"}
            tone={pixelReady ? "success" : "neutral"}
          />
        }
        actions={
          <>
            {canSyncCampaigns ? (
              <ClientActionButton
                type="button"
                variant="secondary"
                disabled={syncingCampaigns}
                onClick={() => void handleSyncPaidCampaigns()}
              >
                <RefreshCw className={syncingCampaigns ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                Sincronizar anúncios
              </ClientActionButton>
            ) : null}

            {canManage ? (
              <Link
                href="/cliente/painel/disparos"
                data-v4-solid=""
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 text-[12.5px] font-medium text-white transition hover:brightness-95"
              >
                <Plus className="h-3.5 w-3.5" />
                Novo disparo WhatsApp
              </Link>
            ) : null}
          </>
        }
      />

      <StatStrip
        items={[
          {
            label: "Investimento (30d)",
            value: money(metrics?.traffic?.spend || 0),
            detail: metrics?.traffic?.cpl ? `CPL ${money(metrics.traffic.cpl)}` : undefined,
            tone: "info",
          },
          {
            label: "Leads de anúncios",
            value: String(metrics?.traffic?.leads || 0),
            tone: "success",
          },
          {
            label: "Vendas das campanhas",
            value: String(paidSales),
            tone: paidSales > 0 ? "success" : "neutral",
          },
          {
            label: "Envios WhatsApp",
            value: String(sentMessages),
            detail: `${items.length} campanha(s)`,
          },
          {
            label: "Formulários ativos",
            value: String(activeForms),
            detail: `${formSubmissions} entradas`,
          },
        ]}
      />

      {error ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,var(--cliente-border))] bg-[var(--cliente-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {notice}
        </div>
      ) : null}

      {/* Frentes rápidas de operação de aquisição */}
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <Link
          href="/cliente/painel/disparos"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <MessageCircle className="h-4 w-4 text-[var(--cliente-success)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Disparos WhatsApp</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Reativar base e ofertas</p>
            </div>
          </div>
          <StateBadge label={String(items.length)} tone="success" />
        </Link>

        <Link
          href="/cliente/painel/captacao"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <FileInput className="h-4 w-4 text-[var(--cliente-primary)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Formulários & Links</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Páginas de captura de leads</p>
            </div>
          </div>
          <StateBadge label={String(activeForms)} tone="info" />
        </Link>

        <Link
          href="/cliente/painel/automacao-instagram"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <Instagram className="h-4 w-4 text-[var(--cliente-ai)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Automação Instagram</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Comentários e DMs automáticas</p>
            </div>
          </div>
          <StateBadge label="Social" tone="ai" />
        </Link>

        <Link
          href="/cliente/painel/configuracoes/integracoes"
          className="flex items-center justify-between rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 transition hover:border-[var(--cliente-border-strong)]"
        >
          <div className="flex items-center gap-2.5">
            <Plug className="h-4 w-4 text-[var(--cliente-card-text-muted)]" />
            <div>
              <p className="text-[12.5px] font-semibold text-[var(--cliente-card-text)]">Meta & Google Ads</p>
              <p className="text-[11px] text-[var(--cliente-card-text-soft)]">Conectar contas de anúncio</p>
            </div>
          </div>
          <StateBadge label={pixelReady ? "Ativo" : "Conectar"} tone={pixelReady ? "success" : "warning"} />
        </Link>
      </div>

      {loading ? (
        <PanelCard className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--cliente-primary)]" />
        </PanelCard>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          {/* Tabela de Campanhas Pagas e UTMs */}
          <PanelCard className="overflow-hidden p-0">
            <div className="border-b border-[var(--cliente-border)] p-4">
              <SectionHeader
                eyebrow="Mídia paga & UTMs"
                title="Retorno por campanha (30 dias)"
                subtitle="Investimento cruzado com leads qualificados e vendas fechadas no CRM."
              />
            </div>

            {paidCampaigns.length === 0 ? (
              <div className="p-8">
                <EmptyState
                  title="Nenhuma campanha paga rastreada ainda"
                  description="Conecte Meta Ads ou Google Ads ou use links com UTM nos seus anúncios para ver o retorno aqui."
                  action={
                    <Link
                      href="/cliente/painel/configuracoes/integracoes"
                      className="inline-flex h-8 items-center rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-[12.5px] font-medium text-[var(--cliente-card-text)]"
                    >
                      Conectar contas de anúncio
                    </Link>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--cliente-card-text-soft)]">
                      <th className="px-4 py-2.5">Campanha</th>
                      <th className="px-3 py-2.5 text-right">Gasto</th>
                      <th className="px-3 py-2.5 text-right">Leads</th>
                      <th className="px-3 py-2.5 text-right">Qualif.</th>
                      <th className="px-3 py-2.5 text-right">Vendas</th>
                      <th className="px-4 py-2.5 text-right">CPL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--cliente-border)]">
                    {paidCampaigns.slice(0, 12).map((campaign) => (
                      <tr key={campaign.key} className="hover:bg-[var(--cliente-surface-muted)]">
                        <td className="max-w-[240px] px-4 py-2.5">
                          <p className="truncate font-semibold text-[var(--cliente-card-text)]">{campaign.label}</p>
                          <p className="text-[11px] text-[var(--cliente-card-text-soft)]">
                            {campaign.source || "UTM"}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                          {campaign.spend > 0 ? money(campaign.spend) : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text)]">
                          {campaign.lastTouchLeads}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                          {campaign.qualifiedLeads}
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-[var(--cliente-success)]">
                          {campaign.wonLeads}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-[var(--cliente-card-text-muted)]">
                          {campaign.cpl > 0 ? money(campaign.cpl) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelCard>

          {/* Disparos recentes de WhatsApp */}
          <PanelCard className="overflow-hidden p-0">
            <div className="border-b border-[var(--cliente-border)] p-4">
              <SectionHeader
                eyebrow="WhatsApp"
                title="Últimas rodadas de disparo"
                subtitle="Campanhas ativas para base de clientes."
                action={
                  <Link
                    href="/cliente/painel/disparos"
                    className="text-[12px] font-medium text-[var(--cliente-primary)] hover:underline"
                  >
                    Central de disparos
                  </Link>
                }
              />
            </div>

            {runs.length === 0 ? (
              <div className="p-8">
                <EmptyState
                  title="Nenhum disparo realizado"
                  description="Crie uma lista segmentada para reativar clientes ou divulgar novidades pelo WhatsApp."
                  action={
                    canManage ? (
                      <Link
                        href="/cliente/painel/disparos"
                        data-v4-solid=""
                        className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 text-[12.5px] font-medium text-white"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Criar disparo
                      </Link>
                    ) : null
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--cliente-border)]">
                {runs.slice(0, 8).map((run) => (
                  <div
                    key={run.id}
                    className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--cliente-surface-muted)]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-[var(--cliente-card-text)]">
                        {run.campaignName}
                      </p>
                      <p className="text-[11.5px] text-[var(--cliente-card-text-soft)]">
                        {formatDate(run.createdAt)} · {run.summary.totalMatched} elegíveis
                      </p>
                    </div>
                    <StateBadge label={`${run.summary.sent} enviados`} tone="success" />
                  </div>
                ))}
              </div>
            )}
          </PanelCard>
        </div>
      )}
    </div>
  );
}
