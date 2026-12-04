"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BarChart3, Bot, CheckCircle2, Copy, DollarSign, ExternalLink, Loader2, MousePointerClick, RefreshCw, Search, Sparkles, Target } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, MetricCard, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { AdsOperatorNav } from "../components/ads-operator-nav";
import { CampaignAiBox } from "../components/campaign-ai-box";
import { campaignOperatorRange, campaignRangeDates, sameCampaignAccount } from "@/lib/client-campaign-coverage";
import { fetchInboxJson } from "@/lib/inbox-request";
import type { GoogleAdsOperatorReport as Report, GoogleAdsRecommendation as Recommendation } from "@/lib/server/growth/google-ads-operator";

type Channel = { id: string; name: string; accountId: string; status: string; connectionStatus: string; ready: boolean };
type Payload = { channels: Channel[]; reports: Array<{ id: string; channelId: string; generatedAt: string | null; report: Report | null }> };
type Tab = "campaigns" | "keywords" | "terms" | "ads";

const statusLabels: Record<string, string> = { ENABLED: "Ativa", PAUSED: "Pausada", REMOVED: "Removida", GOOD: "Boa", EXCELLENT: "Excelente", AVERAGE: "Media", POOR: "Baixa" };
const matchLabels: Record<string, string> = { EXACT: "Exata", PHRASE: "Frase", BROAD: "Ampla" };
const tabsByLevel = { campaigns: "Campanhas", keywords: "Palavras-chave", terms: "Termos pesquisados", ads: "Anúncios" } as const;

function compact(value: number) { return value.toLocaleString("pt-BR", { maximumFractionDigits: 1 }); }
function money(value: number, currency = "BRL") { return value.toLocaleString("pt-BR", { style: "currency", currency }); }
function when(value: string | null) { return value ? new Date(value).toLocaleString("pt-BR") : "Ainda nao atualizado"; }
function severityTone(value: Recommendation["severity"]): "danger" | "warning" | "success" { return value === "high" ? "danger" : value === "opportunity" ? "success" : "warning"; }

function googleTab(value: string | null): Tab {
  return value === "keywords" || value === "terms" || value === "ads" ? value : "campaigns";
}

function updateGoogleLocation(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(null, "", url);
}

export default function GoogleAdsOperatorPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <GoogleAdsOperator key={tenant.tenantId} tenantId={tenant.tenantId} canRead={hasCapability("view_metrics")}
    canSync={hasCapability("manage_channels")} canDraft={hasCapability("manage_channels") && hasCapability("manage_settings")} />;
}

function GoogleAdsOperator({ tenantId, canRead, canSync, canDraft }: {
  tenantId: string; canRead: boolean; canSync: boolean; canDraft: boolean;
}) {
  const params = useSearchParams();
  const incomingDays = campaignOperatorRange(params.get("dias"));
  const operatorUrl = `/api/tenant/${encodeURIComponent(tenantId)}/growth/google-ads/operator`;
  const [payload, setPayload] = useState<Payload | null>(null);
  const [channelId, setChannelId] = useState(params.get("conta") || "");
  const [rangeDays, setRangeDays] = useState<ReturnType<typeof campaignOperatorRange>>(incomingDays);
  useEffect(() => { setRangeDays(incomingDays); }, [incomingDays]);
  const [tab, setTab] = useState<Tab>(() => googleTab(params.get("nivel")));
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [builder, setBuilder] = useState("campaign");
  const [builderName, setBuilderName] = useState("");
  const [builderCampaignId, setBuilderCampaignId] = useState("");
  const [builderAdGroupId, setBuilderAdGroupId] = useState("");
  const [builderBudget, setBuilderBudget] = useState(50);
  const [builderHeadlines, setBuilderHeadlines] = useState("");
  const [builderDescriptions, setBuilderDescriptions] = useState("");
  const [builderUrl, setBuilderUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reportRead = useRef<AbortController | null>(null);
  const synchronization = useRef<AbortController | null>(null);
  const drafting = useRef<AbortController | null>(null);

  const readReports = useCallback(async (controller: AbortController) => {
    const { response, payload: data } = await fetchInboxJson<Payload & { error?: string }>(signal =>
      authedFetch(operatorUrl, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }));
    if (!response.ok || !Array.isArray(data.channels) || !Array.isArray(data.reports)) {
      throw new Error(data.error || "Falha ao carregar o Google Ads.");
    }
    return data;
  }, [operatorUrl]);

  const load = useCallback(async () => {
    if (!canRead) return;
    reportRead.current?.abort();
    const controller = new AbortController();
    reportRead.current = controller;
    setLoading(true);
    setError(null);
    try {
      const data = await readReports(controller);
      if (controller.signal.aborted) return;
      setPayload(data);
      setChannelId((current) => current || data.channels[0]?.id || "");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Falha ao carregar o Google Ads.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [canRead, readReports]);

  useEffect(() => {
    void load();
    return () => { reportRead.current?.abort(); synchronization.current?.abort(); drafting.current?.abort(); };
  }, [load]);
  const selectedChannel = payload?.channels.find(item => item.id === channelId);
  const accountMissing = Boolean(channelId && payload && !selectedChannel);
  const saved = payload?.reports.find(item => item.channelId === selectedChannel?.id && item.report
    && selectedChannel && sameCampaignAccount("google-ads", selectedChannel.accountId, item.report.accountId));
  const report = saved?.report || null;
  const requestedDates = campaignRangeDates(rangeDays);
  const otherPeriod = report && (report.from !== requestedDates.from || report.to !== requestedDates.to);
  const canPrepare = Boolean(canDraft && selectedChannel?.ready && saved?.generatedAt && report && !otherPeriod);
  const currency = report?.currency;

  function cancelSynchronization() {
    synchronization.current?.abort();
    synchronization.current = null;
    setSyncing(false);
  }

  function selectAccount(next: string) {
    cancelSynchronization();
    setChannelId(next);
    setTab("campaigns");
    setBuilder("campaign");
    setBuilderName("");
    setBuilderCampaignId("");
    setBuilderAdGroupId("");
    setBuilderBudget(50);
    setBuilderHeadlines("");
    setBuilderDescriptions("");
    setBuilderUrl("");
    setError(null);
    setNotice(null);
    updateGoogleLocation({ conta: next, nivel: null });
  }

  async function sync() {
    if (!selectedChannel?.ready || !canSync || synchronization.current || drafting.current) return;
    const controller = new AbortController();
    synchronization.current = controller;
    setSyncing(true); setError(null); setNotice(null);
    try {
      const { response, payload: data } = await fetchInboxJson<{ ok?: boolean; error?: string; report?: Report }>(signal =>
        authedFetch(operatorUrl, { method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId: selectedChannel.id, rangeDays }) }), 35_000);
      if (controller.signal.aborted) return;
      if (!response.ok || !data.ok || data.report?.channelId !== selectedChannel.id
        || !sameCampaignAccount("google-ads", selectedChannel.accountId, data.report.accountId)) {
        throw new Error(data.error || "A consulta ao Google Ads ainda não foi confirmada.");
      }
      const latest = await readReports(controller);
      if (controller.signal.aborted) return;
      setPayload(latest);
      const entry = latest.reports.find(item => item.channelId === selectedChannel.id && item.report
        && sameCampaignAccount("google-ads", selectedChannel.accountId, item.report.accountId));
      if (!entry?.report || !entry.generatedAt || entry.generatedAt === saved?.generatedAt
        || !latest.channels.some(item => item.id === selectedChannel.id && item.ready && sameCampaignAccount("google-ads", selectedChannel.accountId, item.accountId))) {
        throw new Error("O Google respondeu, mas o relatório salvo ainda não foi confirmado.");
      }
      setNotice(entry.report.from === requestedDates.from && entry.report.to === requestedDates.to
        ? "Dados atualizados diretamente do Google Ads." : "O relatório retornado corresponde a outro período.");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Falha ao consultar o Google Ads.");
    } finally {
      if (synchronization.current === controller) {
        synchronization.current = null;
        setSyncing(false);
      }
    }
  }

  async function copyForAi(item: Recommendation) {
    const action = item.nextAction ? `Use a ferramenta ${item.nextAction.tool} com estes argumentos: ${JSON.stringify(item.nextAction.arguments)}.` : "Analise esta recomendacao e proponha o proximo passo sem executar mudancas automaticamente.";
    await navigator.clipboard.writeText(`Na empresa selecionada da Cyprian, avalie: ${item.title}. Evidencias: ${item.evidence.join("; ")}. ${action}`);
    setNotice("Instrucao copiada. Cole no ChatGPT, Codex ou Claude conectado ao MCP da Cyprian.");
  }

  async function createDraft(item: Recommendation) {
    if (item.nextAction) await createManualDraft(item.nextAction.tool, item.nextAction.arguments, item.id);
  }

  async function createManualDraft(tool: string, args: Record<string, unknown>, loadingId = "builder") {
    if (!report || !selectedChannel || !canPrepare || drafting.current || synchronization.current) return;
    if (typeof args.adAccountId === "string" && !sameCampaignAccount("google-ads", report.accountId, args.adAccountId)) {
      setError("A ação não corresponde à conta selecionada. Atualize o relatório antes de tentar de novo.");
      return;
    }
    const controller = new AbortController();
    drafting.current = controller;
    setDraftingId(loadingId); setError(null); setNotice(null);
    try {
      const { response, payload: data } = await fetchInboxJson<{ ok?: boolean; error?: string; draftId?: string; status?: string }>(signal =>
        authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/mcp/drafts`, {
          method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool, arguments: {
            reason: "Ação preparada no Operador Google Ads.", evidence: ["Conta conferida no relatório da Cyprian."], ...args,
            platform: "google_ads", adAccountId: report.accountId,
          } }),
        }));
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        setError(data.error || "O rascunho foi recusado.");
        return;
      }
      if (!response.ok || !data.ok || data.status !== "pending_review" || !data.draftId) throw new Error();
      window.location.assign(`/cliente/painel/configuracoes/mcp?${new URLSearchParams({ tenantId, draft: data.draftId })}`);
    } catch {
      if (!controller.signal.aborted) setError("O envio ficou sem confirmação. Confira as aprovações antes de criar outro rascunho.");
    } finally {
      drafting.current = null;
      if (!controller.signal.aborted) setDraftingId(null);
    }
  }

  function submitBuilder() {
    if (builder === "campaign") return void createManualDraft("draft_google_campaign_create", { name: builderName, dailyBudget: builderBudget, channelType: "SEARCH" });
    if (builder === "group") return void createManualDraft("draft_google_ad_group_create", { campaignId: builderCampaignId, name: builderName });
    if (builder === "bidding") return void createManualDraft("draft_google_bidding_strategy", { campaignId: builderCampaignId, strategy: "MAXIMIZE_CONVERSIONS" });
    return void createManualDraft("draft_google_responsive_search_ad", { campaignId: builderCampaignId, adGroupId: builderAdGroupId, headlines: builderHeadlines.split("\n").map((item) => item.trim()).filter(Boolean), descriptions: builderDescriptions.split("\n").map((item) => item.trim()).filter(Boolean), finalUrls: [builderUrl] });
  }

  const counts = { campaigns: report?.campaigns.length || 0, keywords: report?.keywords.length || 0,
    terms: report?.searchTerms.length || 0, ads: report?.ads.length || 0 };
  const tabs = (Object.keys(tabsByLevel) as Tab[]).map(id => ({ id, label: tabsByLevel[id], count: counts[id] }));
  const conversionsMeasured = Boolean(report && report.totals.conversions > 0);
  const verdict = !report ? null : report.totals.spend > 0 && report.totals.conversions === 0
    ? { title: "Nenhuma conversão registrada neste relatório", detail: "Confira se a conta está medindo conversões e se o Google já processou os dados do período.", tone: "warning" as const }
    : report.totals.roas >= 2
      ? { title: "As campanhas estão trazendo retorno", detail: "Proteja as campanhas vencedoras e amplie o investimento com controle.", tone: "success" as const }
      : { title: "Há resultado, mas ainda existe espaço para otimizar", detail: "Comece pelas decisões sugeridas e pelos termos que consomem verba sem converter.", tone: "warning" as const };

  if (!canRead) return <div className="client-daily-page space-y-4"><AdsOperatorNav active="google" days={rangeDays} tenantId={tenantId} />
    <PanelCard className="p-5"><h1 className="text-xl font-semibold">Google Ads</h1><p className="mt-2 text-sm">Peça acesso aos relatórios de anúncios a um administrador da empresa.</p></PanelCard>
  </div>;

  if (loading) return <div role="status" className="flex min-h-[50vh] items-center justify-center gap-2">
    <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" /> Consultando suas contas…
  </div>;
  return <div className="client-daily-page space-y-4">
    <AdsOperatorNav active="google" days={rangeDays} tenantId={tenantId} />
    <section className="rounded-[22px] border border-[#4285F4]/20 bg-[linear-gradient(135deg,color-mix(in_srgb,#4285F4_11%,var(--cliente-card)),var(--cliente-card)_58%,color-mix(in_srgb,var(--cliente-ai)_8%,var(--cliente-card)))] p-5 shadow-[var(--cliente-shadow-soft)]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl"><div className="flex flex-wrap gap-2"><StateBadge label="Google Ads" tone="info" /><StateBadge label={selectedChannel?.ready ? "Conta pronta" : "Conexao pendente"} tone={selectedChannel?.ready ? "success" : "warning"} /><StateBadge label="Mudancas com aprovacao" tone="ai" /></div><h1 className="mt-3 text-2xl font-extrabold text-[var(--cliente-card-text)]">Operador de campanhas Google Ads</h1><p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Veja campanha, busca, palavra-chave e anuncio no mesmo lugar. A Cyprian encontra oportunidades e prepara a acao para a IA, mantendo a aprovacao humana antes de alterar a conta.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {payload?.channels.length ? <select aria-label="Conta Google Ads" value={channelId} disabled={Boolean(draftingId)} onChange={event => selectAccount(event.target.value)} className="client-input min-h-11 min-w-0 max-w-full rounded-lg border px-2 text-sm">
            {accountMissing ? <option value={channelId} disabled>Conta indisponível</option> : null}
            {payload.channels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}{channel.accountId ? ` · ${channel.accountId}` : ""}</option>)}
          </select> : null}
          <select aria-label="Período do Google Ads" value={rangeDays} disabled={Boolean(draftingId)} onChange={event => {
            const next = campaignOperatorRange(event.target.value);
            cancelSynchronization();
            setRangeDays(next);
            setError(null);
            setNotice(null);
            updateGoogleLocation({ dias: String(next) });
          }} className="client-input min-h-11 rounded-lg border px-2 text-sm">
            <option value={7}>7 dias</option><option value={14}>14 dias</option><option value={30}>30 dias</option>
          </select>
          {canSync && selectedChannel?.ready ? <ClientActionButton tone="primary" onClick={() => void sync()} disabled={syncing || Boolean(draftingId)}>
            {syncing ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
            {syncing ? "Consultando o Google…" : "Consultar Google"}
          </ClientActionButton> : null}
        </div>
      </div>
    </section>

    {error ? <div className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm"><p role="alert">{error}</p>
      {!payload ? <ClientActionButton type="button" className="mt-2" onClick={() => void load()}>Tentar novamente</ClientActionButton> : null}
    </div> : null}
    {notice ? <p role="status" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{notice}</p> : null}
    {otherPeriod ? <p role="status" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">Os números abaixo vêm do relatório salvo de {report.from.split("-").reverse().join("/")} a {report.to.split("-").reverse().join("/")}. O período selecionado ainda não foi atualizado.</p> : null}
    {accountMissing && payload?.channels.length ? <PanelCard tone="warning" className="p-5">
      <h2 className="font-semibold">A conta do link está indisponível nesta empresa</h2>
      <p className="mt-2 text-sm">Escolha uma conta de anúncios para consultar os dados.</p>
    </PanelCard> : payload && !selectedChannel?.ready ? <PanelCard tone="warning" className="p-5">
      <h2 className="font-semibold">{selectedChannel ? "Revise a conexão desta conta" : "Conecte uma conta Google Ads"}</h2>
      {canSync ? <Link href={`/cliente/painel/configuracoes/canais?tenantId=${encodeURIComponent(tenantId)}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium underline">Abrir canais <ExternalLink aria-hidden="true" className="h-4 w-4" /></Link>
        : <p className="mt-2 text-sm">Peça a um administrador para configurar a conta de anúncios.</p>}
    </PanelCard> : null}
    {selectedChannel?.ready && !report ? <PanelCard className="p-5">
      <Search aria-hidden="true" className="h-6 w-6" />
      <h2 className="mt-2 font-semibold">Esta conta ainda não tem um relatório disponível</h2>
      <p className="mt-1 text-sm">{canSync ? "Use Consultar Google para buscar o primeiro relatório." : "Peça a um administrador para atualizar os dados."}</p>
    </PanelCard> : null}

    {report ? <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[var(--cliente-card-text-muted)]"><span>Janela {report.from.split("-").reverse().join("/")} a {report.to.split("-").reverse().join("/")}</span><span>Atualizado em {when(saved?.generatedAt || null)}</span></div>
      <PanelCard tone={verdict?.tone} className="p-5 md:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div className="flex gap-3"><span className="rounded-2xl bg-white/65 p-3">{verdict?.tone === "success" ? <CheckCircle2 className="h-6 w-6 text-emerald-600" /> : <AlertTriangle className="h-6 w-6 text-amber-600" />}</span><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Leitura rápida do período</p><h2 className="mt-1 text-lg font-extrabold">{verdict?.title}</h2><p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{verdict?.detail}</p></div></div><a href="#decisions" className="inline-flex items-center gap-2 text-sm font-bold text-[var(--cliente-primary)]">Ver o que fazer <ArrowRight className="h-4 w-4" /></a></div></PanelCard>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Investimento" value={money(report.totals.spend, currency)} icon={DollarSign} trend={`${report.totals.activeCampaigns} de ${report.totals.campaigns} campanhas ativas`} tone="brand" />
        <MetricCard label="Conversões" value={compact(report.totals.conversions)} icon={Target}
          trend={conversionsMeasured ? `Custo por conversão ${money(report.totals.cpa, currency)}` : "Nenhuma registrada neste relatório"} tone="success" />
        <MetricCard label="Retorno sobre anúncios" value={conversionsMeasured && report.totals.spend > 0 ? `${compact(report.totals.roas)}x` : "—"}
          icon={BarChart3} trend={conversionsMeasured ? `${money(report.totals.conversionValue, currency)} em valor` : "Aguardando conversões medidas"} tone="ai" />
        <MetricCard label="Cliques" value={compact(report.totals.clicks)} icon={MousePointerClick} trend={`CTR ${compact(report.totals.ctr)}% · CPC ${money(report.totals.cpc, currency)}`} tone="neutral" />
      </section>

      {canPrepare ? <PanelCard className="p-5 md:p-6"><div className="flex items-center gap-2"><Bot className="h-5 w-5 text-[var(--cliente-ai)]" /><h2 className="text-lg font-extrabold">Preparar nova ação</h2></div><p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">A acao nasce como rascunho e so chega ao Google depois da revisao e aprovacao.</p><div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4"><label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Tipo<select value={builder} onChange={(event) => setBuilder(event.target.value)} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm text-[var(--cliente-card-text)]"><option value="campaign">Nova campanha de pesquisa</option><option value="group">Novo grupo de anuncios</option><option value="ad">Novo anuncio responsivo</option><option value="bidding">Maximizar conversoes</option></select></label>{builder !== "campaign" ? <label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Campanha<select aria-label="Campanha da nova ação" value={builderCampaignId} onChange={(event) => { setBuilderCampaignId(event.target.value); setBuilderAdGroupId(""); }} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm text-[var(--cliente-card-text)]"><option value="">Selecione</option>{report.campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : null}{builder === "campaign" || builder === "group" ? <label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Nome<input value={builderName} onChange={(event) => setBuilderName(event.target.value)} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm text-[var(--cliente-card-text)]" /></label> : null}{builder === "campaign" ? <label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">Orcamento diario<input type="number" min={1} value={builderBudget} onChange={(event) => setBuilderBudget(Number(event.target.value))} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm text-[var(--cliente-card-text)]" /></label> : null}{builder === "ad" ? <><label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">ID do grupo<input value={builderAdGroupId} onChange={(event) => setBuilderAdGroupId(event.target.value)} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm" /></label><label className="text-xs font-bold text-[var(--cliente-card-text-soft)]">URL final<input value={builderUrl} onChange={(event) => setBuilderUrl(event.target.value)} placeholder="https://" className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm" /></label><label className="text-xs font-bold text-[var(--cliente-card-text-soft)] md:col-span-2">Titulos, um por linha<textarea value={builderHeadlines} onChange={(event) => setBuilderHeadlines(event.target.value)} rows={4} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm" /></label><label className="text-xs font-bold text-[var(--cliente-card-text-soft)] md:col-span-2">Descricoes, uma por linha<textarea value={builderDescriptions} onChange={(event) => setBuilderDescriptions(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2.5 text-sm" /></label></> : null}</div><ClientActionButton tone="ai" className="mt-4" onClick={submitBuilder} disabled={Boolean(draftingId) || syncing}>{draftingId === "builder" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Criar rascunho para revisao</ClientActionButton></PanelCard> : null}

      <PanelCard className="p-5 md:p-6">
        <div id="decisions" className="scroll-mt-24"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-[var(--cliente-ai)]" /><h2 className="text-lg font-extrabold">O que merece atenção agora</h2></div><p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">Cada sugestão mostra o motivo e permite preparar a ação com segurança.</p></div><a href="#campaign-ai" className="inline-flex items-center gap-2 text-xs font-bold text-[var(--cliente-ai)]"><Bot className="h-4 w-4" /> Perguntar à Cyprian</a></div>
        <div className="mt-5 grid gap-3 xl:grid-cols-2">
          {report.recommendations.length ? report.recommendations.slice(0, 12).map((item) => <article key={item.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4"><div className="flex items-start justify-between gap-3"><div><StateBadge label={item.severity === "high" ? "Atencao alta" : item.severity === "opportunity" ? "Oportunidade" : "Revisar"} tone={severityTone(item.severity)} /><h3 className="mt-2 text-sm font-bold text-[var(--cliente-card-text)]">{item.title}</h3></div>{item.severity === "high" ? <AlertTriangle className="h-5 w-5 shrink-0 text-rose-500" /> : <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />}</div><p className="mt-2 text-sm leading-5 text-[var(--cliente-card-text-muted)]">{item.detail}</p><p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">{item.evidence.join(" · ")}</p><div className="mt-3 flex flex-wrap gap-3">{item.nextAction && canPrepare ? <button type="button" disabled={Boolean(draftingId) || syncing} onClick={() => void createDraft(item)} className="inline-flex items-center gap-2 text-xs font-bold text-[var(--cliente-primary)] disabled:opacity-60">{draftingId === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Criar rascunho</button> : null}<button type="button" onClick={() => void copyForAi(item)} className="inline-flex items-center gap-2 text-xs font-bold text-[var(--cliente-ai)]"><Copy className="h-3.5 w-3.5" /> Enviar para outra IA</button></div></article>) : <div className="xl:col-span-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-800">Nenhum alerta pelos criterios atuais. Continue acompanhando a janela e a receita atribuida.</div>}
        </div></div>
      </PanelCard>

      <CampaignAiBox key={channelId} tenantId={tenantId} platform="Google Ads" campaigns={report.campaigns.map((item) => ({ id: item.id, name: item.name, context: `estado ${item.status}; gasto ${money(item.spend, currency)}; conversões ${compact(item.conversions)}; CTR ${compact(item.ctr)}%; CPA ${money(item.cpa, currency)}; ROAS ${compact(item.roas)}x` }))} />

      <PanelCard className="overflow-hidden">
        <div className="flex gap-1 overflow-x-auto border-b border-[var(--cliente-border)] p-2">{tabs.map((item) => <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => { setTab(item.id); updateGoogleLocation({ nivel: item.id }); }} className={`whitespace-nowrap rounded-xl px-3 py-2 text-xs font-bold ${tab === item.id ? "bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]" : "text-[var(--cliente-card-text-muted)] hover:bg-[var(--cliente-surface-muted)]"}`}>{item.label} <span className="ml-1 opacity-65">{item.count}</span></button>)}</div>
        <div className="overflow-x-auto">
          {tab === "campaigns" ? <table className="min-w-full text-left text-sm"><thead><tr className="border-b border-[var(--cliente-border)] text-xs text-[var(--cliente-card-text-soft)]"><th className="p-4">Campanha</th><th className="p-4">Estado</th><th className="p-4 text-right">Orcamento/dia</th><th className="p-4 text-right">Gasto</th><th className="p-4 text-right">Cliques</th><th className="p-4 text-right">Conversoes</th><th className="p-4 text-right">ROAS</th></tr></thead><tbody>{report.campaigns.map((item) => <tr key={item.id} className="border-b border-[var(--cliente-border)] last:border-0"><td className="p-4"><p className="font-bold">{item.name}</p><p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{item.channelType}</p></td><td className="p-4"><StateBadge label={statusLabels[item.status] || item.status} tone={item.status === "ENABLED" ? "success" : "neutral"} /></td><td className="p-4 text-right">{money(item.dailyBudget, currency)}</td><td className="p-4 text-right font-semibold">{money(item.spend, currency)}</td><td className="p-4 text-right">{compact(item.clicks)}</td><td className="p-4 text-right">{compact(item.conversions)}</td><td className="p-4 text-right font-bold">{compact(item.roas)}x</td></tr>)}</tbody></table> : null}
          {tab === "keywords" ? <table className="min-w-full text-left text-sm"><thead><tr className="border-b border-[var(--cliente-border)] text-xs text-[var(--cliente-card-text-soft)]"><th className="p-4">Palavra-chave</th><th className="p-4">Campanha / grupo</th><th className="p-4">Correspondencia</th><th className="p-4 text-right">Qualidade</th><th className="p-4 text-right">Gasto</th><th className="p-4 text-right">Conversoes</th><th className="p-4"></th></tr></thead><tbody>{report.keywords.map((item) => <tr key={item.criterionId} className="border-b border-[var(--cliente-border)] last:border-0"><td className="p-4 font-bold">{item.text}</td><td className="p-4"><p>{item.campaignName}</p><p className="text-xs text-[var(--cliente-card-text-soft)]">{item.adGroupName}</p></td><td className="p-4">{matchLabels[item.matchType] || item.matchType}</td><td className="p-4 text-right">{item.qualityScore ? `${item.qualityScore}/10` : "—"}</td><td className="p-4 text-right">{money(item.spend, currency)}</td><td className="p-4 text-right">{compact(item.conversions)}</td><td className="p-4 text-right">{canPrepare && item.status === "ENABLED" ? <button type="button" disabled={Boolean(draftingId) || syncing} onClick={() => void createManualDraft("draft_google_keyword_pause", { campaignId: item.campaignId, adGroupId: item.adGroupId, criterionId: item.criterionId }, `keyword-${item.criterionId}`)} className="text-xs font-bold text-rose-600">Pausar</button> : null}</td></tr>)}</tbody></table> : null}
          {tab === "terms" ? <table className="min-w-full text-left text-sm"><thead><tr className="border-b border-[var(--cliente-border)] text-xs text-[var(--cliente-card-text-soft)]"><th className="p-4">Busca feita pela pessoa</th><th className="p-4">Campanha / grupo</th><th className="p-4 text-right">Cliques</th><th className="p-4 text-right">Gasto</th><th className="p-4 text-right">Conversoes</th></tr></thead><tbody>{report.searchTerms.map((item, index) => <tr key={`${item.term}-${index}`} className="border-b border-[var(--cliente-border)] last:border-0"><td className="p-4 font-bold">{item.term}</td><td className="p-4"><p>{item.campaignName}</p><p className="text-xs text-[var(--cliente-card-text-soft)]">{item.adGroupName}</p></td><td className="p-4 text-right">{compact(item.clicks)}</td><td className="p-4 text-right">{money(item.spend, currency)}</td><td className="p-4 text-right">{compact(item.conversions)}</td></tr>)}</tbody></table> : null}
          {tab === "ads" ? <div className="grid gap-3 p-4 lg:grid-cols-2">{report.ads.map((item) => <article key={item.id} className="rounded-2xl border border-[var(--cliente-border)] p-4"><div className="flex items-center justify-between gap-2"><div><p className="text-xs text-[var(--cliente-card-text-soft)]">{item.campaignName} · {item.adGroupName}</p><h3 className="mt-1 font-bold">{item.headlines[0] || `Anuncio ${item.id}`}</h3></div><StateBadge label={statusLabels[item.strength] || item.strength} tone={item.strength === "GOOD" || item.strength === "EXCELLENT" ? "success" : "warning"} /></div><p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{item.descriptions[0] || "Sem descricao responsiva retornada."}</p><div className="mt-3 flex flex-wrap gap-3 text-xs text-[var(--cliente-card-text-soft)]"><span>{compact(item.impressions)} impressoes</span><span>{compact(item.clicks)} cliques</span><span>{money(item.spend, currency)}</span><span>{compact(item.conversions)} conversoes</span></div></article>)}</div> : null}
        </div>
        {tab === "terms" && report.coverage.searchTermsExcludePerformanceMax ? <p className="border-t border-[var(--cliente-border)] p-4 text-xs text-[var(--cliente-card-text-soft)]">O relatorio de termos pesquisados do Google nao cobre campanhas Performance Max.</p> : null}
      </PanelCard>
    </> : null}
  </div>;
}
