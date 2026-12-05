"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Save } from "lucide-react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { CardTitle, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { authedFetch } from "@/app/lib/authed-fetch";
import { campaignOperatorRange } from "@/lib/client-campaign-coverage";
import controls from "../canais/channels.module.css";
import { ConnectionWorkspace } from "./connection-workspace";
import styles from "./connections.module.css";

type McpDraft = {
  id: string;
  type: string;
  status: string;
  title: string;
  source: string;
  proposedChange?: {
    action?: string;
    name?: string;
    initialStatus?: string;
    dailyBudget?: number | null;
    countries?: string[];
    optimizationGoal?: string;
    imageUrl?: string;
    link?: string;
    headline?: string;
    callToAction?: string;
    creativeId?: string;
    objective?: string;
    tone?: string;
    instructions?: string;
    guardrails?: string[];
    notes?: string;
    currency?: string;
    from?: number;
    to?: number;
    deltaPercent?: number;
  };
  target?: {
    platform?: string;
    campaignId?: string;
    campaignName?: string;
    adSetId?: string;
    creativeId?: string;
    adAccountId?: string;
    channelId?: string;
    snapshotDate?: string;
  } | null;
  reason?: string;
  evidence?: string[];
  providerValidationRequired?: boolean;
  createdAt: string | null;
  reviewedAt: string | null;
  reviewedByName?: string;
  appliedAt?: string | null;
  appliedByName?: string;
};

const VIEWS = [
  { id: "connect", label: "Conectar" },
  { id: "connections", label: "Conexões" },
  { id: "approvals", label: "Aprovações" },
] as const;

type View = (typeof VIEWS)[number]["id"];

export default function ClienteMcpSettingsPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant || !hasCapability("manage_settings")) return <div className={controls.page}>
    <header className={styles.header}><h1>Assistentes externos</h1></header>
    <p className={controls.empty}>A gestão de conexões exige acesso de administração da empresa.</p>
  </div>;
  return <McpSettings key={JSON.stringify([tenant.tenantId, tenant.userId])} tenant={tenant} hasCapability={hasCapability} />;
}

function McpSettings({ tenant, hasCapability }: Pick<ReturnType<typeof useClienteTenant>, "hasCapability"> & {
  tenant: NonNullable<ReturnType<typeof useClienteTenant>["tenant"]>;
}) {
  const searchParams = useSearchParams();
  const selectedDraftId = searchParams.get("draft");
  const origin = searchParams.get("origem");
  const fromCampaigns = origin === "meta" || origin === "google";
  const fromGoogle = origin === "google";
  const adsReturn = new URLSearchParams({
    tenantId: tenant?.tenantId || "",
    dias: String(campaignOperatorRange(searchParams.get("dias"))),
  });
  if (fromCampaigns) {
    const account = searchParams.get("conta");
    const level = searchParams.get("nivel");
    const campaign = fromGoogle ? searchParams.get("campanha") : null;
    const levels = fromGoogle ? ["campaigns", "keywords", "terms", "ads"] : ["campaigns", "adSets", "ads"];
    if (account) adsReturn.set("conta", account);
    if (level && levels.includes(level)) adsReturn.set("nivel", level);
    if (campaign) adsReturn.set("campanha", campaign);
  }
  const section = searchParams.get("secao");
  const view = VIEWS.find(option => option.id === section)?.id ?? (selectedDraftId || fromCampaigns ? "approvals" : "connect");
  const approvals = useRef<HTMLDivElement>(null);
  const draftMutation = useRef(false);
  const [drafts, setDrafts] = useState<McpDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [draftsError, setDraftsError] = useState(false);
  const [reviewingDraft, setReviewingDraft] = useState<string | null>(null);
  const [applyingDraft, setApplyingDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDrafts = useCallback(async () => {
    if (!tenant?.tenantId) return;
    setDraftsLoading(true);
    setDraftsError(false);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/mcp/drafts`);
      const payload = (await res.json().catch(() => ({}))) as { drafts?: McpDraft[] };
      if (res.ok && Array.isArray(payload.drafts)) setDrafts(payload.drafts);
      else setDraftsError(true);
    } catch {
      setDraftsError(true);
    } finally {
      setDraftsLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    if (view === "approvals") void loadDrafts();
  }, [loadDrafts, view]);

  useEffect(() => {
    if (view === "approvals" && (selectedDraftId || fromCampaigns) && !draftsLoading) {
      const section = approvals.current;
      const selected = section?.querySelector<HTMLElement>("[data-selected-draft]");
      const focusTarget = selected || section;
      focusTarget?.focus();
      focusTarget?.scrollIntoView({ block: "start" });
    }
  }, [view, selectedDraftId, fromCampaigns, draftsLoading]);

  function selectView(next: View) {
    if (next === view) return;
    const url = new URL(window.location.href);
    url.searchParams.set("secao", next);
    window.history.replaceState(null, "", url);
  }

  async function reviewDraft(draftId: string, action: "approve" | "reject") {
    if (!tenant?.tenantId || draftMutation.current) return;
    draftMutation.current = true;
    setReviewingDraft(draftId);
    setNotice(null);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/mcp/drafts/${encodeURIComponent(draftId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao revisar rascunho MCP.");
        return;
      }
      setNotice(action === "approve" ? "Rascunho aprovado para aplicacao posterior." : "Rascunho recusado.");
      await loadDrafts();
    } catch {
      setError("Falha ao revisar rascunho MCP.");
    } finally {
      draftMutation.current = false;
      setReviewingDraft(null);
    }
  }

  async function applyDraft(draftId: string, campaignDraft: boolean) {
    if (!tenant?.tenantId || draftMutation.current || (campaignDraft && !hasCapability("manage_channels"))) return;
    draftMutation.current = true;
    setApplyingDraft(draftId);
    setNotice(null);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/mcp/drafts/${encodeURIComponent(draftId)}/apply`, {
        method: "POST",
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!res.ok) {
        setError(payload.error || "Falha ao aplicar rascunho MCP.");
        if (campaignDraft) await loadDrafts();
        return;
      }
      setNotice(campaignDraft
        ? payload.status === "applied" ? "A mudança foi confirmada pelo provedor." : "O provedor recebeu a solicitação. Confira o estado para acompanhar a aplicação."
        : "Rascunho aplicado na configuração da IA.");
      await loadDrafts();
    } catch {
      setError(campaignDraft ? "A confirmação da aplicação se perdeu. Atualize as aprovações para consultar o estado." : "Falha ao aplicar rascunho MCP.");
      if (campaignDraft) await loadDrafts();
    } finally {
      draftMutation.current = false;
      setApplyingDraft(null);
    }
  }

  return <div className={controls.page}>
    <header className={styles.header}><h1>Assistentes externos</h1></header>
    <nav className={styles.tabs} aria-label="Assistentes externos">
      {VIEWS.map(option => <button key={option.id} type="button" aria-current={option.id === view ? "page" : undefined}
        onClick={() => selectView(option.id)}>{option.label}</button>)}
    </nav>
    <ConnectionWorkspace tenantId={tenant.tenantId} view={view === "approvals" ? null : view}
      onOpenConnect={() => selectView("connect")} onOpenConnections={() => selectView("connections")} />
    {view === "approvals" ? (
      <PanelCard className="p-5 md:p-6">
        <div ref={approvals} tabIndex={-1} className="scroll-mt-28">
          <CardTitle title="Aprovações e histórico de ações" />
          {fromCampaigns ? <Link href={`/cliente/painel/campanhas/${fromGoogle ? "google-ads" : "meta-ads"}?${adsReturn}`}
            className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline">Voltar ao {fromGoogle ? "Google Ads" : "Meta Ads"}</Link> : null}
          <button type="button" onClick={() => void loadDrafts()} disabled={draftsLoading || Boolean(applyingDraft || reviewingDraft)} className="inline-flex min-h-11 items-center px-3 text-sm font-medium underline">
            {draftsLoading ? "Consultando aprovações…" : "Atualizar aprovações"}
          </button>
        </div>
        {draftsError ? <p role="alert" className="mt-3 text-sm">A consulta às aprovações falhou. Atualize para conferir o estado antes de repetir uma ação.</p> : null}
        {selectedDraftId && !draftsLoading && !draftsError && !drafts.some(draft => draft.id === selectedDraftId)
          ? <p role="status" className="mt-3 text-sm">A solicitação deste link ainda não aparece nas aprovações desta empresa.</p> : null}
        {notice ? <p role="status" className="mt-3 text-sm">{notice}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm">{error}</p> : null}
        <div className="mt-4 space-y-3">
          {!draftsLoading && !draftsError && drafts.length === 0 ? (
            <div className="rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)] p-4 text-sm text-[var(--cliente-card-text-muted)]">
              As ações preparadas por aplicativos autorizados aparecem aqui para consulta ou revisão.
            </div>
          ) : (
            drafts.map((draft) => {
              const pending = draft.status === "pending_review";
              const approved = draft.status === "approved_pending_apply";
              const campaignDraft = draft.providerValidationRequired === true;
              const canApply = approved && (!campaignDraft || hasCapability("manage_channels"));
              const selected = draft.id === selectedDraftId;
              const statusLabel = draft.status === "applied" ? (campaignDraft ? "Confirmado pelo provedor" : "Aplicado")
                : approved ? "Aprovado · aguarda aplicação" : draft.status === "rejected" ? "Recusado"
                : draft.status === "apply_failed_requires_review" ? "Aplicação falhou · revise os dados"
                : draft.status === "applying" ? "Aplicação em andamento" : pending ? "Aguardando aprovação" : "Estado a conferir";
              return (
                <div key={draft.id} tabIndex={selected ? -1 : undefined} data-selected-draft={selected ? true : undefined}
                  className={`scroll-mt-28 rounded-2xl border bg-[var(--cliente-surface-muted)] p-4 ${selected ? "border-[var(--cliente-primary)]" : "border-[var(--cliente-border)]"}`}>
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-[var(--cliente-card-text)]">{draft.title}</p>
                        <StateBadge
                          label={statusLabel}
                          tone={draft.status === "applied" ? "success" : draft.status === "rejected" || draft.status === "apply_failed_requires_review" ? "danger" : "warning"}
                        />
                      </div>
                      <p className="mt-1 text-xs text-[var(--cliente-card-text-muted)]">
                        {draft.type || "ai_behavior_update"} · criado em {formatDate(draft.createdAt)}
                        {draft.appliedAt ? ` · aplicado em ${formatDate(draft.appliedAt)}` : ""}
                      </p>
                      {draft.proposedChange?.instructions ? (
                        <p className="mt-3 line-clamp-3 text-sm leading-6 text-[var(--cliente-card-text-muted)]">{draft.proposedChange.instructions}</p>
                      ) : null}
                      {draft.target ? (
                        <div className="mt-3 rounded-xl border border-[var(--cliente-border)] bg-white/70 p-3 text-xs leading-5 text-[var(--cliente-card-text-muted)]">
                          <p className="font-semibold text-[var(--cliente-card-text)]">{draft.target.campaignName || draft.proposedChange?.name || draft.title}</p>
                          <p>{draft.target.platform} · conta {draft.target.adAccountId || "não informada"}{draft.target.campaignId ? ` · campanha ${draft.target.campaignId}` : ""}{draft.target.adSetId ? ` · conjunto ${draft.target.adSetId}` : ""}{draft.target.creativeId ? ` · criativo ${draft.target.creativeId}` : ""}</p>
                          {draft.proposedChange?.action === "change_daily_budget" ? (
                            <p className="mt-1 font-medium text-[var(--cliente-card-text)]">
                              Verba diaria: {draft.proposedChange.currency} {draft.proposedChange.from} para {draft.proposedChange.currency} {draft.proposedChange.to} ({draft.proposedChange.deltaPercent}%)
                            </p>
                          ) : draft.proposedChange?.action === "pause_campaign" ? (
                            <p className="mt-1 font-medium text-[var(--cliente-card-text)]">Acao proposta: pausar campanha</p>
                          ) : draft.proposedChange?.action ? (
                            <p className="mt-1 font-medium text-[var(--cliente-card-text)]">Ação proposta: {draft.proposedChange.action.replaceAll("_", " ")}{draft.proposedChange.initialStatus ? ` · estado inicial ${draft.proposedChange.initialStatus}` : ""}</p>
                          ) : null}
                        </div>
                      ) : null}
                      {draft.reason ? <p className="mt-3 text-sm leading-6 text-[var(--cliente-card-text-muted)]"><span className="font-semibold text-[var(--cliente-card-text)]">Motivo:</span> {draft.reason}</p> : null}
                      {draft.evidence?.length ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {draft.evidence.slice(0, 4).map((item) => (
                            <span key={item} className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs text-blue-700">{item}</span>
                          ))}
                        </div>
                      ) : null}
                      {draft.proposedChange?.guardrails?.length ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {draft.proposedChange.guardrails.slice(0, 4).map((guardrail) => (
                            <span key={guardrail} className="rounded-full border border-[var(--cliente-border)] bg-white/70 px-2.5 py-1 text-xs text-[var(--cliente-card-text-muted)]">
                              {guardrail}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canApply || draftsLoading || draftsError || Boolean(applyingDraft || reviewingDraft)}
                        onClick={() => void applyDraft(draft.id, campaignDraft)}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-semibold text-violet-700 transition hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {applyingDraft === draft.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                        {campaignDraft ? "Validar e aplicar" : "Aplicar"}
                      </button>
                      <button
                        type="button"
                        disabled={!pending || draftsLoading || draftsError || Boolean(applyingDraft || reviewingDraft)}
                        onClick={() => void reviewDraft(draft.id, "approve")}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {reviewingDraft === draft.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                        Aprovar
                      </button>
                      <button
                        type="button"
                        disabled={!pending || draftsLoading || draftsError || Boolean(applyingDraft || reviewingDraft)}
                        onClick={() => void reviewDraft(draft.id, "reject")}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Recusar
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </PanelCard>
    ) : null}
  </div>;
}

function formatDate(value?: string | null) {
  if (!value) return "sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "sem data";
  return date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}
