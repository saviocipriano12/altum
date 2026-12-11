"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Check, Clock3, Loader2, RefreshCw, ShieldCheck, Sparkles, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CardTitle, ClientActionButton, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { fetchInboxJson } from "@/lib/inbox-request";

type CommercialAgentAction = {
  id: string;
  leadId?: string;
  type?: "review_proposal" | "review_appointment" | "review_charge" | "follow_up_task";
  title?: string;
  detail?: string | null;
  risk?: "low" | "medium" | "high";
  amount?: number | null;
  currency?: string | null;
  dueAt?: string | null;
  expiresAt?: string | null;
  slaState?: "inactive" | "on_time" | "overdue" | "escalate" | "expired";
  escalationLevel?: number;
  referenceId?: string | null;
  referenceCollection?: string | null;
};

function actionLabel(type?: CommercialAgentAction["type"]) {
  if (type === "review_appointment") return "Agenda";
  if (type === "review_proposal") return "Proposta";
  if (type === "review_charge") return "Cobrança";
  return "Próximo passo";
}

function actionHref(item: CommercialAgentAction, tenantId: string) {
  const scope = { tenantId, leadId: item.leadId };
  if (item.type === "review_appointment") {
    return commercialHref("agenda", { ...scope, appointmentId: item.referenceId, view: "appointments", calendar: "list" });
  }
  if (item.referenceCollection === "orcamentos") return commercialHref("proposals", { ...scope, recordId: item.referenceId });
  if (item.referenceCollection === "financeiro") return commercialHref("proposals", { ...scope, salesTab: "finance", recordId: item.referenceId });
  if (item.type === "review_proposal" || item.type === "review_charge") return commercialHref("proposals", scope);
  if (item.referenceCollection === "lead_tasks") return commercialHref("agenda", { ...scope, view: "returns", taskId: item.referenceId });
  return commercialHref("crm", scope);
}

function formatMoney(amount?: number | null, currency = "BRL") {
  if (amount === null || amount === undefined) return "";
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount);
  } catch {
    return amount.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}

function deadlineLabel(item: CommercialAgentAction) {
  if (!item.dueAt) return null;
  const dueAt = new Date(item.dueAt).getTime();
  if (!Number.isFinite(dueAt)) return null;
  const minutes = Math.round(Math.abs(dueAt - Date.now()) / 60_000);
  const time = minutes >= 1440 ? `${Math.floor(minutes / 1440)} d` : minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${minutes} min`;
  if (item.slaState === "overdue" || item.slaState === "escalate" || item.slaState === "expired") {
    return `${time} fora do prazo`;
  }
  return `${time} para decidir`;
}

export function CommercialAgentActionQueue({
  tenantId,
  canEditLeads,
  canManageCommercial,
}: {
  tenantId: string;
  canEditLeads: boolean;
  canManageCommercial: boolean;
}) {
  const [items, setItems] = useState<CommercialAgentAction[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const endpoint = `/api/tenant/${encodeURIComponent(tenantId)}/commercial-agent/actions`;

  const load = useCallback(async (cursor?: string) => {
    if (activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const params = new URLSearchParams({ view: "review_queue" });
      if (cursor) params.set("cursor", cursor);
      const { response, payload } = await fetchInboxJson<{
        items?: CommercialAgentAction[];
        nextCursor?: string | null;
        error?: string;
      }>(signal => authedFetch(`${endpoint}?${params}`, { signal: AbortSignal.any([signal, request.signal]), cache: "no-store" }), 15_000);
      if (request.signal.aborted) return;
      if (!response.ok || !Array.isArray(payload?.items)) {
        if (response.status === 400 && cursor) setNextCursor(null);
        throw new Error(payload?.error || "Não foi possível consultar a fila.");
      }
      setItems(current => {
        if (!cursor) return payload.items || [];
        const byId = new Map(current.map(item => [item.id, item]));
        for (const item of payload.items || []) byId.set(item.id, item);
        return [...byId.values()];
      });
      setNextCursor(payload.nextCursor || null);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : "Não foi possível consultar a fila.");
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setLoading(false);
      }
    }
  }, [endpoint]);

  useEffect(() => {
    void load();
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [load]);

  function canReview(item: CommercialAgentAction) {
    if (item.type === "review_appointment") return false;
    return item.type === "review_charge" ? canManageCommercial : canEditLeads;
  }

  async function decide(actionId: string, decision: "approved" | "rejected") {
    if (busyId || activeRequest.current) return;
    setBusyId(actionId);
    setError(null);
    setNotice(null);
    try {
      const response = await authedFetch(`${endpoint}/${encodeURIComponent(actionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = (await response.json()) as { status?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "Falha ao registrar a decisão.");
      if (payload.status !== decision) throw new Error("Atualize a fila para conferir a decisão.");
      setItems(current => current.filter(item => item.id !== actionId));
      setNotice(decision === "approved" ? "Aprovação registrada." : "Recusa registrada.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao registrar a decisão.");
    } finally {
      setBusyId(null);
    }
  }

  if (!loading && !error && !notice && !nextCursor && items.length === 0) {
    return (
      <PanelCard className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-[12.5px] text-[var(--cliente-card-text-muted)]">
          <ShieldCheck className="h-4 w-4 text-[var(--cliente-success)]" />
          <span>
            Nenhuma revisão comercial aguardando a equipe.
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"
        >
          <RefreshCw className="h-3 w-3" />
          Atualizar
        </button>
      </PanelCard>
    );
  }

  return (
    <PanelCard tone={items.length ? "ai" : "neutral"} className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="inline-flex rounded-[8px] bg-[var(--cliente-ai-soft)] p-2 text-[var(--cliente-ai)]">
            <Sparkles className="h-4 w-4" />
          </span>
          <CardTitle
            title="Revisões comerciais"
            subtitle="Confira as propostas, reuniões e cobranças que aguardam a equipe."
          />
        </div>
        <ClientActionButton type="button" tone="ghost" className="min-h-11" onClick={() => void load()} disabled={loading || Boolean(busyId)}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Atualizar
        </ClientActionButton>
      </div>

      {notice ? <p role="status" className="mt-3 text-sm text-[var(--cliente-success)]">{notice}</p> : null}

      {error ? (
        <p role="alert" className="mt-3 rounded-[8px] bg-[var(--cliente-danger-soft)] px-3 py-2 text-[12.5px] font-medium text-[var(--cliente-danger)]">
          {error}
        </p>
      ) : null}

      {items.length > 0 ? (
        <div className="mt-3 grid gap-2.5 xl:grid-cols-2">
          {items.map((item) => (
            <article
              key={item.id}
              className="rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <StateBadge label={actionLabel(item.type)} tone={item.type === "review_charge" ? "danger" : "ai"} />
                <StateBadge
                  label={item.risk === "high" ? "Alto impacto" : "Revisão humana"}
                  tone={item.risk === "high" ? "danger" : "warning"}
                />
              </div>
              <p className="mt-2 text-[13px] font-semibold text-[var(--cliente-card-text)]">
                {item.title || "Revisar sugestão comercial"}
              </p>
              {item.detail ? (
                <p className="mt-0.5 text-[12px] text-[var(--cliente-card-text-soft)]">{item.detail}</p>
              ) : null}
              {item.amount ? (
                <p className="mt-1.5 text-[13px] font-semibold tabular-nums text-[var(--cliente-card-text)]">
                  {formatMoney(item.amount, item.currency || "BRL")}
                </p>
              ) : null}
              {deadlineLabel(item) ? (
                <p className="mt-1.5 flex items-center gap-1 text-[11.5px] text-[var(--cliente-card-text-soft)]">
                  {item.slaState === "escalate" || item.slaState === "overdue" ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-[var(--cliente-danger)]" />
                  ) : (
                    <Clock3 className="h-3.5 w-3.5" />
                  )}
                  {deadlineLabel(item)}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <Link
                  href={actionHref(item, tenantId)}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-[7px] border border-[var(--cliente-border)] px-2.5 text-[12px] font-medium text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  {item.type === "review_appointment" ? "Revisar na Agenda" : "Abrir contexto"} <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                {canReview(item) ? (
                  <>
                    <ClientActionButton
                      type="button"
                      tone="success"
                      className="min-h-11"
                      disabled={loading || Boolean(busyId)}
                      onClick={() => void decide(item.id, "approved")}
                    >
                      {busyId === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      {item.type === "review_charge" ? "Liberar cobrança" : "Aprovar"}
                    </ClientActionButton>
                    <ClientActionButton
                      type="button"
                      tone="ghost"
                      className="min-h-11"
                      disabled={loading || Boolean(busyId)}
                      onClick={() => void decide(item.id, "rejected")}
                    >
                      <X className="h-3.5 w-3.5" />
                      Recusar
                    </ClientActionButton>
                  </>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : null}
      {!items.length && !error && (loading || nextCursor || notice) ? (
        <p role="status" className="mt-3 text-sm text-[var(--cliente-card-text-muted)]">
          {loading ? "Consultando revisões…" : nextCursor ? "Ainda há resultados para consultar." : "Nenhuma revisão comercial aguardando a equipe."}
        </p>
      ) : null}
      {nextCursor ? (
        <ClientActionButton type="button" className="mt-3 min-h-11" tone="secondary" disabled={loading || Boolean(busyId)} onClick={() => void load(nextCursor)}>
          {loading ? "Consultando…" : items.length ? "Ver mais revisões" : "Continuar consulta"}
        </ClientActionButton>
      ) : null}
    </PanelCard>
  );
}
