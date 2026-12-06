"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { authedFetch } from "@/app/lib/authed-fetch";
import { ClientActionButton, EmptyState, PageHeader, PanelCard } from "@/app/cliente/painel/components/ui";
import { isCampaignRecordId, scheduledCampaignsHref, type ScheduledCampaignRun } from "@/lib/campaign-run-results";
import { fetchInboxJson } from "@/lib/inbox-request";
import { CampaignRunResultsDrawer } from "../campaign-run-results-drawer";

const PAGE_SIZE = 16;
const scheduleDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLocaleLowerCase("pt-BR");
}

export default function ScheduledCampaignsPage() {
  const { tenant, hasCapability } = useClienteTenant();
  if (!tenant) return null;
  const listHref = `/cliente/painel/disparos?${new URLSearchParams({ tenantId: tenant.tenantId })}`;
  if (!hasCapability("manage_automations")) {
    return (
      <PanelCard className="space-y-3 p-5">
        <h1 className="text-lg font-semibold">Agendamentos de WhatsApp</h1>
        <p className="text-sm text-[var(--cliente-card-text-soft)]">Seu perfil precisa de permissão para gerenciar campanhas.</p>
        <Link href={listHref} className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--cliente-primary)]">Voltar a Disparos</Link>
      </PanelCard>
    );
  }
  return (
    <Suspense fallback={<p role="status" className="p-4 text-sm">Carregando agendamentos…</p>}>
      <ScheduledCampaignWorkspace key={JSON.stringify([tenant.tenantId, tenant.userId])} tenantId={tenant.tenantId} listHref={listHref} />
    </Suspense>
  );
}

function ScheduledCampaignWorkspace({ tenantId, listHref }: { tenantId: string; listHref: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const [items, setItems] = useState<ScheduledCampaignRun[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState(0);
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [campaignId] = params.getAll("campanha");
  const [runId] = params.getAll("envio");
  const hasSelection = params.has("campanha") || params.has("envio");
  const validSelection = isCampaignRecordId(campaignId) && isCampaignRecordId(runId) &&
    params.getAll("campanha").length === 1 && params.getAll("envio").length === 1;
  const schedulesHref = scheduledCampaignsHref(tenantId);
  const backLink = useRef<HTMLAnchorElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const { response, payload } = await fetchInboxJson<{ tenantId?: string; items?: ScheduledCampaignRun[]; error?: string }>(
          deadline => authedFetch(`/api/tenant/${encodeURIComponent(tenantId)}/outbound-campaigns/scheduled`, {
            signal: AbortSignal.any([deadline, controller.signal]),
          }), 20_000,
        );
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status)) setItems(null);
          throw new Error(payload.error || "Não foi possível consultar os agendamentos.");
        }
        if (payload.tenantId !== tenantId || !Array.isArray(payload.items)) {
          setItems(null);
          throw new Error("Não foi possível confirmar os agendamentos desta empresa.");
        }
        setItems(payload.items);
        setError("");
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Falha ao consultar os agendamentos.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [tenantId, request]);

  const refresh = useCallback(() => {
    setLoading(true);
    setRequest(current => current + 1);
  }, []);

  useEffect(() => {
    if (hasSelection || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) backLink.current?.focus();
  }, [hasSelection]);

  const query = searchable(search);
  const matching = items?.filter(item => !query || searchable(item.campaignName).includes(query)) ?? [];
  const selected = items?.find(item => item.campaignId === campaignId && item.runId === runId);

  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <Link ref={backLink} href={listHref} className="inline-flex min-h-11 w-fit items-center gap-2 rounded-lg text-sm font-medium text-[var(--cliente-primary)]">
        <ArrowLeft size={16} aria-hidden="true" /> Voltar a Disparos
      </Link>
      <PageHeader title="Agendamentos de WhatsApp" actions={
        <ClientActionButton type="button" tone="secondary" onClick={refresh} disabled={loading}>
          <RefreshCw size={15} aria-hidden="true" /> Atualizar
        </ClientActionButton>
      } />
      {error ? <p role="alert" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">{error}</p> : null}
      {hasSelection && !validSelection ? (
        <p role="alert" className="rounded-xl border border-[var(--cliente-border)] p-3 text-sm">O endereço deste agendamento está incompleto. Escolha um envio da lista.</p>
      ) : null}
      {loading ? <p role="status" className="text-sm text-[var(--cliente-card-text-soft)]">Consultando agendamentos…</p> : null}
      {items ? (
        <PanelCard className="overflow-hidden p-0">
          {items.length ? (
            <>
              <div className="grid gap-2 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--cliente-border)] pl-3 pr-1 focus-within:ring-2 focus-within:ring-[var(--cliente-primary)]">
                  <Search size={16} className="shrink-0 text-[var(--cliente-card-text-soft)]" aria-hidden="true" />
                  <input ref={searchInput} type="search" aria-label="Buscar campanha agendada" value={search} placeholder="Buscar campanha" onChange={event => {
                    setSearch(event.target.value);
                    setVisible(PAGE_SIZE);
                  }} className="min-h-11 w-full min-w-0 appearance-none bg-transparent pr-2 text-base outline-none sm:text-sm [&::-webkit-search-cancel-button]:hidden" />
                  {search ? (
                    <button type="button" aria-label="Limpar busca" className="grid size-11 shrink-0 place-items-center rounded-lg text-[var(--cliente-card-text-soft)] hover:bg-[var(--cliente-surface-hover)]" onClick={() => {
                      setSearch("");
                      setVisible(PAGE_SIZE);
                      searchInput.current?.focus();
                    }}>
                      <X size={16} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <p aria-live="polite" className="text-xs text-[var(--cliente-card-text-soft)]">
                  {matching.length} {matching.length === 1 ? "agendamento" : "agendamentos"}
                </p>
              </div>
              {matching.length ? (
                <ul aria-label="Campanhas agendadas" className="divide-y divide-[var(--cliente-border)] border-t border-[var(--cliente-border)]">
                  {matching.slice(0, visible).map(item => (
                    <li key={item.runId}>
                      <Link href={scheduledCampaignsHref(tenantId, item)} scroll={false}
                        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--cliente-surface-hover)]">
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-semibold">{item.campaignName}</span>
                          <span className="mt-1 block text-xs text-[var(--cliente-card-text-soft)]">
                            {item.scheduledAt ? (
                              <>{item.due ? "Horário previsto: " : ""}<time dateTime={item.scheduledAt}>{scheduleDate.format(new Date(item.scheduledAt))}</time></>
                            ) : "Horário indisponível"}
                          </span>
                        </span>
                        <ChevronRight size={16} className="shrink-0" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="px-4 pb-4 text-sm text-[var(--cliente-card-text-soft)]">Nenhuma campanha corresponde à busca.</p>}
              {matching.length > visible ? <div className="p-3"><ClientActionButton type="button" onClick={() => setVisible(current => current + PAGE_SIZE)}>Mostrar mais agendamentos</ClientActionButton></div> : null}
            </>
          ) : <div className="p-5"><EmptyState title="Nenhum disparo agendado" /></div>}
        </PanelCard>
      ) : null}
      {validSelection ? (
        <CampaignRunResultsDrawer
          key={JSON.stringify([campaignId, runId])}
          tenantId={tenantId}
          campaignId={campaignId}
          runId={runId}
          campaignName={selected?.campaignName || ""}
          onClose={() => {
            restoreFocus.current = true;
            router.replace(schedulesHref, { scroll: false });
          }}
          onCancelled={refresh}
          recoveryHref={listHref}
        />
      ) : null}
    </div>
  );
}
