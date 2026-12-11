"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BarChart3, CheckCircle2, DollarSign, Images, Loader2, MousePointerClick, Pause, RefreshCw, Sparkles, Target } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, MetricCard, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { AdsOperatorNav } from "../components/ads-operator-nav";
import { CampaignAiBox } from "../components/campaign-ai-box";
import { MetaActionBuilder } from "../components/meta-action-builder";
import { AdsActionReview } from "../components/ads-action-review";
import { CAMPAIGN_RANGES, campaignOperatorRange, campaignRangeDates } from "@/lib/client-campaign-coverage";
import { metaAccountMatches, metaReviewDetails, type MetaReviewDetails } from "@/lib/client-meta-review";
import { fetchInboxJson } from "@/lib/inbox-request";

type Channel = { id: string; name: string; accountId: string; ready: boolean };
type Row = { id: string; name: string; campaignId?: string; campaignName?: string; adSetId?: string; adSetName?: string; status: string; impressions: number; clicks: number; spend: number; leads: number; ctr: number; cpc: number; frequency: number; roas: number };
type Recommendation = { id: string; severity: "high" | "medium" | "opportunity"; title: string; detail: string; evidence: string[]; nextAction?: { tool: string; arguments: Record<string, unknown> } };
type Report = { accountId: string; channelId: string; currency: string; from: string; to: string; campaigns: Row[]; adSets: Row[]; ads: Row[]; totals: { campaigns: number; impressions: number; clicks: number; spend: number; leads: number; purchaseValue: number; ctr: number; cpc: number; cpl: number; roas: number }; recommendations: Recommendation[] };
type Payload = { rangeDays: number; channels: Channel[]; reports: Array<{ channelId: string; generatedAt: string | null; report: Report | null; isLatest?: boolean }> };
type Tab = "campaigns" | "adSets" | "ads";
type Review = {
  tool: string; args: Record<string, unknown>; channelId: string; generatedAt: string;
  details: MetaReviewDetails;
};

const tabs: Array<{ id: Tab; label: string }> = [{ id: "campaigns", label: "Campanhas" }, { id: "adSets", label: "Conjuntos" }, { id: "ads", label: "Anúncios e criativos" }];
const money = (value: number, currency = "BRL") => value.toLocaleString("pt-BR", { style: "currency", currency });
const number = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

function updateMetaLocation(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(null, "", url);
}

function performance(row: Row) {
  if (row.spend > 0 && row.leads === 0) return { label: "Atenção", tone: "danger" as const, detail: "Há gasto sem lead no período." };
  if (row.roas >= 2) return { label: "Bom retorno", tone: "success" as const, detail: "O retorno está saudável." };
  if (row.frequency >= 4) return { label: "Criativo cansando", tone: "warning" as const, detail: "A frequência pede revisão do criativo." };
  return { label: "Em observação", tone: "neutral" as const, detail: "Acompanhe antes de ampliar o investimento." };
}

export default function MetaAdsOperatorPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <MetaAdsOperator key={tenant.tenantId} tenantId={tenant.tenantId}
    canRead={hasCapability("view_metrics")} canSync={hasCapability("manage_channels")}
    canDraft={hasCapability("manage_channels") && hasCapability("manage_settings")} />;
}

function MetaAdsOperator({ tenantId, canRead, canSync, canDraft }: {
  tenantId: string; canRead: boolean; canSync: boolean; canDraft: boolean;
}) {
  const params = useSearchParams();
  const incomingDays = campaignOperatorRange(params.get("dias"));
  const operatorUrl = `/api/tenant/${encodeURIComponent(tenantId)}/growth/meta-ads/operator`;
  const [payload, setPayload] = useState<Payload | null>(null);
  const [channelId, setChannelId] = useState(params.get("conta") || "");
  const [rangeDays, setRangeDays] = useState<ReturnType<typeof campaignOperatorRange>>(incomingDays);
  useEffect(() => { setRangeDays(incomingDays); }, [incomingDays]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [tab, setTab] = useState<Tab>(() => tabs.find(item => item.id === params.get("nivel"))?.id || "campaigns");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [createdDraft, setCreatedDraft] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);

  const readReports = useCallback(async (controller: AbortController) => {
    const { response, payload: data } = await fetchInboxJson<Payload & { error?: string }>(signal =>
      authedFetch(`${operatorUrl}?rangeDays=${rangeDays}`, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }));
    if (!response.ok || data.rangeDays !== rangeDays || !Array.isArray(data.channels) || !Array.isArray(data.reports)) {
      throw new Error(data.error || "Falha ao carregar o Meta Ads.");
    }
    return data;
  }, [operatorUrl, rangeDays]);

  const load = useCallback(async () => {
    if (!canRead) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const data = await readReports(controller);
      if (controller.signal.aborted) return;
      setPayload(data);
      setChannelId(current => current || data.channels[0]?.id || "");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Falha ao carregar o Meta Ads.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [canRead, readReports]);

  useEffect(() => {
    void load();
    return () => { request.current?.abort(); mutation.current?.abort(); };
  }, [load]);
  const channel = payload?.channels.find(item => item.id === channelId);
  const accountMissing = Boolean(channelId && payload && !channel);
  const reviewPage = `/cliente/painel/configuracoes/mcp?${new URLSearchParams({
    tenantId, origem: "meta", dias: String(rangeDays), conta: channel?.id || "", nivel: tab,
  })}`;
  const selectedPeriod = payload?.rangeDays === rangeDays;
  const periodLoading = Boolean(payload && !selectedPeriod && !error);
  const saved = selectedPeriod ? payload?.reports.find(item => item.channelId === channel?.id && item.report
    && channel && metaAccountMatches(channel.accountId, item.report.accountId)) : undefined;
  const report = saved?.report || null;
  const requestedDates = campaignRangeDates(rangeDays);
  const otherPeriod = report && (report.from !== requestedDates.from || report.to !== requestedDates.to);
  const allowDraft = Boolean(canDraft && channel?.ready && saved?.generatedAt && saved.isLatest !== false
    && report && !otherPeriod);
  const busy = syncing || drafting;
  const rows = report?.[tab] || [];
  const activeCampaigns = report?.campaigns.filter((item) => item.status === "ACTIVE").length || 0;
  const verdict = !report ? null : report.totals.spend > 0 && report.totals.leads === 0
    ? { title: "O investimento ainda não gerou leads", detail: "Revise público, oferta, página e criativos antes de aumentar a verba.", tone: "danger" as const }
    : report.totals.roas >= 2
      ? { title: "As campanhas estão trazendo retorno", detail: "Priorize as campanhas vencedoras e acompanhe a frequência dos criativos.", tone: "success" as const }
      : { title: "Há resultado, mas ainda existe espaço para otimizar", detail: "Comece pelas decisões sugeridas e pelas campanhas com gasto sem retorno.", tone: "warning" as const };

  async function sync() {
    if (!channel?.ready || !canSync || mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setSyncing(true); setError(null); setNotice(null);
    try {
      const { response, payload: data } = await fetchInboxJson<{ ok?: boolean; error?: string; report?: Report; generatedAt?: string }>(signal =>
        authedFetch(operatorUrl, { method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channelId: channel.id, rangeDays }) }), 35_000);
      if (controller.signal.aborted) return;
      const updated = data.report;
      if (!response.ok || !data.ok || !updated || !data.generatedAt || updated.channelId !== channel.id
        || !metaAccountMatches(channel.accountId, updated.accountId)) {
        throw new Error(data.error || "A atualização da conta ainda não foi confirmada. Confira a conexão e os dados salvos.");
      }
      const latest = await readReports(controller);
      if (controller.signal.aborted) return;
      setPayload(latest);
      const entry = latest.reports.find(item => item.channelId === channel.id && item.report
        && metaAccountMatches(channel.accountId, item.report.accountId));
      if (!entry?.report || !entry.generatedAt || entry.generatedAt === saved?.generatedAt
        || !latest.channels.some(item => item.id === channel.id && item.ready && metaAccountMatches(channel.accountId, item.accountId))) {
        throw new Error("A Meta respondeu, mas o relatório salvo ainda não foi confirmado. Confira os dados desta conta.");
      }
      setNotice(entry.report.from === requestedDates.from && entry.report.to === requestedDates.to
        ? "Dados atualizados diretamente do Meta Ads." : "A conta enviou dados de outro período.");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Falha ao consultar o Meta Ads.");
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setSyncing(false);
    }
  }

  function openReview(tool: string, args: Record<string, unknown>) {
    if (!allowDraft || !channel || !saved?.generatedAt || !report || mutation.current) return;
    const details = metaReviewDetails(tool, args, report);
    if (!details || (typeof args.adAccountId === "string" && !metaAccountMatches(channel.accountId, args.adAccountId))) {
      setError("Esta ação precisa de um alvo válido na conta selecionada. Atualize os dados e tente de novo.");
      return;
    }
    setReviewError(null);
    setUncertain(false);
    setCreatedDraft(null);
    setReview({ tool, args, channelId: channel.id, generatedAt: saved.generatedAt, details });
  }

  async function createDraft() {
    if (!review || !allowDraft || !channel || uncertain || createdDraft || mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setDrafting(true);
    setReviewError(null);
    let submitted = false;
    try {
      const latest = await readReports(controller);
      if (controller.signal.aborted) return;
      setPayload(latest);
      const activeAccount = latest.channels.find(item => item.id === review.channelId);
      const snapshot = latest.reports.find(item => item.channelId === review.channelId && item.report
        && metaAccountMatches(channel.accountId, item.report.accountId));
      const verifiedReport = snapshot?.report;
      const current = verifiedReport && metaReviewDetails(review.tool, review.args, verifiedReport);
      if (!activeAccount?.ready || !metaAccountMatches(channel.accountId, activeAccount.accountId)
        || !verifiedReport || snapshot?.isLatest === false || snapshot?.generatedAt !== review.generatedAt || verifiedReport.from !== requestedDates.from
        || verifiedReport.to !== requestedDates.to || !current || current.before !== review.details.before || current.after !== review.details.after) {
        setReview(null);
        setError("A conta ou os dados mudaram. Confira o relatório atualizado antes de preparar a ação de novo.");
        return;
      }
      submitted = true;
      const { response, payload: data } = await fetchInboxJson<{ ok?: boolean; error?: string; draftId?: string; status?: string }>(signal =>
        authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/mcp/drafts`, { method: "POST", signal: AbortSignal.any([signal, controller.signal]),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: review.tool, arguments: {
            reason: "Ação preparada no Operador Meta Ads.", evidence: ["Conta conferida no relatório da Cyprian."], ...review.args,
            platform: "meta_ads", adAccountId: verifiedReport.accountId,
          } }) }));
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        submitted = false;
        throw new Error(data.error || "O rascunho foi recusado. Confira a conta e a mudança.");
      }
      if (!response.ok || !data.ok || data.status !== "pending_review" || !data.draftId) throw new Error();
      setCreatedDraft(data.draftId);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (submitted) {
        setUncertain(true);
        setReviewError("O envio ficou sem confirmação. Confira as aprovações antes de criar outro rascunho.");
      } else {
        setReviewError(cause instanceof Error && cause.message ? cause.message : "Não foi possível conferir o relatório. Tente novamente.");
      }
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setDrafting(false);
    }
  }

  if (!canRead) return <div className="client-daily-page space-y-4"><AdsOperatorNav active="meta" days={rangeDays} tenantId={tenantId} />
    <PanelCard className="p-5"><h1 className="text-xl font-semibold">Meta Ads</h1><p className="mt-2 text-sm">Peça acesso aos relatórios de anúncios a um administrador da empresa.</p></PanelCard>
  </div>;

  if (loading) return <div role="status" className="flex min-h-[50vh] items-center justify-center gap-2"><Loader2 aria-hidden="true" className="h-6 w-6 animate-spin" /> Consultando suas contas…</div>;

  return (
    <div className="client-daily-page space-y-4">
      <AdsOperatorNav active="meta" days={rangeDays} tenantId={tenantId} />
      <h1 className="text-2xl font-semibold">Meta Ads</h1>
      <div className="relative z-10 lg:sticky lg:top-[86px]">
        <PanelCard className="p-3">
          <div className="grid items-end gap-2 sm:flex sm:flex-wrap">
            {payload?.channels.length ? <label className="min-w-0 text-sm font-medium sm:max-w-72">
              Conta de anúncios
              <select aria-label="Conta de anúncios" value={channelId} disabled={busy} className="client-input mt-1 block min-h-11 w-full rounded-lg border px-2 text-sm"
                onChange={event => {
                  const next = event.target.value;
                  setChannelId(next);
                  setTab("campaigns");
                  setError(null);
                  setNotice(null);
                  updateMetaLocation({ conta: next, nivel: null });
                }}>
                {accountMissing ? <option value={channelId} disabled>Conta indisponível</option> : null}
                {payload.channels.map(item => <option key={item.id} value={item.id}>{item.name}{item.accountId ? ` · ${item.accountId}` : ""}</option>)}
              </select>
            </label> : null}
            <label className="text-sm font-medium">Período
              <select aria-label="Período do Meta Ads" value={rangeDays} disabled={busy} className="client-input mt-1 block min-h-11 w-full rounded-lg border px-2 text-sm"
                onChange={event => {
                  const days = campaignOperatorRange(event.target.value);
                  setRangeDays(days);
                  setReview(null);
                  setNotice(null);
                  updateMetaLocation({ dias: String(days) });
                }}>
                {CAMPAIGN_RANGES.map(days => <option key={days} value={days}>{days} dias</option>)}
              </select>
            </label>
            {canSync && channel?.ready ? <ClientActionButton tone="primary" disabled={periodLoading || busy} onClick={() => void sync()}>
              {syncing ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
              {syncing ? "Consultando a Meta…" : "Atualizar dados"}
            </ClientActionButton> : null}
            {channel && !channel.ready ? <p className="self-center text-sm">Conexão a revisar</p> : null}
            {channel && !canDraft ? <p className="self-center text-sm text-[var(--cliente-card-text-muted)]">Acesso para consulta</p> : null}
          </div>
        </PanelCard>
      </div>

      {error ? <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-700">
        <p role="alert">{error}</p>{!selectedPeriod ? <ClientActionButton type="button" className="mt-2" onClick={() => void load()}>Tentar novamente</ClientActionButton> : null}
      </div> : null}
      {periodLoading ? <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">Carregando o período selecionado…</p> : null}
      {notice ? <p role="status" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{notice}</p> : null}
      {otherPeriod ? <p role="status" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">Os números abaixo vêm do relatório salvo de {report.from.split("-").reverse().join("/")} a {report.to.split("-").reverse().join("/")}. O período selecionado ainda não foi atualizado.</p> : null}
      {canDraft && channel?.ready && saved?.isLatest === false && !otherPeriod
        ? <p role="status" className="text-sm text-[var(--cliente-card-text-muted)]">Atualize os dados deste período para preparar alterações.</p> : null}
      {accountMissing && payload?.channels.length ? <PanelCard tone="warning" className="p-5">
        <h2 className="font-semibold">A conta do link está indisponível nesta empresa</h2>
        <p className="mt-2 text-sm">Escolha uma conta de anúncios para ver o relatório e as ações disponíveis.</p>
      </PanelCard> : payload && !channel?.ready ? <PanelCard tone="warning" className="p-5">
        <h2 className="font-semibold">{channel ? "Revise a conexão desta conta" : "Conecte uma conta Meta Ads"}</h2>
        {canSync ? <Link href={`/cliente/painel/configuracoes/canais?tenantId=${encodeURIComponent(tenantId)}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold underline">
          Abrir configurações <ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link> : <p className="mt-2 text-sm">Peça a um administrador para configurar a conta de anúncios.</p>}
      </PanelCard> : null}
      {selectedPeriod && channel?.ready && !report ? <PanelCard className="p-5"><Images aria-hidden="true" className="h-6 w-6" />
        <h2 className="mt-2 font-semibold">Esta conta ainda não tem um relatório disponível</h2>
        <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{canSync ? "Use Atualizar dados para consultar a Meta." : "Peça a um administrador para atualizar os dados."}</p>
      </PanelCard> : null}

      {report ? <>
        <PanelCard tone={verdict?.tone} className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4"><div className="flex gap-3"><span className="rounded-2xl bg-white/65 p-3">{verdict?.tone === "success" ? <CheckCircle2 className="h-6 w-6 text-emerald-600" /> : <AlertTriangle className="h-6 w-6 text-amber-600" />}</span><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--cliente-card-text-soft)]">Leitura rápida do período</p><h2 className="mt-1 text-lg font-extrabold">{verdict?.title}</h2><p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">{verdict?.detail}</p></div></div><a href="#decisions" className="inline-flex items-center gap-2 text-sm font-bold text-[var(--cliente-primary)]">Ver o que fazer <ArrowRight className="h-4 w-4" /></a></div>
        </PanelCard>
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard label="Investimento" value={money(report.totals.spend, report.currency)} icon={DollarSign} trend={`${activeCampaigns} campanha(s) ativa(s)`} tone="brand" />
          <MetricCard label="Leads gerados" value={number(report.totals.leads)} icon={Target} trend={`Custo por lead ${money(report.totals.cpl, report.currency)}`} tone="success" />
          <MetricCard label="Retorno sobre anúncios" value={`${number(report.totals.roas)}x`} icon={BarChart3} trend={`${money(report.totals.purchaseValue, report.currency)} em compras`} tone="ai" />
          <MetricCard label="Interesse nos anúncios" value={`${number(report.totals.ctr)}%`} icon={MousePointerClick} trend={`${number(report.totals.clicks)} cliques`} />
        </section>

        <PanelCard className="min-w-0 overflow-hidden">
          <div className="border-b border-[var(--cliente-border)] p-4">
            <h2 className="text-lg font-semibold">Campanhas, conjuntos e anúncios</h2>
            <div role="group" aria-label="Nível de análise" className="mt-3 flex flex-wrap gap-1">
              {tabs.map(item => <ClientActionButton key={item.id} type="button" aria-pressed={tab === item.id}
                tone={tab === item.id ? "primary" : undefined} onClick={() => {
                  setTab(item.id);
                  updateMetaLocation({ nivel: item.id });
                }}>
                {item.label} <span>{report[item.id].length}</span>
              </ClientActionButton>)}
            </div>
          </div>
          {rows.length ? <>
            <ul className="divide-y divide-[var(--cliente-border)] md:hidden">
              {rows.map(item => {
                const health = performance(item);
                return <li key={item.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0"><p className="break-words font-semibold">{item.name}</p>
                      {item.campaignName || item.adSetName ? <p className="break-words text-xs text-[var(--cliente-card-text-muted)]">{[item.campaignName, item.adSetName].filter(Boolean).join(" · ")}</p> : null}
                    </div>
                    <StateBadge label={metaStatus(item.status)} tone={item.status === "ACTIVE" ? "success" : "neutral"} />
                  </div>
                  <p className="text-sm"><strong>{money(item.spend, report.currency)}</strong> investidos · {number(item.leads)} leads</p>
                  <p className="text-sm text-[var(--cliente-card-text-muted)]">{health.detail}</p>
                  <details>
                    <summary className="cursor-pointer py-2 text-sm font-medium">Mais métricas</summary>
                    <p className="text-sm">CTR {number(item.ctr)}% · Frequência {number(item.frequency)} · Retorno {number(item.roas)}x</p>
                  </details>
                  <MetaRowAction item={item} tab={tab} allowed={allowDraft} busy={busy} onReview={openReview} />
                </li>;
              })}
            </ul>
            <div className="hidden overflow-x-auto md:block"><table className="min-w-full text-sm">
              <caption className="sr-only">Resultados de {tabs.find(item => item.id === tab)?.label}</caption>
              <thead><tr className="border-b border-[var(--cliente-border)] text-left text-xs text-[var(--cliente-card-text-muted)]">
                {['Nome', 'Leitura', 'Estado', 'Gasto', 'Leads', 'CTR', 'Frequência', 'Retorno', 'Ações'].map(label => <th key={label} scope="col" className="p-3">{label}</th>)}
              </tr></thead>
              <tbody>{rows.map(item => {
                const health = performance(item);
                return <tr key={item.id} className="border-b border-[var(--cliente-border)] align-top last:border-0">
                  <th scope="row" className="p-3 text-left"><p className="font-semibold">{item.name}</p>
                    {item.campaignName || item.adSetName ? <p className="mt-1 text-xs font-normal">{[item.campaignName, item.adSetName].filter(Boolean).join(" · ")}</p> : null}</th>
                  <td className="p-3"><StateBadge label={health.label} tone={health.tone} /><p className="mt-1 text-xs">{health.detail}</p></td>
                  <td className="p-3"><StateBadge label={metaStatus(item.status)} tone={item.status === "ACTIVE" ? "success" : "neutral"} /></td>
                  <td className="p-3">{money(item.spend, report.currency)}</td>
                  <td className="p-3">{number(item.leads)}</td>
                  <td className="p-3">{number(item.ctr)}%</td>
                  <td className="p-3">{number(item.frequency)}</td>
                  <td className="p-3">{number(item.roas)}x</td>
                  <td className="p-3"><MetaRowAction item={item} tab={tab} allowed={allowDraft} busy={busy} onReview={openReview} /></td>
                </tr>;
              })}</tbody>
            </table></div>
          </> : <p className="p-5 text-sm text-[var(--cliente-card-text-muted)]">O relatório salvo não retornou itens neste nível.</p>}
        </PanelCard>

        <PanelCard className="p-5 md:p-6">
          <div id="decisions" className="scroll-mt-24">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-[var(--cliente-ai)]" /><h2 className="text-lg font-extrabold">O que merece atenção agora</h2></div><p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">Cada sugestão mostra o motivo e permite preparar a ação com segurança.</p></div><a href="#campaign-ai" className="text-sm font-bold text-[var(--cliente-ai)]">Perguntar à Cyprian</a></div>
            <div className="mt-4 grid gap-3 lg:grid-cols-2">{report.recommendations.length ? report.recommendations.map((item) => <article key={item.id} className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4"><div className="flex items-start justify-between gap-3"><div><StateBadge label={item.severity === "high" ? "Prioridade alta" : item.severity === "opportunity" ? "Oportunidade" : "Revisar"} tone={item.severity === "high" ? "danger" : item.severity === "opportunity" ? "success" : "warning"} /><h3 className="mt-2 font-bold">{item.title}</h3></div>{item.severity === "high" ? <AlertTriangle className="h-5 w-5 shrink-0 text-rose-500" /> : null}</div><p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">{item.detail}</p><p className="mt-2 text-xs text-[var(--cliente-card-text-soft)]">{item.evidence.join(" · ")}</p>{item.nextAction && allowDraft ? <button type="button" disabled={busy} onClick={() => { if (item.nextAction) openReview(item.nextAction.tool, item.nextAction.arguments); }} className="mt-3 inline-flex items-center gap-2 text-xs font-bold text-[var(--cliente-primary)]"><Sparkles aria-hidden="true" className="h-3.5 w-3.5" /> Revisar ação</button> : null}</article>) : <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">Nenhum alerta relevante pelos critérios atuais. Continue acompanhando o resultado e a frequência.</div>}</div>
          </div>
        </PanelCard>

        {allowDraft ? <MetaActionBuilder key={channel?.id} campaigns={report.campaigns} adSets={report.adSets} busy={busy} onSubmit={openReview} /> : null}

        <CampaignAiBox tenantId={tenantId} platform="Meta Ads" campaigns={report.campaigns.map((item) => ({ id: item.id, name: item.name, context: `estado ${item.status}; gasto ${money(item.spend, report.currency)}; leads ${number(item.leads)}; CTR ${number(item.ctr)}%; frequência ${number(item.frequency)}; ROAS ${number(item.roas)}x` }))} />

      </> : null}
      {review && channel ? <AdsActionReview platform="Meta Ads" account={`${channel.name} · ${channel.accountId}`}
        details={review.details} busy={drafting} error={reviewError} uncertain={uncertain}
        sent={Boolean(createdDraft)} approvalsHref={createdDraft ? `${reviewPage}&draft=${encodeURIComponent(createdDraft)}` : reviewPage}
        onClose={() => setReview(null)} onSubmit={() => void createDraft()} /> : null}
    </div>
  );
}

function metaStatus(status: string) {
  if (status === "ACTIVE") return "Ativo";
  if (status === "PAUSED") return "Pausado";
  if (status === "ARCHIVED") return "Arquivado";
  return status || "Sem estado";
}

function MetaRowAction({ item, tab, allowed, busy, onReview }: {
  item: Row; tab: Tab; allowed: boolean; busy: boolean; onReview: (tool: string, args: Record<string, unknown>) => void;
}) {
  if (allowed && tab === "campaigns" && item.status === "ACTIVE") {
    return <ClientActionButton type="button" disabled={busy} onClick={() => onReview("draft_campaign_pause", { campaignId: item.id })}>
      <Pause aria-hidden="true" className="h-3.5 w-3.5" /> Pausar
    </ClientActionButton>;
  }
  if (allowed && tab === "adSets" && (item.status === "ACTIVE" || item.status === "PAUSED")) {
    const pause = item.status === "ACTIVE";
    return <ClientActionButton type="button" disabled={busy}
      onClick={() => onReview("draft_meta_ad_set_status", { campaignId: item.campaignId, adSetId: item.id, status: pause ? "PAUSED" : "ACTIVE" })}>
      {pause ? "Pausar" : "Ativar"}
    </ClientActionButton>;
  }
  return <a href="#campaign-ai" className="inline-flex min-h-11 items-center text-sm font-medium underline">Analisar</a>;
}
