"use client";

import { useEffect, useId, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { ClientActionButton, StateBadge } from "@/app/cliente/painel/components/ui";
import type { CampaignRecipientReason, CampaignRecipientStatus, CampaignRunResults } from "@/lib/campaign-run-results";

const PAGE_SIZE = 25;
const statusLabels = {
  scheduled: { label: "Agendado", tone: "neutral", group: "pending" },
  queued: { label: "Na fila", tone: "neutral", group: "pending" },
  paused: { label: "Pausado", tone: "warning", group: "pending" },
  pending_confirmation: { label: "Aguardando confirmação", tone: "warning", group: "pending" },
  sent: { label: "Enviado", tone: "success", group: "sent" },
  delivered: { label: "Entregue", tone: "success", group: "sent" },
  read: { label: "Lido", tone: "success", group: "sent" },
  skipped: { label: "Ignorado", tone: "warning", group: "skipped" },
  failed: { label: "Falhou", tone: "danger", group: "failed" },
  unavailable: { label: "Sem detalhe", tone: "neutral", group: "unavailable" },
} as const satisfies Record<CampaignRecipientStatus, { label: string; tone: string; group: string }>;
const reasons: Partial<Record<CampaignRecipientReason, string>> = {
  phone_changed: "O telefone mudou depois da revisão.",
  contact_unavailable: "O contato ou número ficou indisponível.",
  compliance: "Preferências do contato ou intervalo mínimo entre disparos.",
};

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLocaleLowerCase("pt-BR");
}

export function CampaignRunResultsDrawer({ tenantId, campaignId, runId, campaignName, date, onClose }: {
  tenantId: string;
  campaignId: string;
  runId: string;
  campaignName: string;
  date?: string;
  onClose: () => void;
}) {
  const labelId = useId();
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<CampaignRunResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);

  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/tenant/${encodeURIComponent(tenantId)}/outbound-campaigns/${encodeURIComponent(campaignId)}/runs/${encodeURIComponent(runId)}`;
    async function load() {
      try {
        const response = await authedFetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
        const payload = await response.json().catch(() => null) as (CampaignRunResults & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) setResult(null);
          throw new Error(payload?.error || "Não foi possível consultar o resultado.");
        }
        if (!payload || payload.tenantId !== tenantId || payload.campaignId !== campaignId ||
          payload.runId !== runId || !Array.isArray(payload.recipients)) {
          setResult(null);
          throw new Error("Não foi possível confirmar o resultado deste envio.");
        }
        setResult(payload);
        setError(null);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error && failure.name === "Error"
          ? failure.message : "Não foi possível consultar o resultado. Tente novamente.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [tenantId, campaignId, runId, request]);

  function refresh() {
    setLoading(true);
    setError(null);
    setRequest(current => current + 1);
  }

  const query = searchable(search);
  const matching = result?.recipients.filter(item => (filter === "all" || statusLabels[item.status].group === filter)
    && (!query || searchable(item.name).includes(query))) || [];

  return (
    <CustomerProfileDrawer open onClose={onClose} title="Destinatários" subtitle={campaignName} showAvatar={false}>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {date ? <p className="mr-auto text-sm text-[var(--cliente-card-text-soft)]">Disparo de {date}</p> : null}
        <ClientActionButton tone="secondary" onClick={refresh} disabled={loading}>
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? "motion-safe:animate-spin" : ""}`} /> Atualizar
        </ClientActionButton>
      </div>
      {loading ? <p role="status" className="mt-3 text-sm text-[var(--cliente-card-text-soft)]">Consultando resultado…</p> : null}
      {error ? <p role="alert" className="mt-3 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{error}</p> : null}
      {result ? (
        <div className="mt-5 space-y-4">
          {!result.audienceKnown ? <p className="text-sm text-[var(--cliente-card-text-soft)]">Este disparo tem somente os registros individuais disponíveis no histórico.</p> : null}
          {result.preflightExcluded ? <p className="text-sm text-[var(--cliente-card-text-soft)]">
            {result.preflightExcluded} {result.preflightExcluded === 1 ? "contato ficou fora da fila na revisão do público." : "contatos ficaram fora da fila na revisão do público."}
          </p> : null}
          {result.recipients.length ? (
            <>
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <label htmlFor={labelId} className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--cliente-border)] px-3 focus-within:ring-2 focus-within:ring-[var(--cliente-primary)]">
                  <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--cliente-card-text-soft)]" />
                  <span className="sr-only">Buscar destinatário</span>
                  <input id={labelId} type="search" placeholder="Buscar por nome" value={search}
                    onChange={event => { setSearch(event.target.value); setVisible(PAGE_SIZE); }}
                    className="min-h-11 w-full min-w-0 bg-transparent text-base outline-none sm:text-sm" />
                </label>
                <select aria-label="Filtrar por situação" value={filter}
                  onChange={event => { setFilter(event.target.value); setVisible(PAGE_SIZE); }}
                  className="min-h-11 min-w-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 text-base sm:text-sm">
                  <option value="all">Todas as situações</option>
                  <option value="sent">Enviados, entregues e lidos</option>
                  <option value="pending">Em andamento</option>
                  <option value="skipped">Ignorados</option>
                  <option value="failed">Falhas</option>
                  <option value="unavailable">Sem detalhe</option>
                </select>
              </div>
              <p aria-live="polite" className="text-xs text-[var(--cliente-card-text-soft)]">
                {matching.length} {matching.length === 1 ? "destinatário encontrado" : "destinatários encontrados"}
              </p>
              {matching.length ? (
                <ul aria-label="Resultado por destinatário" className="divide-y divide-[var(--cliente-border)] rounded-xl border border-[var(--cliente-border)]">
                  {matching.slice(0, visible).map(item => {
                    const state = statusLabels[item.status];
                    const reason = item.reason ? reasons[item.reason] : null;
                    return (
                      <li key={item.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-3 py-3">
                        <div className="min-w-0 flex-1 basis-[8rem]">
                          <p className="break-words text-sm font-semibold text-[var(--cliente-card-text)]">{item.name}</p>
                          {reason ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{reason}</p> : null}
                        </div>
                        <StateBadge label={state.label} tone={state.tone} />
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="text-sm text-[var(--cliente-card-text-soft)]">Nenhum destinatário corresponde à busca e aos filtros.</p>}
              {matching.length > visible ? <ClientActionButton tone="secondary" onClick={() => setVisible(current => current + PAGE_SIZE)}>
                Mostrar mais destinatários
              </ClientActionButton> : null}
            </>
          ) : <p className="text-sm text-[var(--cliente-card-text-soft)]">Ainda não há registros individuais para este envio.</p>}
        </div>
      ) : null}
    </CustomerProfileDrawer>
  );
}
