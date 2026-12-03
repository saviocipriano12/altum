"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, Check, Clock3, Loader2, RefreshCw, ShieldCheck, Sparkles, X } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CardTitle, ClientActionButton, PanelCard, StateBadge } from "@/app/cliente/painel/components/ui";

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
};

type CommercialAgentActionSummary = {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  executed: number;
  expired: number;
  executionFailed: number;
  overdue: number;
  pendingAmount: number;
  approvedAmount: number;
  averageDecisionMinutes: number | null;
};

const EMPTY_SUMMARY: CommercialAgentActionSummary = {
  total: 0,
  pending: 0,
  approved: 0,
  rejected: 0,
  executed: 0,
  expired: 0,
  executionFailed: 0,
  overdue: 0,
  pendingAmount: 0,
  approvedAmount: 0,
  averageDecisionMinutes: null,
};

function actionLabel(type?: CommercialAgentAction["type"]) {
  if (type === "review_appointment") return "Agenda";
  if (type === "review_proposal") return "Proposta";
  if (type === "review_charge") return "Cobrança";
  return "Próximo passo";
}

function actionHref(item: CommercialAgentAction) {
  const leadId = encodeURIComponent(item.leadId || "");
  if (item.type === "review_appointment") return `/cliente/painel/agenda?leadId=${leadId}`;
  if (item.type === "review_proposal" || item.type === "review_charge") return `/cliente/painel/comercial?leadId=${leadId}`;
  return `/cliente/painel/crm?leadId=${leadId}`;
}

function formatMoney(amount?: number | null, currency = "BRL") {
  if (amount === null || amount === undefined) return "";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount);
}

function deadlineLabel(item: CommercialAgentAction) {
  if (!item.dueAt) return null;
  const dueAt = new Date(item.dueAt).getTime();
  if (!Number.isFinite(dueAt)) return null;
  const minutes = Math.round(Math.abs(dueAt - Date.now()) / 60_000);
  if (item.slaState === "overdue" || item.slaState === "escalate" || item.slaState === "expired") {
    return `${minutes} min fora do prazo`;
  }
  if (minutes < 60) return `${minutes} min para decidir`;
  return `${Math.ceil(minutes / 60)} h para decidir`;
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
  const [summary, setSummary] = useState<CommercialAgentActionSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/commercial-agent/actions?status=pending_approval`);
      const payload = (await response.json()) as {
        items?: CommercialAgentAction[];
        summary?: Partial<CommercialAgentActionSummary>;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "Falha ao carregar decisões da IA.");
      setItems(payload.items || []);
      setSummary({ ...EMPTY_SUMMARY, ...(payload.summary || {}) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar decisões da IA.");
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void load();
  }, [load]);

  function canReview(item: CommercialAgentAction) {
    return item.type === "review_charge" ? canManageCommercial : canEditLeads;
  }

  async function decide(actionId: string, decision: "approved" | "rejected") {
    setBusyId(actionId);
    setError(null);
    try {
      const response = await authedFetch(`/api/tenant/${tenantId}/commercial-agent/actions/${actionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Falha ao registrar a decisão.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao registrar a decisão.");
    } finally {
      setBusyId(null);
    }
  }

  // Modo compacto quando não há aprovações pendentes
  if (!loading && !error && items.length === 0) {
    return (
      <PanelCard className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-[12.5px] text-[var(--cliente-card-text-muted)]">
          <ShieldCheck className="h-4 w-4 text-[var(--cliente-success)]" />
          <span>
            <strong className="font-semibold text-[var(--cliente-card-text)]">Decisões preparadas pela IA:</strong>{" "}
            nenhuma proposta ou cobrança aguardando aprovação humana agora.
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--cliente-card-text-soft)] hover:text-[var(--cliente-card-text)]"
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
            title="Decisões preparadas pela IA"
            subtitle="A IA adianta o rascunho; uma pessoa aprova propostas, horários e cobranças antes de enviar."
          />
        </div>
        <ClientActionButton type="button" tone="ghost" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Atualizar
        </ClientActionButton>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <StateBadge label={`${summary.pending} aguardando`} tone={summary.pending ? "warning" : "success"} />
        {summary.overdue > 0 ? <StateBadge label={`${summary.overdue} fora do prazo`} tone="danger" /> : null}
        {summary.approved + summary.executed > 0 ? (
          <StateBadge label={`${summary.approved + summary.executed} aprovadas`} tone="success" />
        ) : null}
        {summary.approvedAmount > 0 ? (
          <StateBadge label={`${formatMoney(summary.approvedAmount)} liberados`} tone="success" />
        ) : null}
      </div>

      {error ? (
        <p className="mt-3 rounded-[8px] bg-[var(--cliente-danger-soft)] px-3 py-2 text-[12.5px] font-medium text-[var(--cliente-danger)]">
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
                  href={actionHref(item)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[var(--cliente-border)] px-2.5 text-[12px] font-medium text-[var(--cliente-card-text)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  Abrir contexto <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                {canReview(item) ? (
                  <>
                    <ClientActionButton
                      type="button"
                      tone="success"
                      disabled={busyId === item.id}
                      onClick={() => void decide(item.id, "approved")}
                    >
                      {busyId === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      {item.type === "review_charge" ? "Liberar cobrança" : "Aprovar"}
                    </ClientActionButton>
                    <ClientActionButton
                      type="button"
                      tone="ghost"
                      disabled={busyId === item.id}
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
    </PanelCard>
  );
}
