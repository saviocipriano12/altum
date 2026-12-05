"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  FileInput,
  Instagram,
  MessageCircle,
  Plug,
  Plus,
  RefreshCw,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { AcquisitionReport } from "./components/acquisition-report";
import { campaignOperatorHref, campaignProviders, type CampaignRange } from "@/lib/client-campaign-coverage";
import { fetchInboxJson } from "@/lib/inbox-request";
import {
  ClientActionButton,
  EmptyState,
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

function formatDate(value?: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function ClienteCampanhasPage() {
  const { tenant } = useClienteTenant();
  return <CampaignWorkspace key={JSON.stringify([tenant?.tenantId, tenant?.userId])} />;
}

function CampaignWorkspace() {
  const { tenant, hasCapability } = useClienteTenant();
  const params = useSearchParams();
  const tenantId = tenant?.tenantId;
  const canManage = hasCapability("manage_automations");
  const canSyncCampaigns = hasCapability("manage_channels") || hasCapability("manage_automations");
  const canDraftAds = hasCapability("manage_channels") && hasCapability("manage_settings");
  const canReadMetrics = hasCapability("view_metrics");
  const currentDays = params.get("dias") === "7" ? 7 : 30;
  const [days, setDays] = useState<CampaignRange>(currentDays);
  const [refreshCode, setRefreshCode] = useState(0);

  const [loading, setLoading] = useState(true);
  const [syncingCampaigns, setSyncingCampaigns] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState<Campaign[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [outboundAvailable, setOutboundAvailable] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const [conversionHealth, setConversionHealth] = useState<ConversionHealthResponse | null>(null);
  const [formsPayload, setFormsPayload] = useState<CaptureFormsPayload | null>(null);
  const loadRequest = useRef<AbortController | null>(null);
  const syncRequest = useRef<AbortController | null>(null);

  useEffect(() => { setDays(currentDays); }, [currentDays]);

  function selectDays(next: CampaignRange) {
    setDays(next);
    const url = new URL(window.location.href);
    url.searchParams.set("dias", String(next));
    window.history.replaceState(null, "", url);
  }

  const loadData = useCallback(async () => {
    if (!tenantId) return;
    loadRequest.current?.abort();
    const controller = new AbortController();
    loadRequest.current = controller;
    setLoading(true);
    setSourceErrors([]);
    const base = `/api/tenant/${encodeURIComponent(tenantId)}`;
    const read = async <T,>(path: string, update: (payload: T) => void, source: string, clear: () => void) => {
      try {
        const { response, payload } = await fetchInboxJson<T>(signal => authedFetch(base + path, {
          signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
        }), 15_000);
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) clear();
        if (!response.ok) throw new Error(source);
        update(payload);
      } catch {
        if (!controller.signal.aborted) setSourceErrors(current => [...current, source]);
      }
    };
    const outbound = read<{ items?: Campaign[]; runs?: RunItem[] }>("/outbound-campaigns", payload => {
      if (!Array.isArray(payload.items) || !Array.isArray(payload.runs)) throw new Error("WhatsApp");
      setItems(payload.items);
      setRuns(payload.runs);
      setOutboundAvailable(true);
    }, "disparos do WhatsApp", () => {
      setItems([]);
      setRuns([]);
      setOutboundAvailable(false);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    await Promise.all([outbound,
      read<CaptureFormsPayload>("/capture/forms", payload => {
        if (!Array.isArray(payload.forms)) throw new Error("Formulários");
        setFormsPayload(payload);
      }, "formulários", () => setFormsPayload(null)),
      read<ConversionHealthResponse>("/campaigns/conversions/health", payload => {
        if (!payload.summary) throw new Error("Conversões");
        setConversionHealth(payload);
      }, "rastreamento", () => setConversionHealth(null)),
    ]);
  }, [tenantId]);

  useEffect(() => {
    void loadData();
    return () => { loadRequest.current?.abort(); syncRequest.current?.abort(); };
  }, [loadData]);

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
    if (!tenantId || !canSyncCampaigns || syncRequest.current) return;
    const controller = new AbortController();
    syncRequest.current = controller;
    setSyncingCampaigns(true);
    setError(null);
    setNotice(null);
    try {
      const { response, payload } = await fetchInboxJson<{ error?: string; synced?: number; failed?: number }>(signal => authedFetch(
        `/api/tenant/${encodeURIComponent(tenantId)}/campaigns/sync`, { method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days }) }), 45_000);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(payload.error || "Falha ao sincronizar anúncios.");
        return;
      }
      setRefreshCode(value => value + 1);
      await loadData();
      if (!controller.signal.aborted) setNotice(payload.failed ? `Sincronização parcial · ${payload.synced || 0} fontes atualizadas e ${payload.failed} com falha.`
        : payload.synced ? `${payload.synced} fontes de anúncios atualizadas.` : "Nenhuma fonte de anúncios foi atualizada.");
    } catch {
      if (!controller.signal.aborted) setError("Não foi possível confirmar a sincronização. Atualize os resultados para conferir as fontes disponíveis.");
    } finally {
      syncRequest.current = null;
      if (!controller.signal.aborted) setSyncingCampaigns(false);
    }
  }

  const pixelReady = (conversionHealth?.summary?.ready || 0) > 0;

  return (
    <div className="client-daily-page space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[clamp(1.65rem,4vw,2.2rem)] font-semibold leading-tight tracking-[-0.04em]">Campanhas</h1>
        <div className="flex flex-wrap items-center gap-2">
            {canManage || canDraftAds ? <details className="relative">
              <summary data-v4-solid="" className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-xl bg-[var(--cliente-primary)] px-3 text-sm font-semibold text-white [&::-webkit-details-marker]:hidden"><Plus aria-hidden="true" className="h-4 w-4" /> Criar campanha</summary>
              <div className="absolute left-0 z-20 mt-2 grid w-52 gap-1 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-2 shadow-md sm:left-auto sm:right-0">
                {canManage ? <Link href="/cliente/painel/disparos" className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm hover:bg-[var(--cliente-surface-muted)]">WhatsApp</Link> : null}
                {canDraftAds ? campaignProviders.map(provider => <Link key={provider.id} href={campaignOperatorHref(provider.id, days, tenantId)} className="inline-flex min-h-11 items-center rounded-lg px-2 text-sm hover:bg-[var(--cliente-surface-muted)]">{provider.label}</Link>) : null}
              </div>
            </details> : null}
            {canSyncCampaigns ? (
              <ClientActionButton
                type="button"
                variant="secondary"
                disabled={syncingCampaigns}
                onClick={() => void handleSyncPaidCampaigns()}
              >
                <RefreshCw aria-hidden="true" className={syncingCampaigns ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                Sincronizar anúncios
              </ClientActionButton>
            ) : null}

        </div>
      </header>

      {sourceErrors.length ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--cliente-border)] p-3 text-sm">
        <p role="status">Não foi possível atualizar {sourceErrors.join(", ")}.</p>
        <ClientActionButton type="button" onClick={() => void loadData()}>Atualizar fontes</ClientActionButton>
      </div> : null}

      {error ? (
        <div role="alert" className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-danger)_28%,var(--cliente-border))] bg-[var(--cliente-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 py-2.5 text-[13px] text-[var(--cliente-card-text)]">
          {notice}
        </div>
      ) : null}

      {tenantId ? <AcquisitionReport tenantId={tenantId} canRead={canReadMetrics} canManage={hasCapability("manage_channels")} days={days}
        onDays={selectDays} refreshCode={refreshCode} /> : null}

      <StatStrip items={[
        { label: "Envios WhatsApp", value: outboundAvailable ? String(sentMessages) : "—", detail: outboundAvailable ? "Última rodada de cada campanha" : undefined },
        { label: "Formulários ativos", value: formsPayload ? String(activeForms) : "—", detail: formsPayload ? `${formSubmissions} entradas registradas` : undefined },
      ]} />

      <Link href={`/cliente/painel/campanhas/rastreamento${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ""}`}
        className="flex min-h-11 flex-wrap items-center gap-2 text-sm font-semibold text-[var(--cliente-card-text)]">
        Rastreamento de conversões
        <StateBadge label={pixelReady ? "Conectado" : conversionHealth ? "Configuração pendente" : "A confirmar"} tone={pixelReady ? "success" : "neutral"} />
      </Link>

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
          {outboundAvailable ? <StateBadge label={String(items.length)} tone="success" /> : null}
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
          {formsPayload ? <StateBadge label={String(activeForms)} tone="info" /> : null}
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
          <StateBadge label="Conexões" tone="neutral" />
        </Link>
      </div>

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

            {loading && !outboundAvailable ? <p role="status" className="p-5 text-sm">Carregando disparos…</p>
              : !outboundAvailable ? <p className="p-5 text-sm">Não foi possível consultar os disparos.</p>
              : runs.length === 0 ? (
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
  );
}
