"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { commercialHref, commercialRecordId } from "@/lib/client-commercial-navigation";
import { proposalStatus, proposalStatusLabel } from "@/lib/commercial-proposal-status";
import { fetchInboxJson } from "@/lib/inbox-request";
import { formatCrmMoney } from "./crm-workspace";

type Proposal = Parameters<typeof proposalStatus>[0] & {
  id: string;
  tenantId: string;
  leadId: string;
  titulo?: string;
  valorTotal?: number | null;
};

export function OpportunityProposals({ tenantId, leadId, returnTo, onNavigate, className }: {
  tenantId: string;
  leadId: string;
  returnTo?: string | null;
  onNavigate?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ proposals: Proposal[] } | { error: string } | null>(null);
  const listHref = commercialHref("proposals", { tenantId, leadId, returnTo });

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ leadId });
    const path = `/api/tenant/${encodeURIComponent(tenantId)}/budgets?${query}`;
    const fallback = "Não foi possível consultar as propostas desta oportunidade.";
    void fetchInboxJson<{ tenantId?: string; leadId?: string; items?: Proposal[]; error?: string }>(signal =>
      authedFetch(path, { cache: "no-store", signal: AbortSignal.any([controller.signal, signal]) }), 15_000
    ).then(({ response, payload }) => {
      if (controller.signal.aborted) return;
      if (!response.ok || payload.tenantId !== tenantId || payload.leadId !== leadId || !Array.isArray(payload.items)) {
        setResult({ error: payload.error || fallback });
        return;
      }
      setResult({ proposals: payload.items.filter(item =>
        item.tenantId === tenantId && item.leadId === leadId && commercialRecordId(item.id)) });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: fallback });
    });
    return () => controller.abort();
  }, [attempt, leadId, open, tenantId]);

  return <details className={className} onToggle={event => {
    const expanded = event.currentTarget.open;
    if (expanded !== open) {
      setResult(null);
      setOpen(expanded);
    }
  }}>
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Propostas da oportunidade</summary>
    {!result ? <p role="status" className="pb-2 text-sm text-[var(--cliente-card-text-soft)]">Carregando propostas…</p>
      : "error" in result ? <div className="pb-2 text-sm">
        <p role="alert">{result.error}</p>
        <button type="button" className="min-h-11 font-semibold text-[var(--cliente-primary)] underline" onClick={() => {
          setResult(null);
          setAttempt(value => value + 1);
        }}>Tentar novamente</button>
      </div> : result.proposals.length ? <ul aria-label="Propostas vinculadas" className="divide-y divide-[var(--cliente-border)]">
        {result.proposals.slice(0, 3).map(proposal => {
          const title = proposal.titulo?.trim() || "Proposta sem título";
          const status = proposalStatusLabel(proposalStatus(proposal));
          return <li key={proposal.id}>
            <Link href={commercialHref("proposals", { tenantId, leadId, recordId: proposal.id, returnTo })}
              prefetch={false} onNavigate={onNavigate} aria-label={`Abrir proposta · ${title} · ${status}`}
              className="flex min-h-11 items-center gap-2 rounded-lg px-1.5 py-2 text-sm hover:bg-[var(--cliente-surface-hover)] focus-visible:outline-2">
              <span className="min-w-0 flex-1">
                <span className="block break-words font-semibold">{title}</span>
                <span className="block text-xs text-[var(--cliente-card-text-soft)]">{status}
                  {typeof proposal.valorTotal === "number" ? ` · ${formatCrmMoney(proposal.valorTotal)}` : ""}
                </span>
              </span>
              <ChevronRight size={15} className="shrink-0" aria-hidden="true" />
            </Link>
          </li>;
        })}
      </ul> : <p className="pb-2 text-sm text-[var(--cliente-card-text-soft)]">Ainda não há propostas vinculadas.</p>}
    {result && "proposals" in result && result.proposals.length > 3 ? <Link href={listHref} onNavigate={onNavigate}
      className="inline-flex min-h-11 items-center px-1.5 text-sm font-semibold text-[var(--cliente-primary)] hover:underline">
      Abrir lista de propostas
    </Link> : null}
  </details>;
}
