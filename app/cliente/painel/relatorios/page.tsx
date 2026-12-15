"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckSquare,
  ChevronRight,
  Clock3,
  Download,
  Loader2,
  MessageCircleMore,
  RefreshCw,
  Square,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  MetricCard,
  PanelCard,
} from "@/app/cliente/painel/components/ui";
import { normalizePipelineStageId } from "@/lib/pipeline";
import { crmPipelineDistribution } from "@/lib/crm-pipeline-view";
import { useTenantPipeline } from "../hooks/use-tenant-pipeline";
import { TenantPipelineNotice } from "../components/tenant-pipeline-notice";
import { agendaDateKey } from "@/lib/agenda-calendar";
import { fetchInboxJson } from "@/lib/inbox-request";
import { dailyReportHistoryHref } from "@/lib/client-daily-report";
import { hasTeamWideCommercialAccess } from "@/lib/commercial-record-access";
import { commercialReportRange, commercialReportSummary, reportNumber, reportPercent, type CommercialReportRange } from "@/lib/client-report-summary";
import { campaignAreaHref } from "@/lib/client-campaign-coverage";
import styles from "./commercial-reports.module.css";

type ReportSection = "overview" | "sellers" | "ads" | "conversations" | "leads" | "funnel";

type LeadItem = {
  id: string;
  nome?: string;
  owner?: string;
  ownerId?: string;
  pipelineStage?: string;
  stage?: string;
  heat?: string;
  potentialValue?: number;
};

type AttributionGroup = {
  key: string;
  label: string;
  source?: string | null;
  lastTouchLeads?: number;
  firstTouchLeads?: number;
  qualifiedLeads?: number;
  wonLeads?: number;
  meetings?: number;
  spend?: number;
  cpl?: number;
  campaignCount?: number | null;
};

type MetricsSummaryPayload = {
  rangeDays: CommercialReportRange;
  windows?: { current?: { start: string; end: string } };
  scope?: "team" | "own";
  metrics?: {
    conversionRate?: number;
    avgFirstResponseMinutes?: number;
    conversations?: number;
    wonLeads?: number;
    qualifiedLeads?: number;
    meetings?: number;
    totalLeads?: number;
    paidRevenue?: number;
  };
  traffic?: {
    impressions?: number;
    clicks?: number;
    spend?: number;
    leads?: number;
    cpl?: number;
  };
  operations?: {
    activeChats?: number;
    overdueChats?: number;
    unassignedChats?: number;
    awaitingReply?: number;
    teamPerformance?: Array<{
      ownerId?: string;
      ownerName?: string;
      activeChats?: number;
      pendingChats?: number;
      overdueChats?: number;
      avgFirstResponseMinutes?: number;
      responseSamples?: number;
      humanReplies?: number;
      handledChats?: number;
      awaitingReplyChats?: number;
      responseCoveragePct?: number;
      lastHumanReplyAt?: unknown;
      totalLeads?: number;
      wonLeads?: number;
      winRate?: number;
    }>;
  };
  commercialAttribution?: {
    byChannel?: AttributionGroup[];
    byCampaign?: AttributionGroup[];
  };
};

const REPORT_SECTIONS: Array<{ id: ReportSection; label: string; description: string }> = [
  { id: "overview", label: "Resumo executivo", description: "Resultado, leads e conversas." },
  { id: "sellers", label: "Vendedores", description: "Resultados por responsável." },
  { id: "ads", label: "Campanhas", description: "Investimento, contatos, CPL e vendas." },
  { id: "conversations", label: "Conversas", description: "Fila atual e pendências." },
  { id: "leads", label: "Leads", description: "Qualificados no período e carteira atual." },
  { id: "funnel", label: "Funil", description: "Oportunidades por etapa." },
];

function num(value: unknown) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

const brlFormat = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const countFormat = new Intl.NumberFormat("pt-BR");

function brl(value?: number) {
  return value === undefined ? "—" : brlFormat.format(value);
}

function count(value?: number) {
  return value === undefined ? "—" : countFormat.format(value);
}

function clean(value: unknown, max = 120) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function ownerKey(lead: LeadItem) {
  return clean(lead.ownerId || lead.owner, 100) || "unassigned";
}

function stageOf(lead: LeadItem) {
  return normalizePipelineStageId(lead.pipelineStage || lead.stage || "captado");
}

function reportDateLabel() {
  return new Date().toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function responseTimeLabel(minutes?: number, samples?: number) {
  if (!samples || minutes === undefined || !Number.isFinite(minutes)) return "Sem amostra";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  return `${(minutes / 60).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
}

function periodLabel(window?: { start: string; end: string }) {
  if (!window || !/^\d{4}-\d{2}-\d{2}$/.test(window.start) || !/^\d{4}-\d{2}-\d{2}$/.test(window.end)) return null;
  const format = (value: string) => value.split("-").reverse().join("/");
  return `${format(window.start)} a ${format(window.end)}`;
}

export default function ClienteRelatoriosPage() {
  const { tenant } = useClienteTenant();
  return <CommercialReports key={JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole])} />;
}

function CommercialReports() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const params = useSearchParams();
  const tenantId = tenant?.tenantId;
  const pipeline = useTenantPipeline(tenantId, tenant?.userId, hasModule("crm"));
  const workspaceName = tenant?.tenantName || tenant?.clientName || "Operação Cyprian";
  const range = commercialReportRange(params.get("rangeDays"));

  const [report, setReport] = useState<MetricsSummaryPayload>();
  const [portfolio, setPortfolio] = useState<{ items: LeadItem[]; hasMore: boolean; total: number | undefined }>();
  const [selectedSections, setSelectedSections] = useState<ReportSection[]>([
    "overview",
    "sellers",
    "ads",
    "conversations",
    "leads",
    "funnel",
  ]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ range: CommercialReportRange; message: string }>();
  const [portfolioError, setPortfolioError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const refreshAll = useCallback(() => setRefresh(current => current + 1), []);

  useEffect(() => {
    if (!tenantId) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void fetchInboxJson<MetricsSummaryPayload & { error?: string }>(signal => authedFetch(
      `/api/tenant/${encodeURIComponent(tenantId)}/metrics-summary?rangeDays=${range}`,
      { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" },
    ), 18_000).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) setReport(undefined);
      if (!response.ok || payload?.rangeDays !== range || !payload.metrics) {
        throw new Error(payload?.error || "Não foi possível carregar os resultados do período.");
      }
      setReport(payload);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError({ range, message: cause instanceof Error ? cause.message : "Não foi possível carregar o relatório." });
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [range, refresh, tenantId]);

  useEffect(() => {
    if (!tenantId) return;
    const controller = new AbortController();
    setPortfolioError(false);
    setPortfolio(undefined);
    void fetchInboxJson<{ items?: LeadItem[]; tenantId?: string; pagination?: { hasMore?: boolean; total?: number } }>(signal => authedFetch(
      `/api/tenant/${encodeURIComponent(tenantId)}/leads?view=compact&signals=deferred`,
      { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" },
    ), 15_000).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload?.items) || (payload.tenantId && payload.tenantId !== tenantId)) {
        throw new Error("Carteira indisponível.");
      }
      setPortfolio({ items: payload.items, hasMore: payload.pagination?.hasMore === true, total: reportNumber(payload.pagination?.total) });
    }).catch(() => {
      if (!controller.signal.aborted) {
        setPortfolio(undefined);
        setPortfolioError(true);
      }
    });
    return () => controller.abort();
  }, [refresh, tenantId]);

  const metrics = report?.rangeDays === range ? report : undefined;
  const currentError = error?.range === range ? error.message : null;
  const period = periodLabel(metrics?.windows?.current);
  const periodName = period || `Últimos ${range} dias`;
  const leads = portfolio?.items;
  const { paidRevenue, totalLeads, wonLeads, qualifiedLeads, conversion, activeChats, awaitingReply, overdueChats, unassignedChats } = commercialReportSummary(metrics);
  const campaignHref = campaignAreaHref("overview", range, tenantId);
  const portfolioNote = portfolioError ? "A carteira está indisponível." : !portfolio ? "Consultando a carteira…" : portfolio.hasMore
    ? `Dados parciais da carteira. ${count(portfolio.items.length)} de ${count(portfolio.total)} contatos consultados.` : null;

  const sellerRanking = useMemo(() => {
    const values = new Map<string, number>();
    for (const lead of leads || []) {
      const key = ownerKey(lead);
      values.set(key, (values.get(key) || 0) + num(lead.potentialValue));
    }
    return (metrics?.operations?.teamPerformance || [])
      .flatMap(performance => performance.ownerId ? [{
        ...performance,
        id: performance.ownerId,
        name: performance.ownerName || "Vendedor",
        value: leads ? values.get(performance.ownerId) ?? 0 : undefined,
      }] : [])
      .sort((a, b) => num(b.wonLeads) - num(a.wonLeads) || num(b.totalLeads) - num(a.totalLeads) || a.name.localeCompare(b.name, "pt-BR"))
      .slice(0, 8);
  }, [leads, metrics?.operations?.teamPerformance]);

  const funnelData = useMemo(() => {
    return crmPipelineDistribution((leads || []).map(lead => ({ stage: stageOf(lead), value: lead.potentialValue ?? null })), pipeline.stages)
      .map(stage => ({ id: stage.id, name: stage.label, oportunidades: stage.count, valor: stage.value }));
  }, [leads, pipeline.stages]);

  const campaignData = (metrics?.commercialAttribution?.byCampaign || []).slice(0, 8).map(campaign => ({
    key: campaign.key,
    name: clean(campaign.label || campaign.key) || "Campanha",
    leads: reportNumber(campaign.lastTouchLeads) ?? reportNumber(campaign.firstTouchLeads),
    vendas: reportNumber(campaign.wonLeads),
    gasto: reportNumber(campaign.spend),
    cpl: reportNumber(campaign.cpl),
  }));
  const campaignMaximum = Math.max(1, ...campaignData.flatMap(campaign => [campaign.leads ?? 0, campaign.vendas ?? 0]));
  const funnelMaximum = Math.max(1, ...funnelData.map(stage => stage.oportunidades));

  function selectRange(next: CommercialReportRange) {
    if (range === next) return;
    const url = new URL(window.location.href);
    url.searchParams.set("rangeDays", String(next));
    window.history.pushState(null, "", url);
  }

  function toggleSection(section: ReportSection) {
    setSelectedSections((current) =>
      current.includes(section) ? current.filter((item) => item !== section) : [...current, section]
    );
  }

  function buildReportHtml() {
    const sectionSet = new Set(selectedSections);
    const portfolioDetails = [portfolioNote, !pipeline.ready ? "A configuração do funil não foi confirmada; os nomes das etapas podem estar desatualizados." : null]
      .filter(Boolean).map(note => `<p class="section-note">${escapeHtml(note!)}</p>`).join("");
    const sellerRows = sellerRanking
      .map((seller) => `<tr><td>${escapeHtml(seller.name)}</td><td>${count(seller.totalLeads)}</td><td>${count(seller.wonLeads)}</td><td>${reportPercent(seller.winRate)}</td><td>${responseTimeLabel(seller.avgFirstResponseMinutes, seller.responseSamples)}</td><td>${brl(seller.value)}</td></tr>`)
      .join("");
    const campaignRows = campaignData
      .map((campaign) => `<tr><td>${escapeHtml(campaign.name)}</td><td>${brl(campaign.gasto)}</td><td>${count(campaign.leads)}</td><td>${brl(campaign.cpl)}</td><td>${count(campaign.vendas)}</td></tr>`)
      .join("");
    const funnelRows = funnelData
      .map((stage) => `<tr><td>${escapeHtml(stage.name)}</td><td>${stage.oportunidades}</td><td>${brl(stage.valor)}</td></tr>`)
      .join("");

    return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Relatório Cyprian - ${escapeHtml(workspaceName)}</title>
  <style>
    *{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:#202020;background:#f4f3f0}
    main{max-width:1060px;margin:24px auto;background:#fff;border:1px solid #dedcd8;border-radius:20px;overflow:hidden}
    .hero,.content{padding:24px clamp(16px,4vw,38px)}.hero{border-top:4px solid #f97316;border-bottom:1px solid #dedcd8}.brand,.section-note,.label{color:#57534e}.hero h1{margin:5px 0;overflow-wrap:anywhere}.hero p{margin:0}
    h2{font-size:18px;margin:24px 0 8px}.section-note{margin:0 0 12px}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    .card{border:1px solid #dedcd8;border-radius:12px;padding:12px;background:#fcfbfa}.value{font-size:20px;font-weight:650;overflow-wrap:anywhere}.table-wrap{overflow-x:auto}
    table{width:100%;border-collapse:collapse}th,td{text-align:left;border-bottom:1px solid #e5e3e0;padding:9px 12px}th{font-size:12px;background:#f4f3f0}td:first-child{font-weight:600;overflow-wrap:anywhere}
    .lead-summary{border-left:3px solid #f97316;padding-left:12px}.footer{margin-top:24px;padding-top:12px;border-top:1px solid #dedcd8;color:#57534e;font-size:12px}
    @media(max-width:680px){main{margin:0;border-radius:0}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}th,td{padding:8px}.hero h1{font-size:24px}}
    @media print{body{background:#fff}main{margin:0;border:0}.hero,.card,th{print-color-adjust:exact}tr{break-inside:avoid}}
  </style>
</head>
<body>
<main>
  <header class="hero"><div class="brand">Cyprian · Relatórios</div><h1>${escapeHtml(workspaceName)}</h1><p>${escapeHtml(periodName)} · ${metrics?.scope === "own" ? "Minha carteira" : "Empresa"}</p><p>Gerado em ${escapeHtml(reportDateLabel())}</p></header>
  <div class="content">
    ${sectionSet.has("overview") ? `<section><h2>Resumo do período</h2><p class="section-note">Receita de cobranças criadas no período e marcadas como pagas.</p><div class="grid"><div class="card"><div class="label">Receita registrada</div><div class="value">${brl(paidRevenue)}</div></div><div class="card"><div class="label">Leads recebidos</div><div class="value">${count(totalLeads)}</div></div><div class="card"><div class="label">Vendas ganhas</div><div class="value">${count(wonLeads)}</div></div><div class="card"><div class="label">Conversão</div><div class="value">${reportPercent(conversion)}</div></div></div></section>` : ""}
    ${sectionSet.has("sellers") ? `<section><h2>Desempenho comercial</h2><p class="section-note">Vendas e respostas no período. Valor potencial da carteira atual.</p>${portfolioDetails}<div class="table-wrap"><table><thead><tr><th>Responsável</th><th>Leads</th><th>Vendas</th><th>Conversão</th><th>Resposta média</th><th>Valor potencial</th></tr></thead><tbody>${sellerRows || "<tr><td colspan='6'>Sem resultados por vendedor no período.</td></tr>"}</tbody></table></div></section>` : ""}
    ${sectionSet.has("ads") ? `<section><h2>Campanhas no período</h2><div class="table-wrap"><table><thead><tr><th>Campanha</th><th>Investimento</th><th>Leads</th><th>CPL</th><th>Vendas</th></tr></thead><tbody>${campaignRows || "<tr><td colspan='5'>Sem campanhas atribuídas no período.</td></tr>"}</tbody></table></div></section>` : ""}
    ${sectionSet.has("conversations") ? `<section><h2>Fila atual de conversas</h2><div class="grid"><div class="card"><div class="label">Conversas ativas</div><div class="value">${count(activeChats)}</div></div><div class="card"><div class="label">A responder</div><div class="value">${count(awaitingReply)}</div></div><div class="card"><div class="label">Sem responsável</div><div class="value">${count(unassignedChats)}</div></div><div class="card"><div class="label">Fora do prazo</div><div class="value">${count(overdueChats)}</div></div></div></section>` : ""}
    ${sectionSet.has("leads") ? `<section><h2>Qualidade da carteira</h2>${portfolioDetails}<div class="lead-summary"><strong>${count(qualifiedLeads)}</strong> leads qualificados no período. Carteira atual com <strong>${count(leads?.filter(lead => String(lead.heat || "").toLowerCase() === "quente").length)}</strong> oportunidades quentes e <strong>${brl(leads?.reduce((sum, lead) => sum + num(lead.potentialValue), 0))}</strong> em valor potencial.</div></section>` : ""}
    ${sectionSet.has("funnel") ? `<section><h2>Funil atual</h2>${portfolioDetails}<div class="table-wrap"><table><thead><tr><th>Etapa</th><th>Oportunidades</th><th>Valor potencial</th></tr></thead><tbody>${funnelRows || `<tr><td colspan="3">${portfolio ? "Sem oportunidades no funil." : "Sem dados da carteira."}</td></tr>`}</tbody></table></div></section>` : ""}
    <footer class="footer">Um traço indica que o dado está indisponível.</footer>
  </div>
</main>
</body>
</html>`;
  }

  function downloadReport() {
    if (!metrics || currentError || loading || !selectedSections.length) return;
    const blob = new Blob([buildReportHtml()], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `relatorio-cyprian-${agendaDateKey(new Date())}-${range}dias.html`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const canReadClosings = hasCapability("view_metrics") && hasTeamWideCommercialAccess({ role: tenant?.tenantRole, capabilities: tenant?.capabilities ?? [] });
  const dailyHref = dailyReportHistoryHref(tenantId, String(range));
  const reportPending = !metrics && !currentError;
  const queueHref = tenantId ? `/cliente/painel/inbox?tenantId=${encodeURIComponent(tenantId)}` : "/cliente/painel/inbox";
  function filteredQueueHref(filter: { queue: string } | { assignee: string }) {
    const query = new URLSearchParams({ ...filter, useSavedFilters: "0" });
    if (tenantId) query.set("tenantId", tenantId);
    return `/cliente/painel/inbox?${query}`;
  }

  const queueIndicators = [
    { label: "A responder", value: awaitingReply, queue: "awaiting_reply" },
    { label: "Sem responsável", value: unassignedChats, queue: "unassigned" },
    { label: "Fora do prazo", value: overdueChats, queue: "sla_breached" },
  ];
  const canOpenCampaigns = hasModule("marketing") && hasCapability("view_team_records");

  return (
    <div className="client-daily-page space-y-4 pb-10">
      <header className={styles.header}>
        <h1>Relatórios comerciais</h1>
        <div className={styles.actions}>
          {canReadClosings ? <Link href={dailyHref} className={styles.actionLink}>Fechamentos diários</Link> : null}
          <ClientActionButton type="button" onClick={refreshAll} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" /> Atualizar
          </ClientActionButton>
        </div>
      </header>

      <div className={styles.periodBar}>
        <div className={styles.periodOptions} role="group" aria-label="Período do relatório">
          {([7, 30, 90] as const).map(days => (
            <button key={days} type="button" aria-pressed={range === days} onClick={() => selectRange(days)}>{days} dias</button>
          ))}
        </div>
        <p aria-live="polite" className="text-sm text-[var(--cliente-card-text-muted)]">
          {periodName}{metrics?.scope ? ` · ${metrics.scope === "own" ? "Minha carteira" : "Empresa"}` : ""}
        </p>
      </div>

      {currentError ? <p role="alert" className={styles.alert}>{currentError}{metrics ? " Veja abaixo os dados da última consulta deste período." : ""}</p> : null}
      {reportPending || loading && metrics ? <p role="status" className="flex items-center gap-2 text-sm text-[var(--cliente-card-text-muted)]">
        <Loader2 size={16} aria-hidden="true" className="animate-spin" /> {metrics ? "Atualizando resultados…" : "Carregando resultados do período…"}
      </p> : null}

      {metrics ? <>
        <section aria-label="Resumo do período" className={styles.kpis}>
          <MetricCard label="Receita registrada" value={brl(paidRevenue)} />
          <MetricCard label="Leads recebidos" value={count(totalLeads)} trend={qualifiedLeads === undefined ? undefined : `${count(qualifiedLeads)} qualificados`} />
          <MetricCard label="Vendas ganhas" value={count(wonLeads)} />
          <MetricCard label="Conversão" value={reportPercent(conversion)} trend={totalLeads === 0 ? "Sem leads no período" : undefined} />
        </section>
        <p className="text-xs text-[var(--cliente-card-text-muted)]">A receita considera as cobranças criadas no período e marcadas como pagas.</p>

        <details className={styles.exportPanel}>
          <summary>Baixar relatório</summary>
          <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Escolha os blocos do arquivo HTML.</p>
          <div className={styles.exportOptions}>
            {REPORT_SECTIONS.map(section => {
              const checked = selectedSections.includes(section.id);
              return (
                <button key={section.id} type="button" aria-pressed={checked} onClick={() => toggleSection(section.id)}>
                  {checked ? <CheckSquare size={17} aria-hidden="true" /> : <Square size={17} aria-hidden="true" />}
                  <span><strong>{section.label}</strong><span className="block text-xs text-[var(--cliente-card-text-muted)]">{section.description}</span></span>
                </button>
              );
            })}
          </div>
          <ClientActionButton type="button" tone="primary" onClick={downloadReport} disabled={!selectedSections.length || Boolean(currentError) || loading}>
            <Download size={16} aria-hidden="true" /> Baixar HTML
          </ClientActionButton>
          {currentError ? <p className="mt-2 text-xs">Atualize os resultados para voltar a baixar o relatório.</p> : null}
        </details>

        <div className={styles.reportGrid}>
          <PanelCard className={styles.section}>
            <div className={styles.sectionTitle}>
              <h2>Campanhas no período</h2>
              {canOpenCampaigns ? <Link href={campaignHref} className={styles.actionLink}>Ver aquisição</Link> : null}
            </div>
            {campaignData.length ? <ul className={styles.resultList}>
              {campaignData.map(campaign => <li key={campaign.key}>
                <strong>{campaign.name}</strong>
                <span>{count(campaign.leads)} contatos · {count(campaign.vendas)} vendas</span>
                {(campaign.leads ?? 0) > 0 || (campaign.vendas ?? 0) > 0 ? <div className={styles.comparison} aria-hidden="true">
                  <span style={{ width: `${100 * (campaign.leads ?? 0) / campaignMaximum}%` }} />
                  <span style={{ width: `${100 * (campaign.vendas ?? 0) / campaignMaximum}%` }} />
                </div> : null}
              </li>)}
            </ul> : <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Nenhuma campanha atribuída neste período.</p>}
          </PanelCard>

          <PanelCard className={styles.section}>
            <div className={styles.sectionTitle}>
              <h2>Fila atual de conversas</h2>
              <Link href={queueHref} className={styles.actionLink}>Abrir conversas</Link>
            </div>
            <ul className={styles.queueIndicators}>
              <li><span className={styles.queueIndicator}>Ativas <strong>{count(activeChats)}</strong></span></li>
              {queueIndicators.map(({ label, value, queue }) => (
                <li key={queue}>
                  <Link href={filteredQueueHref({ queue })} className={styles.queueIndicator}>
                    <span>{label}</span>
                    <strong>{count(value)}</strong>
                    <ChevronRight size={15} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </PanelCard>

          <PanelCard className={styles.section}>
            <div className={styles.sectionTitle}>
              <h2>Funil atual</h2>
              <Link href={tenantId ? `/cliente/painel/crm?view=pipeline&tenantId=${encodeURIComponent(tenantId)}` : "/cliente/painel/crm?view=pipeline"} className={styles.actionLink}>Abrir funil</Link>
            </div>
            {portfolioNote ? <p role="status" className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">{portfolioNote}</p> : null}
            <TenantPipelineNotice loading={pipeline.loading} error={pipeline.error} onReload={pipeline.refresh} />
            {funnelData.length ? <ul className={styles.resultList}>
              {funnelData.map(stage => <li key={stage.id}>
                <strong>{stage.name}</strong><span>{count(stage.oportunidades)} · {brl(stage.valor)}</span>
                <div className={styles.comparison} aria-hidden="true"><span style={{ width: `${100 * stage.oportunidades / funnelMaximum}%` }} /></div>
              </li>)}
            </ul> : portfolio ? <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Sem oportunidades no funil.</p> : null}
          </PanelCard>

          <PanelCard className={styles.section}>
            <div className={styles.sectionTitle}>
              <h2>{metrics.scope === "own" ? "Meu desempenho" : "Desempenho por vendedor"}</h2>
            </div>
            <p className="mt-2 text-sm text-[var(--cliente-card-text-muted)]">Vendas e respostas no período. Valor potencial e pendências da carteira atual.</p>
            {portfolio?.hasMore ? <p className="mt-2 text-xs text-[var(--cliente-card-text-muted)]">O valor potencial considera a parte consultada da carteira.</p> : null}
            {sellerRanking.length ? <ul className="mt-3 divide-y divide-[var(--cliente-border)]">
              {sellerRanking.map(seller => <li key={seller.id} className="py-3">
                <div className={styles.sectionTitle}>
                  <div className="min-w-0 break-words">
                    <p className="text-sm font-semibold">{seller.name}</p>
                    <p className="text-xs text-[var(--cliente-card-text-muted)]">{count(seller.totalLeads)} leads · {count(seller.wonLeads)} vendas · {reportPercent(seller.winRate)}</p>
                  </div>
                  <Link href={filteredQueueHref({ assignee: seller.id })} className={styles.actionLink} aria-label={`Ver conversas de ${seller.name}`}>
                    Conversas <ChevronRight size={15} aria-hidden="true" />
                  </Link>
                </div>
                <dl className={styles.facts}>
                  <div><dt>Valor potencial</dt><dd>{brl(seller.value)}</dd></div>
                  <div><dt>1ª resposta</dt><dd>{responseTimeLabel(seller.avgFirstResponseMinutes, seller.responseSamples)}</dd></div>
                  <div><dt>Atendidos</dt><dd>{count(seller.handledChats)}</dd></div>
                  <div><dt>Aguardando</dt><dd>{count(seller.awaitingReplyChats)}</dd></div>
                </dl>
                <p className="mt-2 flex flex-wrap gap-3 text-xs text-[var(--cliente-card-text-muted)]">
                  <span className="inline-flex items-center gap-1"><MessageCircleMore size={14} aria-hidden="true" /> {count(seller.humanReplies)} respostas humanas</span>
                  <span className="inline-flex items-center gap-1"><Clock3 size={14} aria-hidden="true" /> {count(seller.overdueChats)} fora do prazo</span>
                </p>
              </li>)}
            </ul> : <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">Sem resultados por vendedor neste período.</p>}
          </PanelCard>
        </div>
      </> : null}
    </div>
  );
}
