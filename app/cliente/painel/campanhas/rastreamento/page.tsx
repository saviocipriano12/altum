"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Activity, Copy, DollarSign, Globe2, Loader2, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { ClientActionButton, MetricCard, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { fetchInboxJson } from "@/lib/inbox-request";
import { CAMPAIGN_RANGES, campaignOperatorRange, type CampaignRange } from "@/lib/client-campaign-coverage";
import {
  trackingDomains, trackingInstallationState, trackingInstallCode, trackingInstructions, type TrackingConfiguration,
} from "@/lib/client-tracking-setup";
import { AdsOperatorNav } from "../components/ads-operator-nav";

type TrackingEvent = {
  id: string; name: string; occurredAt?: string | null; path: string; value: number; currency: string; source: string; campaign: string;
};
type TrackingPayload = { config: TrackingConfiguration; events: TrackingEvent[] };
type TrackingDraft = { domains: string; enabled: boolean; consentMode: TrackingConfiguration["consentMode"] };
type RevenueGraph = {
  rangeDays: number;
  scope: "team" | "own";
  incomplete?: boolean;
  totals: { visitors: number; pageViews: number; leads: number; qualified: number; won: number; customers: number; revenue: number; potentialValue: number; spend: number; roas: number };
  stages: Array<{ id: string; label: string; value: number; conversionFromPrevious: number | null }>;
  campaigns: Array<{ key: string; source: string; campaign: string; leads: number; qualified: number; won: number; revenue: number; spend: number; roas: number }>;
  coverage: { leadsInCohort: number; trackedEvents: number; linkedTrackedEvents: number };
};

const labels: Record<string, string> = {
  page_view: "Página visitada", cta_clicked: "Botão clicado", whatsapp_clicked: "Clique no WhatsApp",
  form_started: "Formulário iniciado", form_submitted: "Formulário enviado", product_viewed: "Produto visualizado",
  checkout_started: "Checkout iniciado", purchase_completed: "Venda concluída", purchase_refunded: "Venda estornada",
};
const emptyDraft: TrackingDraft = { domains: "", enabled: false, consentMode: "required" };

function formatDate(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString("pt-BR") : "Horário indisponível";
}

function money(value: number, currency = "BRL") {
  return Number.isFinite(value) && /^[A-Z]{3}$/.test(currency)
    ? value.toLocaleString("pt-BR", { style: "currency", currency }) : "—";
}

async function readResource<T>(path: string, controller: AbortController, fallback: string) {
  const { response, payload } = await fetchInboxJson<T & { error?: string }>(signal =>
    authedFetch(path, { signal: AbortSignal.any([signal, controller.signal]), cache: "no-store" }));
  if (!response.ok) throw new Error(payload.error || fallback);
  return payload;
}

export default function RastreamentoPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant?.tenantId) return null;
  return <TrackingSetup key={tenant.tenantId} tenantId={tenant.tenantId} canManage={hasCapability("manage_settings")} />;
}

function TrackingSetup({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const params = useSearchParams();
  const range = campaignOperatorRange(params.get("dias"));
  const base = "/api/tenant/" + encodeURIComponent(tenantId) + "/growth";
  const [tracking, setTracking] = useState<TrackingPayload | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(true);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [graph, setGraph] = useState<{ days: CampaignRange; data: RevenueGraph } | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [graphLoading, setGraphLoading] = useState(true);
  const [edited, setEdited] = useState<TrackingDraft | null>(null);
  const [changing, setChanging] = useState<"save" | "rotate" | null>(null);
  const [confirmRotation, setConfirmRotation] = useState(false);
  const [needsKeyCheck, setNeedsKeyCheck] = useState(false);
  const [rotationMarker, setRotationMarker] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const reads = useRef<{ tracking?: AbortController; graph?: AbortController }>({});
  const write = useRef<AbortController | null>(null);
  const pendingRotation = useRef<{ key: string; lastEventAt: string } | null>(null);
  const config = tracking?.config;
  const draft = edited ?? (config ? {
    domains: config.allowedDomains.join("\n"), enabled: config.enabled, consentMode: config.consentMode,
  } : emptyDraft);

  const loadTracking = useCallback(async () => {
    reads.current.tracking?.abort();
    const controller = new AbortController();
    reads.current.tracking = controller;
    setTrackingLoading(true);
    setTrackingError(null);
    try {
      const data = await readResource<TrackingPayload>(base + "/tracking", controller, "Falha ao verificar a coleta.");
      if (controller.signal.aborted) return;
      if (!data.config || !Array.isArray(data.config.allowedDomains) || !Array.isArray(data.events)) {
        throw new Error("A resposta do rastreamento ficou incompleta.");
      }
      setTracking(data);
      setNeedsKeyCheck(false);
      if (pendingRotation.current) {
        if (data.config.publicWriteKey && data.config.publicWriteKey !== pendingRotation.current.key) {
          setRotationMarker(pendingRotation.current.lastEventAt);
          setFeedback("A chave já foi trocada. Substitua o código nos sites e verifique um novo evento.");
          setWriteError(null);
          pendingRotation.current = null;
        } else {
          setFeedback("A consulta ainda mostra a chave anterior. Confira de novo antes de decidir a troca.");
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted) setTrackingError(cause instanceof Error ? cause.message : "Falha ao verificar a coleta.");
    } finally {
      if (!controller.signal.aborted) setTrackingLoading(false);
    }
  }, [base]);

  const loadGraph = useCallback(async () => {
    reads.current.graph?.abort();
    const controller = new AbortController();
    reads.current.graph = controller;
    setGraphLoading(true);
    setGraphError(null);
    try {
      const data = await readResource<RevenueGraph>(base + "/revenue-graph?rangeDays=" + range, controller, "Falha ao consultar a atribuição.");
      if (controller.signal.aborted) return;
      if (data.rangeDays !== range || !data.totals || !data.coverage || !Array.isArray(data.stages) || !Array.isArray(data.campaigns)) {
        throw new Error("O relatório de atribuição ficou incompleto.");
      }
      setGraph({ days: range, data });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGraph(null);
        setGraphError(cause instanceof Error ? cause.message : "Falha ao consultar a atribuição.");
      }
    } finally {
      if (!controller.signal.aborted) setGraphLoading(false);
    }
  }, [base, range]);

  useEffect(() => {
    const active = reads.current;
    void loadTracking();
    return () => { active.tracking?.abort(); write.current?.abort(); };
  }, [loadTracking]);

  useEffect(() => {
    const active = reads.current;
    void loadGraph();
    return () => active.graph?.abort();
  }, [loadGraph]);

  async function updateSetup(action: "save" | "rotate") {
    if (!canManage || !config || write.current || needsKeyCheck || (action === "rotate" && !confirmRotation)) return;
    const domains = trackingDomains(draft.domains);
    if (action === "save" && draft.enabled && !domains.length) {
      setWriteError("Informe pelo menos um domínio para ativar a coleta.");
      return;
    }
    if (action === "save" && domains.length > 20) {
      setWriteError("Selecione até 20 domínios para salvar.");
      return;
    }

    const controller = new AbortController();
    write.current = controller;
    reads.current.tracking?.abort();
    setTrackingLoading(false);
    setChanging(action);
    setWriteError(null);
    setFeedback(null);
    if (action === "rotate") pendingRotation.current = { key: config.publicWriteKey, lastEventAt: config.lastEventAt || "" };
    let rejected = false;
    try {
      const { response, payload } = await fetchInboxJson<{
        ok?: boolean; error?: string; config?: TrackingConfiguration; publicWriteKey?: string;
      }>(signal => authedFetch(base + "/tracking", {
        method: action === "save" ? "PATCH" : "POST",
        signal: AbortSignal.any([signal, controller.signal]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "save"
          ? { enabled: draft.enabled, consentMode: draft.consentMode, allowedDomains: domains }
          : { action: "rotate_key" }),
      }));
      if (controller.signal.aborted) return;
      if (response.status >= 400 && response.status < 500) {
        rejected = true;
        if (action === "rotate") pendingRotation.current = null;
        throw new Error(payload.error || "A configuração foi recusada.");
      }
      if (!response.ok || !payload.ok) throw new Error();
      if (action === "rotate") {
        const key = payload.publicWriteKey;
        if (!key || key === config.publicWriteKey) throw new Error();
        setTracking(current => current && { ...current, config: { ...current.config, publicWriteKey: key } });
        setRotationMarker(config.lastEventAt || "");
        pendingRotation.current = null;
        setConfirmRotation(false);
        setFeedback("Chave trocada. Substitua o código já instalado e verifique um novo evento.");
      } else {
        const saved = payload.config;
        if (!saved?.publicWriteKey || !Array.isArray(saved.allowedDomains)) throw new Error();
        setTracking(current => current && { ...current, config: { ...current.config, ...saved } });
        setEdited(null);
        setFeedback("Configuração salva. O código abaixo usa as opções salvas.");
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (rejected) setWriteError(cause instanceof Error ? cause.message : "A configuração foi recusada.");
      else {
        setNeedsKeyCheck(true);
        setConfirmRotation(false);
        setWriteError("A confirmação se perdeu. Verifique a instalação antes de repetir a alteração.");
      }
    } finally {
      write.current = null;
      if (!controller.signal.aborted) setChanging(null);
    }
  }

  const activeGraph = graph?.days === range ? graph.data : null;
  const snippet = typeof window === "undefined" || needsKeyCheck ? "" : trackingInstallCode(window.location.origin, config);
  const latest = tracking?.events[0];
  const waitingAfterRotation = Boolean(rotationMarker !== null && (config?.lastEventAt || "") === rotationMarker);
  const health = trackingInstallationState(config);
  const healthTitle = trackingError ? "Verificação indisponível" : waitingAfterRotation
    ? "Aguardando evento com o código novo" : trackingLoading && !tracking ? "Consultando a coleta…" : health.title;

  async function copy(value: string, confirmation: string) {
    if (!value || needsKeyCheck) return;
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(confirmation);
    } catch {
      setFeedback("A cópia automática falhou. Selecione o código exibido para copiar.");
    }
  }

  return <div className="client-daily-page min-w-0 space-y-4">
    <AdsOperatorNav active="tracking" tenantId={tenantId} days={range} />
    <div>
      <h1 className="text-2xl font-semibold">Rastreamento e atribuição</h1>
      <nav aria-label="Etapas do rastreamento" className="mt-2 flex flex-wrap gap-3">
        <a href="#instalar" className="inline-flex min-h-11 items-center text-sm font-medium underline">Instalar</a>
        <a href="#verificar" className="inline-flex min-h-11 items-center text-sm font-medium underline">Verificar</a>
        <a href="#acompanhar" className="inline-flex min-h-11 items-center text-sm font-medium underline">Acompanhar</a>
      </nav>
    </div>
    {feedback ? <p role="status" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{feedback}</p> : null}
    {writeError ? <p role="alert" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{writeError}</p> : null}

    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.65fr)]">
      <div id="verificar" className="min-w-0 scroll-mt-24 lg:order-2">
        <PanelCard className="p-4">
          <h2 className="text-lg font-semibold">Verificar instalação</h2>
          <div className="mt-3 flex items-center gap-2">
            <Activity aria-hidden="true" className="h-5 w-5 shrink-0" />
            <p role="status" className="font-semibold">{healthTitle}</p>
          </div>
          {trackingError ? <p className="mt-2 text-sm">{trackingError}</p> : null}
          {latest ? <dl className="mt-3 grid gap-2 text-sm">
            <div><dt className="text-[var(--cliente-card-text-muted)]">Último evento registrado</dt><dd>{labels[latest.name] || latest.name} · {formatDate(latest.occurredAt)}</dd></div>
            <div className="[overflow-wrap:anywhere]"><dt className="text-[var(--cliente-card-text-muted)]">Origem</dt><dd>{[latest.source, latest.campaign].filter(Boolean).join(" · ") || "Origem não informada"}</dd></div>
            {latest.path ? <div className="[overflow-wrap:anywhere]"><dt className="text-[var(--cliente-card-text-muted)]">Página</dt><dd>{latest.path}</dd></div> : null}
          </dl> : config?.lastEventAt ? <p className="mt-2 text-sm">Último registro em {formatDate(config.lastEventAt)}.</p> : null}
          {config?.enabled && (!health.ready || waitingAfterRotation) ? <p className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">
            {config.consentMode === "required" ? "O código aguarda o consentimento do visitante. Para testar, abra uma página do site e autorize a medição no aviso do site." : "Para testar, abra uma página do domínio autorizado."}
            {" "}A lista mostra os eventos recebidos pela Cyprian.
          </p> : null}
          <ClientActionButton type="button" className="mt-3" onClick={() => void loadTracking()} disabled={trackingLoading || Boolean(changing)}>
            <RefreshCw aria-hidden="true" className={"h-4 w-4" + (trackingLoading ? " animate-spin" : "")} />
            {trackingLoading ? "Verificando…" : "Verificar novamente"}
          </ClientActionButton>
        </PanelCard>
      </div>

      <div id="instalar" className="min-w-0 scroll-mt-24 lg:order-1">
        <PanelCard className="p-4">
          <h2 className="text-lg font-semibold">Instalar no site</h2>
          {config && canManage ? <div className="mt-3 grid gap-3">
            <label className="text-sm font-medium">Domínios permitidos
              <textarea aria-label="Domínios permitidos" value={draft.domains} disabled={Boolean(changing) || needsKeyCheck} rows={3}
                onChange={event => setEdited({ ...draft, domains: event.target.value })}
                placeholder="minhaempresa.com.br" className="client-input mt-1 block w-full rounded-lg border p-2" />
            </label>
            <p className="text-xs text-[var(--cliente-card-text-muted)]">Informe um domínio por linha. Os subdomínios também são aceitos.</p>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.enabled} disabled={Boolean(changing) || needsKeyCheck} onChange={event => setEdited({ ...draft, enabled: event.target.checked })} /> Ativar coleta
            </label>
            <label className="text-sm font-medium">Quando coletar
              <select aria-label="Quando coletar" value={draft.consentMode} disabled={Boolean(changing) || needsKeyCheck}
                onChange={event => setEdited({ ...draft, consentMode: event.target.value === "implicit" ? "implicit" : "required" })}
                className="client-input mt-1 block min-h-11 w-full rounded-lg border px-2">
                <option value="required">Após o consentimento no site</option>
                <option value="implicit">Ao carregar o site</option>
              </select>
            </label>
            <div><ClientActionButton type="button" tone="primary" onClick={() => void updateSetup("save")}
              disabled={Boolean(changing) || needsKeyCheck || Boolean(config.publicWriteKey && !edited)}>
              {changing === "save" ? <><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Salvando…</> : "Salvar configuração"}
            </ClientActionButton></div>
          </div> : config ? <p className="mt-2 text-sm">Peça a um administrador para configurar a coleta ou ajustar os domínios.</p> : null}

          {snippet && config ? <div className="mt-4 space-y-3 border-t border-[var(--cliente-border)] pt-4">
            <p className="text-sm">Instale uma vez antes de <code>&lt;/body&gt;</code>, no modelo usado pelas páginas do site.</p>
            {edited ? <p className="text-sm font-medium">O código usa a configuração salva. Salve as mudanças antes de instalar outra versão.</p> : null}
            <div className="flex flex-wrap gap-2">
              <ClientActionButton type="button" disabled={needsKeyCheck || Boolean(changing)} onClick={() => void copy(snippet, "Código de instalação copiado.")}>
                <Copy aria-hidden="true" className="h-4 w-4" /> Copiar código
              </ClientActionButton>
              <ClientActionButton type="button" disabled={needsKeyCheck || Boolean(changing)} onClick={() => void copy(trackingInstructions(config, snippet), "Instruções de instalação copiadas.")}>
                Copiar instruções
              </ClientActionButton>
            </div>
            <details className="rounded-lg border border-[var(--cliente-border)] p-3">
              <summary className="cursor-pointer text-sm font-semibold">Código e instruções técnicas</summary>
              <pre className="mt-2 whitespace-pre-wrap break-all rounded-lg bg-[var(--cliente-surface-muted)] p-3 text-xs"><code>{snippet}</code></pre>
              {config.consentMode === "required" ? <p className="mt-3 text-sm">Na aceitação do visitante, chame <code>Cyprian.consent(&quot;granted&quot;)</code>. Na recusa, chame <code>Cyprian.consent(&quot;denied&quot;)</code>.</p> : null}
              <p className="mt-3 break-words text-sm">Para checkout externo, use <code>data-cyprian-checkout</code> no link. O conector ou webhook registra a compra com os identificadores da visita quando a medição estiver ativa.</p>
            </details>
            {canManage ? <div>
              <ClientActionButton type="button" aria-expanded={confirmRotation} onClick={() => setConfirmRotation(current => !current)}
                disabled={needsKeyCheck || Boolean(changing)}>
                {confirmRotation ? "Cancelar troca" : "Trocar chave de instalação"}
              </ClientActionButton>
              {confirmRotation ? <div className="mt-2 space-y-2">
                <p className="text-sm">Quando a chave mudar, substitua o código em cada site instalado para continuar recebendo eventos.</p>
                <ClientActionButton type="button" tone="danger" onClick={() => void updateSetup("rotate")} disabled={Boolean(changing) || needsKeyCheck}>
                  {changing === "rotate" ? "Trocando chave…" : "Confirmar troca de chave"}
                </ClientActionButton>
              </div> : null}
            </div> : null}
          </div> : config ? <p className="mt-3 text-sm">{needsKeyCheck
            ? "Verifique a instalação para conferir o código válido."
            : "A configuração salva gera o código para instalação."}</p> : null}
        </PanelCard>
      </div>
    </div>

    <div id="acompanhar" className="space-y-4 scroll-mt-24">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold">Acompanhar atribuição</h2>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm font-medium">Período <select aria-label="Período da atribuição" className="client-input min-h-11 rounded-lg border px-2"
            value={range} onChange={event => {
              const url = new URL(window.location.href);
              url.searchParams.set("dias", String(campaignOperatorRange(event.target.value)));
              window.history.replaceState(null, "", url);
            }}>
            {CAMPAIGN_RANGES.map(days => <option key={days} value={days}>Últimos {days} dias</option>)}
          </select></label>
          <ClientActionButton type="button" onClick={() => void loadGraph()} disabled={graphLoading}>Atualizar atribuição</ClientActionButton>
        </div>
      </div>
      {graphError ? <p role="alert" className="text-sm">{graphError}</p> : null}
      {graphLoading ? <p role="status" className="text-sm">Consultando a atribuição do período…</p> : null}
      {activeGraph ? <RevenueSummary graph={activeGraph} range={range} /> : null}
    </div>

    <PanelCard className="p-4">
      <h2 className="text-lg font-semibold">Eventos recebidos</h2>
      {tracking?.events.length ? <ul className="mt-2 divide-y divide-[var(--cliente-border)]">
        {tracking.events.map(event => <li key={event.id} className="grid min-w-0 gap-1 py-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div><p className="font-semibold">{labels[event.name] || event.name}</p><p className="text-xs text-[var(--cliente-card-text-muted)]">{formatDate(event.occurredAt)}</p></div>
          <p className="[overflow-wrap:anywhere]">{event.path || "Página não informada"}</p>
          <p className="[overflow-wrap:anywhere]">{[event.source, event.campaign].filter(Boolean).join(" · ") || "Origem não informada"}</p>
          <p className="font-medium">{event.value !== 0 ? money(event.value, event.currency) : "—"}</p>
        </li>)}
      </ul> : tracking && !trackingLoading ? <p className="mt-2 text-sm">Nenhum evento recebido na consulta atual.</p> : null}
    </PanelCard>
  </div>;
}

function RevenueSummary({ graph, range }: { graph: RevenueGraph; range: CampaignRange }) {
  const largest = Math.max(0, ...graph.stages.map(stage => stage.value));
  const totals = graph.totals;
  return <>
    <div className="flex flex-wrap gap-2">
      <StateBadge label={graph.scope === "team" ? "Toda a empresa" : "Minha carteira"} tone="info" />
      {graph.incomplete ? <StateBadge label="Amostra parcial" tone="warning" /> : null}
    </div>
    {graph.incomplete ? <p role="status" className="text-sm">Este relatório cobre parte dos registros. Compare os valores considerando essa cobertura.</p> : null}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <MetricCard label="Visitantes observados" value={String(totals.visitors)} icon={Globe2} trend={totals.pageViews + " páginas vistas"} />
      <MetricCard label="Leads adquiridos" value={String(totals.leads)} icon={Users} trend={totals.qualified + " qualificados"} />
      <MetricCard label="Vendas ganhas" value={String(totals.won)} icon={ShieldCheck} trend={totals.customers + " com pagamento"} />
      <MetricCard label="Receita atribuída" value={money(totals.revenue)} icon={DollarSign}
        trend={totals.spend > 0 ? "Retorno " + totals.roas.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "x" : "Retorno a confirmar"} />
    </div>
    <PanelCard className="p-4">
      <h3 className="font-semibold">Jornada até a receita</h3>
      <p className="mt-1 text-sm">Leads adquiridos nos últimos {range} dias e o resultado comercial dessa entrada.</p>
      <ol className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {graph.stages.map((stage, index) => <li key={stage.id} className="rounded-lg border border-[var(--cliente-border)] p-3">
          <p className="text-sm">{stage.label}</p>
          <p className="my-1 text-xl font-semibold">{stage.value}</p>
          <div aria-hidden="true" className="h-1 rounded bg-[var(--cliente-surface-muted)]"><div className="h-1 rounded bg-[var(--cliente-primary)]"
            style={{ width: (largest ? Math.min(100, (stage.value / largest) * 100) : 0) + "%" }} /></div>
          <p className="mt-2 text-xs text-[var(--cliente-card-text-muted)]">
            {index === 0 ? "Início observado" : stage.conversionFromPrevious == null ? "Sem base anterior" : stage.conversionFromPrevious + "% da etapa anterior"}
          </p>
        </li>)}
      </ol>
      <p className="mt-3 text-sm">{graph.coverage.linkedTrackedEvents} de {graph.coverage.trackedEvents} eventos ligados a {graph.coverage.leadsInCohort} leads do recorte.</p>
      <p className="mt-2 text-sm">Investimento {money(totals.spend)} · Valor potencial {money(totals.potentialValue)}</p>
    </PanelCard>
    <PanelCard className="p-4">
      <h3 className="font-semibold">Receita por campanha</h3>
      {graph.campaigns.length ? <ul className="mt-2 divide-y divide-[var(--cliente-border)]">
        {graph.campaigns.slice(0, 12).map(item => <li key={item.key} className="grid gap-2 py-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div className="[overflow-wrap:anywhere]"><p className="font-semibold">{item.campaign}</p><p className="text-xs">{item.source}</p></div>
          <p>{item.leads} leads · {item.qualified} qualificados · {item.won} vendas</p>
          <p><strong>{money(item.revenue)}</strong>{item.spend > 0 ? " · retorno " + item.roas.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + "x" : ""}</p>
        </li>)}
      </ul> : <p className="mt-2 text-sm">O recorte ainda não tem origens suficientes para comparar campanhas.</p>}
    </PanelCard>
  </>;
}
