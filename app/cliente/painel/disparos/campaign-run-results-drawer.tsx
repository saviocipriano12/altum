"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { CircleHelp, RefreshCw, Search } from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { ClientActionButton, StateBadge } from "@/app/cliente/painel/components/ui";
import { campaignAudienceExclusionRows, campaignReplyHref, readCampaignRecoverySource, type CampaignRecipientReason, type CampaignRecipientStatus, type CampaignRunResults } from "@/lib/campaign-run-results";
import { supportCampaignHelpHref } from "@/lib/client-support";

const PAGE_SIZE = 25;
const statusLabels = {
  scheduled: { label: "Agendado", tone: "neutral", group: "pending" },
  queued: { label: "Na fila", tone: "neutral", group: "pending" },
  paused: { label: "Pausado", tone: "warning", group: "pending" },
  cancelled: { label: "Cancelado", tone: "neutral", group: "cancelled" },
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
  recovery_changed: "O resultado original mudou depois da revisão.",
};

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLocaleLowerCase("pt-BR");
}

export function CampaignRunResultsDrawer({ tenantId, campaignId, runId, campaignName, date, onClose, onOpenRecovery, onCancelled, recoveryHref }: {
  tenantId: string;
  campaignId: string;
  runId: string;
  campaignName: string;
  date?: string;
  onClose: () => void;
  onOpenRecovery?: (draft: Record<string, unknown>) => void;
  onCancelled: () => void;
  recoveryHref?: string;
}) {
  const labelId = useId();
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<CampaignRunResults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [mutation, setMutation] = useState<"recovery" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const actionRequest = useRef<AbortController | null>(null);
  const pendingCancellation = useRef(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const url = `/api/tenant/${encodeURIComponent(tenantId)}/outbound-campaigns/${encodeURIComponent(campaignId)}/runs/${encodeURIComponent(runId)}`;

  useEffect(() => () => actionRequest.current?.abort(), []);

  useEffect(() => {
    if (confirmCancel) keepButton.current?.focus();
  }, [confirmCancel]);

  useEffect(() => {
    const controller = new AbortController();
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
        if (payload.cancelled && pendingCancellation.current) {
          pendingCancellation.current = false;
          onCancelled();
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error && failure.name === "Error"
          ? failure.message : "Não foi possível consultar o resultado. Tente novamente.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [tenantId, campaignId, runId, request, url, onCancelled]);

  function refresh() {
    setLoading(true);
    setError(null);
    setRequest(current => current + 1);
  }

  async function prepareRecovery() {
    if (actionRequest.current || !onOpenRecovery) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    setMutation("recovery");
    setError(null);
    try {
      const response = await authedFetch(url, { method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
      const payload = await response.json().catch(() => null) as {
        tenantId?: string; campaignId?: string; runId?: string; draft?: Record<string, unknown>; error?: string;
      } | null;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) setResult(null);
        throw new Error(payload?.error || "Não foi possível preparar a recuperação.");
      }
      const draft = payload?.draft;
      const origin = readCampaignRecoverySource(draft?.recovery);
      if (payload?.tenantId !== tenantId || payload.campaignId !== campaignId || payload.runId !== runId ||
        !draft || draft.tenantId !== tenantId || typeof draft.id !== "string" || !draft.id ||
        origin?.sourceRunId !== runId || origin.sourceCampaignId !== campaignId) {
        throw new Error("Não foi possível confirmar o rascunho de recuperação.");
      }
      onOpenRecovery(draft);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error && failure.name === "Error"
        ? failure.message : "A recuperação ficou sem confirmação. Tente abrir o rascunho novamente.");
    } finally {
      actionRequest.current = null;
      if (!controller.signal.aborted) setMutation(null);
    }
  }

  async function cancelDispatch() {
    if (actionRequest.current || loading || !result?.cancelScheduledAt) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    pendingCancellation.current = true;
    setMutation("cancel");
    setError(null);
    try {
      const response = await authedFetch(url, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel_scheduled" }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      });
      const payload = await response.json().catch(() => null) as {
        tenantId?: string; campaignId?: string; runId?: string; status?: string; error?: string;
      } | null;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) setResult(null);
        throw new Error(payload?.error || "Não foi possível confirmar o cancelamento. Atualize o resultado.");
      }
      if (payload?.status !== "cancelled" || payload.tenantId !== tenantId || payload.campaignId !== campaignId || payload.runId !== runId) {
        throw new Error("A confirmação ficou incompleta. Atualize o resultado para conferir o agendamento.");
      }
      pendingCancellation.current = false;
      refresh();
      onCancelled();
    } catch (failure) {
      if (!controller.signal.aborted) {
        setResult(current => current ? { ...current, cancelScheduledAt: null } : null);
        setError(failure instanceof Error && failure.name === "Error"
          ? failure.message : "A confirmação demorou. Atualize o resultado para conferir o agendamento.");
      }
    } finally {
      actionRequest.current = null;
      if (!controller.signal.aborted) {
        setConfirmCancel(false);
        setMutation(null);
      }
    }
  }

  const query = searchable(search);
  const matching = result?.recipients.filter(item => (filter === "all" ||
    (filter === "responded" ? Boolean(item.response) : statusLabels[item.status].group === filter))
    && (!query || searchable(item.name).includes(query))) || [];

  const preflightRows = result?.preflightExclusions ? campaignAudienceExclusionRows(result.preflightExclusions) : [];
  const excluded = result?.preflightExcluded ?? 0;
  const preflightLabel = `${excluded} ${excluded === 1 ? "contato ficou fora na revisão do público" : "contatos ficaram fora na revisão do público"}`;
  const awaitingConfirmation = result?.recipients.filter(item => item.status === "pending_confirmation").length ?? 0;

  return (
    <CustomerProfileDrawer open onClose={onClose} title="Destinatários" subtitle={result?.campaignName || campaignName} showAvatar={false}>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {date ? <p className="mr-auto text-sm text-[var(--cliente-card-text-soft)]">Disparo de {date}</p> : null}
        {result && !mutation && !confirmCancel ? (
          <Link href={supportCampaignHelpHref(tenantId, { campaignId, runId })}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-[var(--cliente-primary)] hover:bg-[var(--cliente-surface-hover)]">
            <CircleHelp aria-hidden="true" className="h-4 w-4" /> Pedir ajuda com este disparo
          </Link>
        ) : null}
        <ClientActionButton tone="secondary" onClick={refresh} disabled={loading || Boolean(mutation)}>
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? "motion-safe:animate-spin" : ""}`} /> Atualizar
        </ClientActionButton>
      </div>
      {loading ? <p role="status" className="mt-3 text-sm text-[var(--cliente-card-text-soft)]">Consultando resultado…</p> : null}
      {error ? <p role="alert" className="mt-3 rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{error}</p> : null}
      {result ? (
        <div className="mt-5 space-y-4">
          {result.cancelled ? <p role="status" className="rounded-xl bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm">Agendamento cancelado.</p> : null}
          {result.cancelScheduledAt ? (
            <section aria-labelledby={`${labelId}-schedule`} className="space-y-2 rounded-xl border border-[var(--cliente-border)] px-3 py-3">
              <h3 id={`${labelId}-schedule`} className="text-sm font-semibold">
                Envio agendado para {new Date(result.cancelScheduledAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}
              </h3>
              {confirmCancel ? (
                <>
                  <p className="text-sm text-[var(--cliente-card-text-soft)]">Se o cancelamento for confirmado, ninguém deste disparo receberá a mensagem. A campanha volta a ser um rascunho.</p>
                  <div className="flex flex-wrap gap-2">
                    <ClientActionButton ref={keepButton} type="button" tone="secondary" disabled={Boolean(mutation)} onClick={() => {
                      setConfirmCancel(false);
                      requestAnimationFrame(() => cancelButton.current?.focus());
                    }}>Manter agendamento</ClientActionButton>
                    <ClientActionButton type="button" tone="danger" disabled={loading || Boolean(mutation)} onClick={() => void cancelDispatch()}>
                      {mutation === "cancel" ? "Cancelando…" : "Confirmar cancelamento"}
                    </ClientActionButton>
                  </div>
                </>
              ) : (
                <ClientActionButton ref={cancelButton} type="button" tone="secondary" disabled={loading || Boolean(mutation)} onClick={() => setConfirmCancel(true)}>
                  Cancelar agendamento
                </ClientActionButton>
              )}
            </section>
          ) : null}
          {!result.audienceKnown ? <p className="text-sm text-[var(--cliente-card-text-soft)]">Este disparo tem somente os registros individuais disponíveis no histórico.</p> : null}
          {excluded > 0 && (preflightRows.length ? (
            <details className="rounded-xl border border-[var(--cliente-border)] px-3">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">{preflightLabel}</summary>
              <ul className="space-y-1 border-t border-[var(--cliente-border)] py-3 text-sm text-[var(--cliente-card-text-soft)]">
                {preflightRows.map(({ label, value }) => (
                  <li key={label} className="flex justify-between gap-3">
                    <span>{label}</span><span className="tabular-nums">{value}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : <p className="text-sm text-[var(--cliente-card-text-soft)]">{preflightLabel}.</p>)}
          {awaitingConfirmation > 0 ? (
            <p className="rounded-xl bg-[var(--cliente-surface-muted)] px-3 py-2 text-sm text-[var(--cliente-card-text-soft)]">
              {awaitingConfirmation} {awaitingConfirmation === 1 ? "envio aguarda" : "envios aguardam"} confirmação do canal. Use Atualizar para conferir o resultado antes de tentar enviar de novo.
            </p>
          ) : null}
          {result.recovery?.started ? <p className="text-sm text-[var(--cliente-card-text-soft)]">A recuperação deste envio já consta no histórico.</p> : null}
          {result.recovery && result.recovery.eligibleCount > 0 && !result.recovery.started ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cliente-border)] px-3 py-2">
              <p className="text-sm text-[var(--cliente-card-text-soft)]">
                {result.recovery.eligibleCount} {result.recovery.eligibleCount === 1 ? "falha confirmada" : "falhas confirmadas"}
              </p>
              {onOpenRecovery ? <ClientActionButton tone="secondary" onClick={() => void prepareRecovery()} disabled={Boolean(mutation) || loading}>
                {mutation === "recovery" ? "Preparando rascunho…" : "Preparar recuperação"}
              </ClientActionButton> : recoveryHref ? (
                <Link href={recoveryHref} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--cliente-primary)]">Abrir Disparos</Link>
              ) : <p className="text-sm text-[var(--cliente-card-text-soft)]">Salve a edição atual para abrir outro rascunho.</p>}
            </div>
          ) : null}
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
                  <option value="responded">Responderam</option>
                  <option value="sent">Enviados, entregues e lidos</option>
                  <option value="pending">Em andamento</option>
                  {result.cancelled ? <option value="cancelled">Cancelados</option> : null}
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
                    const response = item.response;
                    const replyHref = campaignReplyHref(tenantId, { campaignId, runId }, response?.reference);
                    return (
                      <li key={item.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-3 py-3">
                        <div className="min-w-0 flex-1 basis-[8rem]">
                          <p className="break-words text-sm font-semibold text-[var(--cliente-card-text)]">{item.name}</p>
                          {reason ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">{reason}</p> : null}
                          {response ? <p className="mt-1 text-xs text-[var(--cliente-card-text-soft)]">
                            {response.kind === "quoted" ? "Respondeu ao disparo" : "Respondeu na conversa"} ·{" "}
                            <time dateTime={response.at}>{new Date(response.at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</time>
                          </p> : null}
                          {replyHref ? <Link href={replyHref}
                            aria-label={`Abrir resposta de ${item.name}`}
                            className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-[var(--cliente-primary)] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2">
                            Abrir resposta
                          </Link> : null}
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
