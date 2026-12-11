"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton, PanelCard } from "@/app/cliente/painel/components/ui";
import { acquisitionProvider, CAMPAIGN_RANGES, campaignAreaHref, campaignCoverage, campaignOperatorRange, campaignProviders, campaignRangeDates,
  type CampaignAccountReport, type CampaignProvider, type CampaignRange } from "@/lib/client-campaign-coverage";
import { fetchInboxJson } from "@/lib/inbox-request";

type Attribution = { key: string; label: string; source?: string | null; lastTouchLeads?: number; qualifiedLeads?: number; wonLeads?: number };
type Metrics = { rangeDays?: number; scope?: string; commercialAttribution?: { byChannel?: Attribution[]; byCampaign?: Attribution[] } };
type ReadState<T> = { data?: T; error?: true };

function displayCount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "—";
}

function reportMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount);
}

function readSource<T>(tenantId: string, path: string, controller: AbortController) {
  return fetchInboxJson<T>(signal => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}${path}`, {
    signal: AbortSignal.any([signal, controller.signal]), cache: "no-store",
  }), 15_000);
}

export function AcquisitionReport({ tenantId, canRead, canManage, days, onDays, refreshCode }:
  { tenantId: string; canRead: boolean; canManage: boolean; days: CampaignRange; onDays: (days: CampaignRange) => void; refreshCode: number }) {
  const [metrics, setMetrics] = useState<ReadState<Metrics>>({});
  const [reports, setReports] = useState<Partial<Record<CampaignProvider, ReadState<CampaignAccountReport>>>>({});
  const [selected, setSelected] = useState("all");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    setMetrics({});
    void readSource<Metrics>(tenantId, `/metrics-summary?rangeDays=${days}`, controller).then(({ response, payload }) => {
      if (!controller.signal.aborted) setMetrics(response.ok && payload.rangeDays === days && Array.isArray(payload.commercialAttribution?.byChannel)
        ? { data: payload } : { error: true });
    }).catch(() => { if (!controller.signal.aborted) setMetrics({ error: true }); });

    return () => controller.abort();
  }, [canRead, days, refreshCode, retry, tenantId]);

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    setReports({});
    for (const { id } of campaignProviders) {
      void readSource<CampaignAccountReport>(tenantId, `/growth/${id}/operator?rangeDays=${days}&view=coverage`, controller).then(({ response, payload }) => {
        if (!controller.signal.aborted) setReports(current => ({ ...current, [id]: response.ok && payload?.rangeDays === days && Array.isArray(payload.channels) && Array.isArray(payload.reports)
          ? { data: payload } : { error: true } }));
      }).catch(() => { if (!controller.signal.aborted) setReports(current => ({ ...current, [id]: { error: true } })); });
    }
    return () => controller.abort();
  }, [canRead, days, refreshCode, retry, tenantId]);

  if (!canRead) return <PanelCard className="p-4"><h2 className="font-semibold">Aquisição por origem</h2><p className="mt-1 text-sm">Seu perfil precisa de acesso às métricas para consultar os resultados.</p></PanelCard>;

  const dates = campaignRangeDates(days);
  const activeMetrics = metrics.data?.rangeDays === days ? metrics.data : null;
  const attribution = activeMetrics?.commercialAttribution?.byChannel || [];
  const campaignRows = activeMetrics?.commercialAttribution?.byCampaign || [];
  const providers = campaignProviders.map(({ id, label }) => {
    const report = reports[id]?.data && reports[id].data?.rangeDays !== days ? undefined : reports[id];
    const coverage = report?.data ? campaignCoverage(report.data, dates, id) : null;
    return { id, label, coverage, report, attributed: attribution.filter(row => acquisitionProvider(row.label) === id) };
  });
  const trackedOtherSources = attribution.filter(row => !acquisitionProvider(row.label));
  const incomplete = Boolean(metrics.error || providers.some(({ report, coverage }) => report?.error || coverage && coverage.covered !== coverage.accountCount));
  const pending = (!activeMetrics && !metrics.error) || providers.some(({ report }) => !report);
  const visibleCampaigns = campaignRows.filter(item => selected === "all" || (selected === "other"
    ? !acquisitionProvider(item.source || "") : acquisitionProvider(item.source || "") === selected));

  return <PanelCard className="min-w-0 p-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold">Aquisição por origem</h2>
        <p className="mt-1 text-sm text-[var(--cliente-card-text-muted)]">Compare o investimento informado por conta com os contatos e vendas atribuídos no CRM.</p>
      </div>
      <label className="text-sm font-medium">Período <select aria-label="Período da aquisição" className="client-input min-h-11 rounded-lg border px-2 text-sm" value={days}
        onChange={event => onDays(campaignOperatorRange(event.target.value))}>
        {CAMPAIGN_RANGES.map(range => <option key={range} value={range}>Últimos {range} dias</option>)}
      </select></label>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      {incomplete ? <p role="status" className="text-sm">Alguns canais ou contas têm dados incompletos neste período.</p> : pending ? <p role="status" className="text-sm">Consultando as fontes…</p> : null}
      {metrics.error || providers.some(({ report }) => report?.error) ? <ClientActionButton type="button" onClick={() => setRetry(value => value + 1)}>Atualizar resultados</ClientActionButton> : null}
    </div>
    <div className="mt-3 grid gap-2">
      {providers.map(({ id, label, coverage, report, attributed }) => {
        const attributionSum = (field: "lastTouchLeads" | "wonLeads") => attributed.length ? attributed.reduce((sum, row) => sum + (row[field] || 0), 0) : null;
        const coverageLabel = report?.error ? "Consulta indisponível" : !coverage ? "Consultando" : coverage.accountCount === 0 ? "Sem conta conectada"
          : coverage.accountsReady === 0 ? "Conexão a revisar" : `${coverage.covered} de ${coverage.accountCount} contas com dados`;
        const needsConnection = Boolean(coverage && coverage.accountsReady === 0);
        return <article key={id} className="grid min-w-0 gap-2 rounded-xl border border-[var(--cliente-border)] p-3 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
          <div><h3 className="text-sm font-semibold">{label}</h3><p className="text-xs text-[var(--cliente-card-text-muted)]">{coverageLabel}</p></div>
          <div className="text-sm"><span className="text-xs text-[var(--cliente-card-text-muted)]">Investimento </span>
            <strong>{coverage?.investment.length ? coverage.investment.map(({ amount, currency }) => reportMoney(amount, currency)).join(" · ") : "A confirmar"}</strong></div>
          <div className="flex flex-wrap gap-x-3 text-sm"><span>{displayCount(attributionSum("lastTouchLeads"))} contatos</span><span>{displayCount(attributionSum("wonLeads"))} vendas</span></div>
          {needsConnection && canManage ? <Link href={`/cliente/painel/configuracoes/integracoes?tenantId=${encodeURIComponent(tenantId)}`}
            aria-label={coverage?.accountCount ? `Revisar conexão de ${label}` : `Conectar conta de ${label}`}
            className="inline-flex min-h-11 items-center text-sm font-semibold underline">{coverage?.accountCount ? "Revisar conexão" : "Conectar conta"}</Link>
            : needsConnection ? <p className="text-xs text-[var(--cliente-card-text-muted)]">Peça a um administrador para configurar a conta.</p>
              : <Link href={campaignAreaHref(id, days, tenantId)} className="inline-flex min-h-11 items-center text-sm font-semibold underline">Abrir {label}</Link>}
        </article>;
      })}
      {trackedOtherSources.length ? <details className="rounded-xl border border-[var(--cliente-border)] p-3">
        <summary className="cursor-pointer text-sm font-semibold">Outras origens registradas no CRM</summary>
        <ul className="mt-3 divide-y divide-[var(--cliente-border)]">
          {trackedOtherSources.map(row => <li key={row.key} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{row.label}</span><span>{displayCount(row.lastTouchLeads)} contatos · {displayCount(row.wonLeads)} vendas</span></li>)}
        </ul>
      </details> : null}
    </div>
    {activeMetrics?.scope === "own" ? <p className="mt-2 text-xs text-[var(--cliente-card-text-muted)]">Os contatos e vendas refletem sua carteira.</p> : null}
    <details className="mt-4 rounded-xl border border-[var(--cliente-border)] p-3">
      <summary className="cursor-pointer text-sm font-semibold">Comparar campanhas atribuídas</summary>
      <label className="mt-3 block text-sm font-medium">Origem <select aria-label="Origem das campanhas" value={selected} onChange={event => setSelected(event.target.value)}
        className="client-input min-h-11 rounded-lg border px-2 text-sm"><option value="all">Todas</option>{campaignProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}<option value="other">Outras origens</option></select></label>
      {visibleCampaigns.length ? <ul className="mt-2 divide-y divide-[var(--cliente-border)]">
        {visibleCampaigns.map(row => <li key={row.key} className="grid gap-1 py-2 text-sm md:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <div className="min-w-0 break-words"><strong>{row.label}</strong>{row.source ? <span className="ml-2 text-xs text-[var(--cliente-card-text-muted)]">{row.source}</span> : null}</div>
          <span>{displayCount(row.lastTouchLeads)} contatos</span><span>{displayCount(row.qualifiedLeads)} qualificados</span><span>{displayCount(row.wonLeads)} vendas</span>
        </li>)}
      </ul> : <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">{metrics.error ? "Resultados indisponíveis." : pending && !activeMetrics ? "Consultando campanhas…" : "Nenhuma campanha atribuída neste recorte."}</p>}
    </details>
  </PanelCard>;
}
