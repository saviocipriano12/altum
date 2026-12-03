"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CalendarPlus,
  CheckCircle2,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import {
  ClientActionButton,
  ClientTabs,
  PageHeader,
  PanelCard,
  StatStrip,
  StateBadge,
} from "@/app/cliente/painel/components/ui";
import {
  CrmAvatar,
  CrmButton,
  CrmEmpty,
  CrmInput,
  CrmNotice,
  CrmSelect,
  CrmWorkspace,
  formatCrmDate,
  toCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";
import { getPipelineStageLabel } from "@/lib/pipeline";

type FollowUpItem = {
  id: string;
  leadId: string;
  title: string;
  type: string;
  priority: string;
  dynamicPriority?: string;
  status: "pending" | "done";
  dueAt?: unknown;
  overdue?: boolean;
  dueToday?: boolean;
  silenceHours?: number;
  lead?: {
    id: string;
    nome: string;
    empresa?: string;
    telefone?: string;
    owner?: string;
    ownerId?: string;
    heat?: string;
    priority?: string;
    pipelineStage?: string;
  } | null;
};

type FollowUpsResponse = {
  summary?: {
    total?: number;
    pending?: number;
    done?: number;
    overdue?: number;
    dueToday?: number;
    proposal?: number;
  };
  items?: FollowUpItem[];
  error?: string;
};

type ViewKey = "now" | "today" | "proposal" | "silent" | "all" | "done";

function millis(value: unknown) {
  return toCrmDate(value)?.getTime() || 0;
}

function isProposal(item: FollowUpItem) {
  return `${item.title} ${item.type}`.toLowerCase().includes("proposta");
}

function isUrgent(item: FollowUpItem) {
  const priority = String(item.dynamicPriority || item.priority || "").toLowerCase();
  return (
    item.status === "pending" &&
    (item.overdue || item.dueToday || priority === "urgent" || priority === "high" || isProposal(item))
  );
}

export default function ClienteFollowUpsPage() {
  const { tenant, hasCapability } = useClienteTenant();
  const searchParams = useSearchParams();
  const canOperate = hasCapability("edit_leads");
  const focusLeadId = searchParams.get("leadId") || "";
  const focusTaskId = searchParams.get("taskId") || "";

  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [summary, setSummary] = useState<FollowUpsResponse["summary"]>({});
  const [view, setView] = useState<ViewKey>("now");
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!tenant?.tenantId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/follow-ups`);
      const payload = (await res.json()) as FollowUpsResponse;
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao carregar retornos.");
      setItems(payload.items || []);
      setSummary(payload.summary || {});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar retornos.");
    } finally {
      setLoading(false);
    }
  }, [tenant?.tenantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (loading || !focusTaskId) return;
    window.requestAnimationFrame(() => {
      document.getElementById(`task-${focusTaskId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [focusTaskId, loading]);

  const owners = useMemo(() => {
    const map = new Map<string, string>();
    items.forEach((item) => {
      if (item.lead?.ownerId) map.set(item.lead.ownerId, item.lead.owner || "Responsável");
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [items]);

  const silentCount = useMemo(
    () => items.filter((item) => item.status === "pending" && (item.silenceHours || 0) >= 24).length,
    [items]
  );

  const filteredItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items
      .filter((item) => {
        if (focusLeadId && item.leadId !== focusLeadId) return false;
        if (!focusLeadId && view === "now" && !isUrgent(item)) return false;
        if (!focusLeadId && view === "today" && !(item.status === "pending" && item.dueToday)) return false;
        if (!focusLeadId && view === "proposal" && !(item.status === "pending" && isProposal(item))) return false;
        if (!focusLeadId && view === "silent" && !(item.status === "pending" && (item.silenceHours || 0) >= 24)) {
          return false;
        }
        if (!focusLeadId && view === "all" && item.status !== "pending") return false;
        if (!focusLeadId && view === "done" && item.status !== "done") return false;
        if (owner === "unassigned" && item.lead?.ownerId) return false;
        if (owner !== "all" && owner !== "unassigned" && item.lead?.ownerId !== owner) return false;
        if (!term) return true;
        return `${item.title} ${item.type} ${item.lead?.nome || ""} ${item.lead?.empresa || ""} ${item.lead?.owner || ""}`
          .toLowerCase()
          .includes(term);
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "done" ? 1 : -1;
        if (Number(a.overdue) !== Number(b.overdue)) return Number(b.overdue) - Number(a.overdue);
        if (Number(a.dueToday) !== Number(b.dueToday)) return Number(b.dueToday) - Number(a.dueToday);
        return millis(a.dueAt) - millis(b.dueAt);
      });
  }, [focusLeadId, items, owner, search, view]);

  async function toggleTask(item: FollowUpItem) {
    if (!tenant?.tenantId || !item.leadId || !canOperate) return;
    setBusyTaskId(item.id);
    setError(null);
    setNotice(null);
    const nextStatus = item.status === "done" ? "pending" : "done";
    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${item.leadId}/tasks/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar retorno.");
      setNotice(nextStatus === "done" ? "Retorno concluído." : "Retorno reaberto.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar retorno.");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function snoozeTask(item: FollowUpItem, daysAhead: number) {
    if (!tenant?.tenantId || !item.leadId || !canOperate) return;
    setBusyTaskId(item.id);
    setError(null);
    setNotice(null);
    try {
      const due = new Date();
      due.setDate(due.getDate() + daysAhead);
      due.setHours(10, 0, 0, 0);
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${item.leadId}/tasks/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueAt: due.toISOString() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao reagendar retorno.");
      setNotice(`Retorno reagendado para daqui a ${daysAhead} dia(s).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao reagendar retorno.");
    } finally {
      setBusyTaskId(null);
    }
  }

  return (
    <CrmWorkspace>
      <div data-v4-clean className="space-y-3.5">
        <PageHeader
          title="Retornos Comerciais"
          subtitle="Acompanhamento rápido de clientes pendentes, propostas abertas e negociações em silêncio."
          actions={
            <>
              <ClientActionButton type="button" tone="secondary" onClick={() => void loadData()}>
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Atualizar
              </ClientActionButton>
              <Link
                href="/cliente/painel/agenda"
                data-v4-solid
                className="inline-flex min-h-9 max-sm:min-h-11 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--cliente-primary-hover)]"
              >
                <CalendarPlus className="h-3.5 w-3.5" />
                Agenda unificada
              </Link>
            </>
          }
        />

        {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
        {notice ? <CrmNotice tone="green">{notice}</CrmNotice> : null}
        {focusLeadId ? (
          <CrmNotice tone="blue">
            Filtrando retornos deste cliente.{" "}
            <Link href="/cliente/painel/follow-ups" className="font-semibold underline">
              Mostrar todos
            </Link>
          </CrmNotice>
        ) : null}

        <StatStrip
          items={[
            {
              label: "Atrasados",
              value: String(summary?.overdue ?? 0),
              detail: "Risco de esfriar a venda",
              badge: (summary?.overdue || 0) > 0 ? "Urgente" : undefined,
              tone: (summary?.overdue || 0) > 0 ? "danger" : "success",
            },
            {
              label: "Para hoje",
              value: String(summary?.dueToday ?? 0),
              detail: "Contatos combinados hoje",
              tone: "warning",
            },
            {
              label: "Propostas em aberto",
              value: String(summary?.proposal ?? 0),
              detail: "Cobrar decisão comercial",
              tone: "ai",
            },
            {
              label: "Silêncio 24h+",
              value: String(silentCount),
              detail: `${summary?.pending ?? 0} pendentes no total`,
            },
          ]}
        />

        {/* Single-Row Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 shadow-[var(--cliente-shadow-soft)]">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-[280px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-text-soft)]" />
              <CrmInput
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar contato, empresa ou tarefa..."
                className="w-full pl-8"
              />
            </div>

            <ClientTabs
              value={view}
              onChange={(val) => setView(val as ViewKey)}
              items={[
                { value: "now", label: "Prioridade" },
                { value: "today", label: "Hoje" },
                { value: "proposal", label: "Propostas" },
                { value: "silent", label: `Silêncio (${silentCount})` },
                { value: "all", label: "Todos" },
                { value: "done", label: "Concluídos" },
              ]}
            />
          </div>

          <CrmSelect
            aria-label="Filtrar por responsável"
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
            className="w-auto min-w-[165px]"
          >
            <option value="all">Toda a equipe</option>
            <option value="unassigned">Sem responsável</option>
            {owners.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </CrmSelect>
        </div>

        {/* Clean High-Density List */}
        <PanelCard className="overflow-hidden">
          {loading ? (
            <div className="p-6 text-center text-xs text-[var(--cliente-text-soft)]">
              <Loader2 className="mx-auto mb-2 h-4 w-4 animate-spin" />
              Carregando retornos...
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="p-5">
              <CrmEmpty
                title="Nenhum retorno neste filtro"
                description="Altere o recorte acima ou agende novos acompanhamentos pela conversa ou funil."
              />
            </div>
          ) : (
            <div className="divide-y divide-[var(--cliente-border-subtle)]">
              {filteredItems.map((item) => (
                <article
                  id={`task-${item.id}`}
                  key={item.id}
                  className={`flex flex-col gap-3 px-4 py-3 hover:bg-[var(--cliente-surface-hover)] lg:flex-row lg:items-center lg:justify-between ${
                    focusTaskId === item.id ? "bg-[var(--cliente-primary-soft)]" : ""
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CrmAvatar
                        name={item.lead?.nome || "Contato"}
                        subtitle={item.lead?.empresa || item.lead?.telefone || "Cliente"}
                        size="sm"
                      />
                      <StateBadge
                        label={item.overdue ? "Atrasado" : item.dueToday ? "Hoje" : "Retorno"}
                        tone={item.overdue ? "danger" : item.dueToday ? "warning" : "neutral"}
                      />
                      {item.lead?.pipelineStage ? (
                        <StateBadge
                          label={getPipelineStageLabel(item.lead.pipelineStage)}
                          tone="info"
                        />
                      ) : null}
                      {item.lead?.owner ? (
                        <span className="text-[11px] text-[var(--cliente-text-soft)]">
                          · {item.lead.owner}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1.5 text-[13px] font-medium text-[var(--cliente-text)]">
                      {item.title || "Retorno comercial"} ·{" "}
                      <span className="font-normal text-[var(--cliente-text-soft)] tabular-nums">
                        {formatCrmDate(item.dueAt, "Sem prazo")}
                      </span>
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Link
                      href={`/cliente/painel/inbox?leadId=${encodeURIComponent(item.leadId)}`}
                      className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" />
                      Chamar
                    </Link>
                    <Link
                      href={`/cliente/painel/crm?leadId=${encodeURIComponent(item.leadId)}`}
                      className="inline-flex h-8 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]"
                    >
                      Ficha
                    </Link>
                    {canOperate && item.status === "pending" ? (
                      <button
                        type="button"
                        disabled={busyTaskId === item.id}
                        onClick={() => void snoozeTask(item, 1)}
                        className="inline-flex h-8 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2 text-xs font-medium text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-surface-hover)] hover:text-[var(--cliente-text)]"
                        title="Adiar para amanhã às 10h"
                      >
                        +1d
                      </button>
                    ) : null}
                    <CrmButton
                      type="button"
                      tone={item.status === "done" ? "secondary" : "green"}
                      disabled={!canOperate || busyTaskId === item.id}
                      onClick={() => void toggleTask(item)}
                      className="!min-h-8 !px-2.5 !py-1 !text-xs"
                    >
                      {busyTaskId === item.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {item.status === "done" ? "Reabrir" : "Concluir"}
                    </CrmButton>
                  </div>
                </article>
              ))}
            </div>
          )}
        </PanelCard>
      </div>
    </CrmWorkspace>
  );
}
