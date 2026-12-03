"use client";

import Link from "next/link";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Loader2,
  MapPin,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Video,
  XCircle,
} from "lucide-react";
import { AppointmentTimeDialog } from "../components/appointment-time-dialog";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmDetailRequests, crmDetailScope } from "@/lib/crm-detail-refresh";
import { fetchInboxJson } from "@/lib/inbox-request";
import { requestPostSaleConversation } from "@/lib/post-sale-conversation-request";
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
  CrmButton,
  CrmEmpty,
  CrmInput,
  CrmNotice,
  CrmSelect,
  CrmTextarea,
  CrmWorkspace,
  formatCrmDate,
  toCrmDate,
} from "@/app/cliente/painel/components/crm-workspace";

type LeadItem = {
  id: string;
  nome?: string;
  empresa?: string;
  owner?: string;
  ownerId?: string;
};

type AppointmentItem = {
  version?: number;
  expectedRevision?: string;
  id: string;
  leadId?: string | null;
  leadName?: string | null;
  leadCompany?: string | null;
  title?: string;
  type?: string;
  status?: string;
  startAt?: string | null;
  endAt?: string | null;
  location?: string | null;
  meetingUrl?: string | null;
  notes?: string | null;
  ownerUserId?: string | null;
  ownerName?: string | null;
};

type FollowUpTask = {
  id: string;
  leadId: string;
  title: string;
  status: "pending" | "done";
  shopifyPostSale?: boolean;
  version?: number;
  expectedRevision?: string;
  dueAt?: unknown;
  overdue?: boolean;
  dueToday?: boolean;
  lead?: {
    id: string;
    nome: string;
    empresa?: string;
    owner?: string;
  } | null;
};

type AppointmentForm = {
  leadId: string;
  title: string;
  type: string;
  startAt: string;
  location: string;
  meetingUrl: string;
  notes: string;
};

type TaskForm = {
  leadId: string;
  title: string;
  dueAt: string;
};

type UnifiedItem =
  | {
      kind: "appointment";
      id: string;
      sortMs: number;
      bucket: "overdue" | "today" | "upcoming" | "done";
      raw: AppointmentItem;
    }
  | {
      kind: "task";
      id: string;
      sortMs: number;
      bucket: "overdue" | "today" | "upcoming" | "done";
      raw: FollowUpTask;
    };

const typeOptions = [
  { value: "reuniao", label: "Reunião" },
  { value: "call", label: "Ligação" },
  { value: "demo", label: "Demonstração" },
  { value: "visita", label: "Visita presencial" },
];

function makeDefaultStart(hoursFromNow = 1) {
  const date = new Date();
  date.setMinutes(date.getMinutes() + hoursFromNow * 60);
  date.setSeconds(0, 0);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function isOpenAppointment(item: AppointmentItem) {
  return item.status !== "completed" && item.status !== "canceled" && item.status !== "no_show";
}

function classifyDateBucket(date: Date | null, isCompleted: boolean): "overdue" | "today" | "upcoming" | "done" {
  if (isCompleted) return "done";
  if (!date) return "upcoming";
  const now = new Date();
  if (date.getTime() < now.getTime() && date.toDateString() !== now.toDateString()) {
    return "overdue";
  }
  if (date.getTime() < now.getTime()) {
    return "overdue";
  }
  if (date.toDateString() === now.toDateString()) {
    return "today";
  }
  return "upcoming";
}

function appointmentStatusBadge(status?: string) {
  if (status === "draft") return { label: "Sugestão da IA", tone: "ai" as const };
  if (status === "completed") return { label: "Concluído", tone: "success" as const };
  if (status === "confirmed") return { label: "Confirmado", tone: "info" as const };
  if (status === "canceled") return { label: "Cancelado", tone: "danger" as const };
  if (status === "no_show") return { label: "Não compareceu", tone: "danger" as const };
  return { label: "Marcado", tone: "warning" as const };
}

export default function ClienteAgendaPage() {
  const { tenant } = useClienteTenant();
  const params = useSearchParams();
  const scope = JSON.stringify([
    tenant?.tenantId,
    tenant?.userId,
    params.get("leadId"),
    params.get("appointmentId"),
    tenant?.tenantRole,
  ]);
  return <UnifiedAgendaWorkspace key={scope} />;
}

function UnifiedAgendaWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadIdFromQuery = searchParams.get("leadId") || "";
  const appointmentIdFromQuery = searchParams.get("appointmentId") || "";
  const initialKind =
    searchParams.get("view") === "appointments"
      ? "appointments"
      : searchParams.get("view") === "returns"
        ? "tasks"
        : "all";

  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canOperate = hasCapability("edit_leads");
  const canOpenPostSale = canOperate && hasCapability("respond_inbox") && hasModule("inbox");
  const hasAssistedMeetings = hasModule("assisted_meetings");

  const [kindFilter, setKindFilter] = useState<"all" | "appointments" | "tasks">(initialKind);
  const [statusFilter, setStatusFilter] = useState<"open" | "done">("open");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);
  const [tasks, setTasks] = useState<FollowUpTask[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [drawerMode, setDrawerMode] = useState<"appointment" | "task" | null>(null);
  const [scheduleDraft, setScheduleDraft] = useState<AppointmentItem | null>(null);
  const [completedFollowUpPrompt, setCompletedFollowUpPrompt] = useState<{
    leadId: string;
    leadName: string;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [appointmentForm, setAppointmentForm] = useState<AppointmentForm>({
    leadId: leadIdFromQuery,
    title: "",
    type: "reuniao",
    startAt: makeDefaultStart(1),
    location: "",
    meetingUrl: "",
    notes: "",
  });

  const [taskForm, setTaskForm] = useState<TaskForm>({
    leadId: leadIdFromQuery,
    title: "",
    dueAt: makeDefaultStart(24),
  });

  const requests = useRef(new CrmDetailRequests());
  const active = useRef(false);
  const writeLock = useRef(false);
  const scope = crmDetailScope(tenant?.tenantId, tenant?.userId, leadIdFromQuery || null);

  const loadAgenda = useCallback(async () => {
    if (!tenant?.tenantId || !active.current) return;
    const ticket = requests.current.begin(scope);
    if (!ticket) return;
    const current = () => requests.current.accepts(ticket, scope);
    setLoading(true);
    setError(null);

    try {
      const [aptRes, followRes, leadsRes] = await Promise.all([
        fetchInboxJson<{ items?: AppointmentItem[]; error?: string }>(
          (signal) =>
            authedFetch(`/api/tenant/${tenant.tenantId}/appointments`, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
        fetchInboxJson<{ items?: FollowUpTask[]; error?: string }>(
          (signal) =>
            authedFetch(`/api/tenant/${tenant.tenantId}/follow-ups`, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
        fetchInboxJson<{ items?: LeadItem[]; error?: string }>(
          (signal) =>
            authedFetch(`/api/tenant/${tenant.tenantId}/leads?limit=120&view=compact`, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
      ]);

      if (!current()) return;

      if (aptRes.response.ok) setAppointments(aptRes.payload.items || []);
      if (followRes.response.ok) setTasks(followRes.payload.items || []);
      if (leadsRes.response.ok) setLeads(leadsRes.payload.items || []);

      if (!aptRes.response.ok && !followRes.response.ok) {
        throw new Error(aptRes.payload.error || "Falha ao carregar a agenda.");
      }
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : "Falha ao carregar a agenda.");
    } finally {
      if (current()) setLoading(false);
      requests.current.finish(ticket);
    }
  }, [tenant?.tenantId, scope]);

  useEffect(() => {
    active.current = true;
    const manager = requests.current;
    void loadAgenda();
    return () => {
      active.current = false;
      manager.cancelScope(scope);
    };
  }, [loadAgenda, scope]);

  const unifiedItems = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    const result: UnifiedItem[] = [];

    if (appointmentIdFromQuery || kindFilter === "all" || kindFilter === "appointments") {
      for (const apt of appointments) {
        if (leadIdFromQuery && apt.leadId !== leadIdFromQuery) continue;
        const open = isOpenAppointment(apt);
        if (appointmentIdFromQuery ? apt.id !== appointmentIdFromQuery : (statusFilter === "open") !== open) continue;

        if (term) {
          const text = `${apt.title || ""} ${apt.leadName || ""} ${apt.leadCompany || ""} ${apt.ownerName || ""}`.toLowerCase();
          if (!text.includes(term)) continue;
        }

        const date = toCrmDate(apt.startAt);
        result.push({
          kind: "appointment",
          id: `apt:${apt.id}`,
          sortMs: date?.getTime() || Number.MAX_SAFE_INTEGER,
          bucket: classifyDateBucket(date, !open),
          raw: apt,
        });
      }
    }

    if (!appointmentIdFromQuery && (kindFilter === "all" || kindFilter === "tasks")) {
      for (const task of tasks) {
        if (leadIdFromQuery && task.leadId !== leadIdFromQuery) continue;
        const isDone = task.status === "done";
        if (statusFilter === "open" && isDone) continue;
        if (statusFilter === "done" && !isDone) continue;

        if (term) {
          const text = `${task.title || ""} ${task.lead?.nome || ""} ${task.lead?.empresa || ""} ${task.lead?.owner || ""}`.toLowerCase();
          if (!text.includes(term)) continue;
        }

        const date = toCrmDate(task.dueAt);
        const bucket = isDone
          ? "done"
          : task.overdue
            ? "overdue"
            : task.dueToday
              ? "today"
              : classifyDateBucket(date, false);

        result.push({
          kind: "task",
          id: `task:${task.id}`,
          sortMs: date?.getTime() || Number.MAX_SAFE_INTEGER - 1000,
          bucket,
          raw: task,
        });
      }
    }

    return result.sort((a, b) => a.sortMs - b.sortMs);
  }, [appointments, tasks, kindFilter, statusFilter, deferredSearch, leadIdFromQuery, appointmentIdFromQuery]);

  const grouped = useMemo(() => {
    const overdue = unifiedItems.filter((i) => i.bucket === "overdue");
    const today = unifiedItems.filter((i) => i.bucket === "today");
    const upcoming = unifiedItems.filter((i) => i.bucket === "upcoming");
    const done = unifiedItems.filter((i) => i.bucket === "done");
    return { overdue, today, upcoming, done };
  }, [unifiedItems]);

  const openAppointments = appointments.filter(isOpenAppointment);
  const openTasks = tasks.filter((t) => t.status !== "done");
  const totalToday =
    openAppointments.filter((a) => toCrmDate(a.startAt)?.toDateString() === new Date().toDateString()).length +
    openTasks.filter((t) => t.dueToday).length;
  const totalOverdue =
    openAppointments.filter((a) => {
      const d = toCrmDate(a.startAt);
      return Boolean(d && d.getTime() < Date.now());
    }).length + openTasks.filter((t) => t.overdue).length;
  const aiDraftCount = appointments.filter((a) => a.status === "draft").length;

  async function saveAppointmentStatus(
    appointmentId: string,
    nextStatus: string,
    dates?: { startAt: string; endAt: string },
    expected?: AppointmentItem
  ) {
    if (!tenant?.tenantId || !canOperate || writeLock.current) return false;
    writeLock.current = true;
    const item = expected || appointments.find((row) => row.id === appointmentId);
    setBusyId(`apt:${appointmentId}`);
    setError(null);

    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/appointments/${encodeURIComponent(appointmentId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: nextStatus,
            ...dates,
            expectedVersion: item?.version,
            expectedRevision: item?.expectedRevision,
          }),
        }
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao atualizar compromisso.");

      if (nextStatus === "completed" && item?.leadId) {
        setCompletedFollowUpPrompt({
          leadId: item.leadId,
          leadName: item.leadName || "o cliente",
        });
      } else {
        setNotice("Compromisso atualizado.");
      }
      await loadAgenda();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar compromisso.");
      return false;
    } finally {
      writeLock.current = false;
      setBusyId(null);
    }
  }

  async function handleAppointmentAction(item: AppointmentItem, nextStatus: string) {
    if (item.status === "draft" && nextStatus === "scheduled") {
      setScheduleDraft(item);
      return;
    }
    await saveAppointmentStatus(item.id, nextStatus);
  }

  async function toggleTaskStatus(task: FollowUpTask) {
    if (!tenant?.tenantId || !task.leadId || !canOperate || writeLock.current) return;
    writeLock.current = true;
    setBusyId(`task:${task.id}`);
    setError(null);
    const nextStatus = task.status === "done" ? "pending" : "done";

    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(task.leadId)}/tasks/${encodeURIComponent(task.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: nextStatus,
            expectedVersion: task.version,
            expectedRevision: task.expectedRevision,
          }),
        }
      );
      if (!res.ok) {
        const result = await res.json().catch(() => null);
        if (res.status === 409) await loadAgenda();
        throw new Error(typeof result?.error === "string" ? result.error : "Falha ao atualizar retorno.");
      }

      if (nextStatus === "done") {
        setCompletedFollowUpPrompt({
          leadId: task.leadId,
          leadName: task.lead?.nome || "o cliente",
        });
      }
      await loadAgenda();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar retorno.");
    } finally {
      writeLock.current = false;
      setBusyId(null);
    }
  }

  async function openPostSaleConversation(task: FollowUpTask) {
    if (!tenant?.tenantId || !canOpenPostSale || writeLock.current) return;
    writeLock.current = true;
    setBusyId(`post-sale:${task.id}`);
    setError(null);
    try {
      const { chatId } = await requestPostSaleConversation({ tenantId: tenant.tenantId, taskId: task.id });
      if (active.current) router.push(`/cliente/painel/inbox?${new URLSearchParams({ chatId, postSaleTaskId: task.id })}`);
    } catch (error) {
      if (active.current) setError(error instanceof Error ? error.message : "Não foi possível abrir a conversa.");
    } finally {
      writeLock.current = false;
      if (active.current) setBusyId(null);
    }
  }

  async function scheduleNextStepQuick(leadId: string, leadName: string, daysAhead: number) {
    if (!tenant?.tenantId || !canOperate) return;
    setSaving(true);
    try {
      const due = new Date();
      due.setDate(due.getDate() + daysAhead);
      due.setHours(10, 0, 0, 0);
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(leadId)}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `Acompanhar próximo passo com ${leadName}`,
          dueAt: due.toISOString(),
          priority: "medium",
          type: "follow_up",
        }),
      });
      if (!res.ok) throw new Error("Falha ao agendar próximo passo.");
      setCompletedFollowUpPrompt(null);
      setNotice(`Próximo retorno agendado com ${leadName}.`);
      await loadAgenda();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao agendar próximo passo.");
    } finally {
      setSaving(false);
    }
  }

  async function createAppointment(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || saving) return;
    setSaving(true);
    setError(null);

    try {
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/appointments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: appointmentForm.leadId || null,
          title: appointmentForm.title.trim(),
          type: appointmentForm.type,
          status: "scheduled",
          startAt: new Date(appointmentForm.startAt).toISOString(),
          endAt: null,
          location: appointmentForm.location || null,
          meetingUrl: appointmentForm.meetingUrl || null,
          notes: appointmentForm.notes || null,
          requestId: crypto.randomUUID(),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao criar reunião.");

      setDrawerMode(null);
      setAppointmentForm({
        leadId: leadIdFromQuery,
        title: "",
        type: "reuniao",
        startAt: makeDefaultStart(1),
        location: "",
        meetingUrl: "",
        notes: "",
      });
      setNotice("Reunião adicionada na agenda.");
      await loadAgenda();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao criar reunião.");
    } finally {
      setSaving(false);
    }
  }

  async function createTask(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || !taskForm.leadId || saving) return;
    setSaving(true);
    setError(null);

    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(taskForm.leadId)}/tasks`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: taskForm.title.trim(),
            dueAt: taskForm.dueAt ? new Date(taskForm.dueAt).toISOString() : undefined,
            priority: "medium",
            type: "follow_up",
          }),
        }
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok || payload.error) throw new Error(payload.error || "Falha ao criar retorno.");

      setDrawerMode(null);
      setTaskForm({ leadId: leadIdFromQuery, title: "", dueAt: makeDefaultStart(24) });
      setNotice("Retorno agendado com sucesso.");
      await loadAgenda();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao criar retorno.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmWorkspace>
      {scheduleDraft ? (
        <AppointmentTimeDialog
          appointment={scheduleDraft}
          busy={busyId === `apt:${scheduleDraft.id}`}
          error={error}
          onDismiss={() => setScheduleDraft(null)}
          onConfirm={async (startAt, endAt) => {
            const saved = await saveAppointmentStatus(
              scheduleDraft.id,
              "scheduled",
              { startAt, endAt },
              scheduleDraft
            );
            if (saved) setScheduleDraft(null);
            return saved;
          }}
        />
      ) : null}

      <div data-v4-clean className="space-y-4">
        <PageHeader
          title="Agenda Comercial"
          subtitle="Reuniões e retornos prometidos em uma única linha do tempo."
          actions={
            <>
              <ClientActionButton type="button" tone="secondary" onClick={() => void loadAgenda()}>
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Atualizar
              </ClientActionButton>
              {canOperate ? (
                <>
                  <ClientActionButton
                    type="button"
                    tone="secondary"
                    onClick={() => setDrawerMode("task")}
                  >
                    <Clock3 className="h-3.5 w-3.5" />
                    Novo retorno
                  </ClientActionButton>
                  <ClientActionButton
                    type="button"
                    tone="primary"
                    onClick={() => setDrawerMode("appointment")}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agendar reunião
                  </ClientActionButton>
                </>
              ) : null}
            </>
          }
        />

        {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
        {notice ? <CrmNotice tone="green">{notice}</CrmNotice> : null}

        {/* Pipedrive-style Next-Step Continuity Prompt after completing an activity */}
        {completedFollowUpPrompt ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[color:color-mix(in_srgb,var(--cliente-success)_28%,transparent)] bg-[var(--cliente-success-soft)] px-4 py-3">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-[var(--cliente-text)]">
                Atividade concluída com {completedFollowUpPrompt.leadName}. Qual o próximo passo?
              </p>
              <p className="text-xs text-[var(--cliente-text-muted)]">
                Não deixe a negociação sem data futura — agende em 1 clique:
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CrmButton
                type="button"
                disabled={saving}
                onClick={() =>
                  void scheduleNextStepQuick(
                    completedFollowUpPrompt.leadId,
                    completedFollowUpPrompt.leadName,
                    1
                  )
                }
              >
                Amanhã 10h
              </CrmButton>
              <CrmButton
                type="button"
                disabled={saving}
                onClick={() =>
                  void scheduleNextStepQuick(
                    completedFollowUpPrompt.leadId,
                    completedFollowUpPrompt.leadName,
                    3
                  )
                }
              >
                Em 3 dias
              </CrmButton>
              <Link
                href={`/cliente/painel/inbox?leadId=${encodeURIComponent(completedFollowUpPrompt.leadId)}`}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-1.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
              >
                <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" />
                Abrir conversa
              </Link>
              <button
                type="button"
                onClick={() => setCompletedFollowUpPrompt(null)}
                className="px-2 text-xs text-[var(--cliente-text-soft)] hover:text-[var(--cliente-text)]"
              >
                Dispensar
              </button>
            </div>
          </div>
        ) : null}

        {appointmentIdFromQuery ? (
          <CrmNotice tone="blue">
            Mostrando o compromisso da conversa.{" "}
            <Link href={leadIdFromQuery ? `/cliente/painel/agenda?view=appointments&leadId=${encodeURIComponent(leadIdFromQuery)}` : "/cliente/painel/agenda"} className="font-semibold underline">
              Ver outros compromissos
            </Link>
          </CrmNotice>
        ) : leadIdFromQuery ? (
          <CrmNotice tone="blue">
            Filtrando agenda deste cliente.{" "}
            <Link href="/cliente/painel/agenda" className="font-semibold underline">
              Mostrar toda a agenda
            </Link>
          </CrmNotice>
        ) : null}

        {/* Unified KPI Strip */}
        <StatStrip
          items={[
            {
              label: "Para hoje",
              value: String(totalToday),
              detail: "Reuniões + retornos do dia",
              tone: "info",
            },
            {
              label: "Atrasados",
              value: String(totalOverdue),
              detail: totalOverdue ? "Precisam de ação imediata" : "Nenhum atraso",
              badge: totalOverdue ? "Urgente" : undefined,
              tone: totalOverdue ? "danger" : "success",
            },
            {
              label: "Reuniões abertas",
              value: String(openAppointments.length),
              detail: aiDraftCount ? `${aiDraftCount} sugerida(s) pela IA` : "Agenda sincronizada",
              badge: aiDraftCount ? `${aiDraftCount} IA` : undefined,
              tone: aiDraftCount ? "ai" : "neutral",
            },
            {
              label: "Retornos pendentes",
              value: String(openTasks.length),
              detail: "Follow-ups de vendas e propostas",
            },
          ]}
        />

        {/* Single-Row Filter Bar */}
        {!appointmentIdFromQuery ? <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-2 shadow-[var(--cliente-shadow-soft)]">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-[280px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-text-soft)]" />
              <CrmInput
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar cliente, assunto ou responsável..."
                className="w-full pl-8"
              />
            </div>

            <ClientTabs
              value={kindFilter}
              onChange={(value) => setKindFilter(value as "all" | "appointments" | "tasks")}
              items={[
                { value: "all", label: "Tudo" },
                { value: "appointments", label: `Reuniões (${openAppointments.length})` },
                { value: "tasks", label: `Retornos (${openTasks.length})` },
              ]}
            />
          </div>

          <ClientTabs
            value={statusFilter}
            onChange={(value) => setStatusFilter(value as "open" | "done")}
            items={[
              { value: "open", label: "Em aberto" },
              { value: "done", label: "Concluídos" },
            ]}
          />
        </div> : null}

        {/* Chronological Timeline Sections */}
        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-16 animate-pulse rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)]"
              />
            ))}
          </div>
        ) : unifiedItems.length === 0 ? (
          <CrmEmpty
            title={appointmentIdFromQuery ? "Compromisso indisponível" : "Nenhum compromisso ou retorno neste filtro"}
            description={appointmentIdFromQuery ? "Confira os compromissos disponíveis na Agenda do cliente." : "Quando você ou a IA agendarem reuniões e retornos, eles aparecem organizados aqui por horário."}
          />
        ) : (
          <div className="space-y-4">
            {appointmentIdFromQuery ? (
              <AgendaBucketSection
                title="Compromisso da conversa"
                tone="neutral"
                items={unifiedItems}
                busyId={busyId}
                canOperate={canOperate}
                hasAssistedMeetings={hasAssistedMeetings}
                onAppointmentAction={handleAppointmentAction}
                onToggleTask={toggleTaskStatus}
              />
            ) : statusFilter === "open" ? (
              <>
                <AgendaBucketSection
                  title="Atrasados"
                  tone="danger"
                  items={grouped.overdue}
                  busyId={busyId}
                  canOperate={canOperate}
                  hasAssistedMeetings={hasAssistedMeetings}
                  onAppointmentAction={handleAppointmentAction}
                  onToggleTask={toggleTaskStatus}
                  onOpenPostSale={canOpenPostSale ? openPostSaleConversation : undefined}
                />
                <AgendaBucketSection
                  title="Hoje"
                  tone="info"
                  items={grouped.today}
                  busyId={busyId}
                  canOperate={canOperate}
                  hasAssistedMeetings={hasAssistedMeetings}
                  onAppointmentAction={handleAppointmentAction}
                  onToggleTask={toggleTaskStatus}
                  onOpenPostSale={canOpenPostSale ? openPostSaleConversation : undefined}
                />
                <AgendaBucketSection
                  title="Próximos dias"
                  tone="neutral"
                  items={grouped.upcoming}
                  busyId={busyId}
                  canOperate={canOperate}
                  hasAssistedMeetings={hasAssistedMeetings}
                  onAppointmentAction={handleAppointmentAction}
                  onToggleTask={toggleTaskStatus}
                  onOpenPostSale={canOpenPostSale ? openPostSaleConversation : undefined}
                />
              </>
            ) : (
              <AgendaBucketSection
                title="Concluídos"
                tone="success"
                items={grouped.done}
                busyId={busyId}
                canOperate={canOperate}
                hasAssistedMeetings={hasAssistedMeetings}
                onAppointmentAction={handleAppointmentAction}
                onToggleTask={toggleTaskStatus}
              />
            )}
          </div>
        )}
      </div>

      {/* Create Appointment Slide-Over Drawer */}
      <CustomerProfileDrawer
        open={drawerMode === "appointment"}
        onClose={() => setDrawerMode(null)}
        title="Agendar reunião"
        subtitle="Marque uma call, demonstração ou visita vinculada ao cliente."
        width="md"
      >
        <form onSubmit={(event) => void createAppointment(event)} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Cliente / Negócio
            <CrmSelect
              value={appointmentForm.leadId}
              onChange={(e) => setAppointmentForm((prev) => ({ ...prev, leadId: e.target.value }))}
              className="mt-1 w-full"
            >
              <option value="">Sem cliente vinculado</option>
              {leads.map((lead) => (
                <option key={lead.id} value={lead.id}>
                  {lead.nome || "Contato"} {lead.empresa ? `· ${lead.empresa}` : ""}
                </option>
              ))}
            </CrmSelect>
          </label>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Título da reunião
            <CrmInput
              required
              value={appointmentForm.title}
              onChange={(e) => setAppointmentForm((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Ex: Apresentação de proposta comercial"
              className="mt-1 w-full"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
              Formato
              <CrmSelect
                value={appointmentForm.type}
                onChange={(e) => setAppointmentForm((prev) => ({ ...prev, type: e.target.value }))}
                className="mt-1 w-full"
              >
                {typeOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </CrmSelect>
            </label>

            <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
              Data e horário
              <CrmInput
                required
                type="datetime-local"
                value={appointmentForm.startAt}
                onChange={(e) => setAppointmentForm((prev) => ({ ...prev, startAt: e.target.value }))}
                className="mt-1 w-full"
              />
            </label>
          </div>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Link da videochamada (Google Meet / Zoom)
            <CrmInput
              value={appointmentForm.meetingUrl}
              onChange={(e) => setAppointmentForm((prev) => ({ ...prev, meetingUrl: e.target.value }))}
              placeholder="https://meet.google.com/..."
              className="mt-1 w-full"
            />
          </label>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Local (se presencial)
            <CrmInput
              value={appointmentForm.location}
              onChange={(e) => setAppointmentForm((prev) => ({ ...prev, location: e.target.value }))}
              placeholder="Opcional"
              className="mt-1 w-full"
            />
          </label>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Contexto para quem vai conduzir (Closer)
            <CrmTextarea
              rows={3}
              value={appointmentForm.notes}
              onChange={(e) => setAppointmentForm((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="Resumo rápido do que foi conversado..."
              className="mt-1 w-full"
            />
          </label>

          <CrmButton
            type="submit"
            tone="primary"
            disabled={saving || !appointmentForm.title.trim() || !appointmentForm.startAt}
            className="w-full"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Salvar reunião
          </CrmButton>
        </form>
      </CustomerProfileDrawer>

      {/* Create Follow-up Task Slide-Over Drawer */}
      <CustomerProfileDrawer
        open={drawerMode === "task"}
        onClose={() => setDrawerMode(null)}
        title="Novo retorno comercial"
        subtitle="Crie um lembrete de acompanhamento vinculado a um cliente."
        width="md"
      >
        <form onSubmit={(event) => void createTask(event)} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Cliente / Negócio *
            <CrmSelect
              required
              value={taskForm.leadId}
              onChange={(e) => setTaskForm((prev) => ({ ...prev, leadId: e.target.value }))}
              className="mt-1 w-full"
            >
              <option value="">Selecione um cliente</option>
              {leads.map((lead) => (
                <option key={lead.id} value={lead.id}>
                  {lead.nome || "Contato"} {lead.empresa ? `· ${lead.empresa}` : ""}
                </option>
              ))}
            </CrmSelect>
          </label>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            O que precisa ser feito *
            <CrmInput
              required
              value={taskForm.title}
              onChange={(e) => setTaskForm((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Ex: Cobrar retorno da proposta enviada"
              className="mt-1 w-full"
            />
          </label>

          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Data e horário do retorno
            <CrmInput
              type="datetime-local"
              value={taskForm.dueAt}
              onChange={(e) => setTaskForm((prev) => ({ ...prev, dueAt: e.target.value }))}
              className="mt-1 w-full"
            />
          </label>

          <CrmButton
            type="submit"
            tone="primary"
            disabled={saving || !taskForm.leadId || !taskForm.title.trim()}
            className="w-full"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Salvar retorno
          </CrmButton>
        </form>
      </CustomerProfileDrawer>
    </CrmWorkspace>
  );
}

function AgendaBucketSection({
  title,
  tone,
  items,
  busyId,
  canOperate,
  hasAssistedMeetings,
  onAppointmentAction,
  onToggleTask,
  onOpenPostSale,
}: {
  title: string;
  tone: "danger" | "info" | "neutral" | "success";
  items: UnifiedItem[];
  busyId: string | null;
  canOperate: boolean;
  hasAssistedMeetings: boolean;
  onAppointmentAction: (item: AppointmentItem, nextStatus: string) => Promise<void>;
  onToggleTask: (task: FollowUpTask) => Promise<void>;
  onOpenPostSale?: (task: FollowUpTask) => Promise<void>;
}) {
  if (!items.length) return null;

  return (
    <PanelCard className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]/50 px-4 py-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold text-[var(--cliente-text)]">{title}</h2>
          <StateBadge label={String(items.length)} tone={tone} />
        </div>
      </div>

      <div className="divide-y divide-[var(--cliente-border-subtle)]">
        {items.map((entry) => {
          if (entry.kind === "appointment") {
            const apt = entry.raw;
            const badge = appointmentStatusBadge(apt.status);
            const open = isOpenAppointment(apt);
            const isBusy = busyId === entry.id;

            return (
              <article
                key={entry.id}
                className="flex flex-col gap-3 px-4 py-3 hover:bg-[var(--cliente-surface-hover)] sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] border border-[color:color-mix(in_srgb,var(--cliente-primary)_20%,transparent)] bg-[var(--cliente-primary-soft)] text-[var(--cliente-primary)]">
                    <CalendarDays className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[13.5px] font-semibold text-[var(--cliente-text)]">
                        {apt.title || "Reunião comercial"}
                      </p>
                      <StateBadge label={badge.label} tone={badge.tone} />
                      {apt.location ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--cliente-text-soft)]">
                          <MapPin className="h-3 w-3" /> {apt.location}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[var(--cliente-text-soft)] tabular-nums">
                      {formatCrmDate(apt.startAt, "Horário a definir")} ·{" "}
                      {apt.leadName || "Sem cliente"}
                      {apt.leadCompany ? ` (${apt.leadCompany})` : ""}
                      {apt.ownerName ? ` · Resp: ${apt.ownerName}` : ""}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {apt.meetingUrl ? (
                    <a
                      href={apt.meetingUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      data-v4-solid
                      className="inline-flex h-8 items-center gap-1 rounded-[7px] bg-[var(--cliente-primary)] px-2.5 text-xs font-medium text-white hover:bg-[var(--cliente-primary-hover)]"
                    >
                      <Video className="h-3.5 w-3.5" /> Entrar <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                  {apt.leadId ? (
                    <Link
                      href={`/cliente/painel/inbox?leadId=${encodeURIComponent(apt.leadId)}`}
                      className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" /> Chat
                    </Link>
                  ) : null}
                  {apt.leadId && hasAssistedMeetings ? (
                    <Link
                      href={`/cliente/painel/reunioes-assistidas?appointmentId=${encodeURIComponent(apt.id)}&leadId=${encodeURIComponent(apt.leadId)}`}
                      className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <Sparkles className="h-3.5 w-3.5" /> Coach IA
                    </Link>
                  ) : null}
                  {canOperate && apt.status === "draft" ? (
                    <CrmButton
                      type="button"
                      tone="primary"
                      disabled={isBusy}
                      onClick={() => void onAppointmentAction(apt, "scheduled")}
                      className="!min-h-8 !px-2.5 !py-1 !text-xs"
                    >
                      Definir horário
                    </CrmButton>
                  ) : null}
                  {canOperate && apt.status === "scheduled" ? (
                    <CrmButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onAppointmentAction(apt, "confirmed")}
                      className="!min-h-8 !px-2.5 !py-1 !text-xs"
                    >
                      Confirmar
                    </CrmButton>
                  ) : null}
                  {canOperate && open && apt.status !== "draft" ? (
                    <CrmButton
                      type="button"
                      tone="green"
                      disabled={isBusy}
                      onClick={() => void onAppointmentAction(apt, "completed")}
                      className="!min-h-8 !px-2.5 !py-1 !text-xs"
                    >
                      {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      Concluir
                    </CrmButton>
                  ) : null}
                  {canOperate && open ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onAppointmentAction(apt, "canceled")}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-[var(--cliente-text-soft)] hover:bg-[var(--cliente-danger-soft)] hover:text-[var(--cliente-danger)]"
                      aria-label="Cancelar reunião"
                      title="Cancelar reunião"
                    >
                      <XCircle className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              </article>
            );
          }

          const task = entry.raw;
          const isBusy = busyId === entry.id;

          return (
            <article
              key={entry.id}
              className="flex flex-col gap-3 px-4 py-3 hover:bg-[var(--cliente-surface-hover)] sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] border border-[color:color-mix(in_srgb,var(--cliente-warning)_22%,transparent)] bg-[var(--cliente-warning-soft)] text-[var(--cliente-warning)]">
                  <Clock3 className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[13.5px] font-semibold text-[var(--cliente-text)]">
                      {task.title || "Retorno comercial"}
                    </p>
                    <StateBadge label={task.shopifyPostSale ? "Pós-entrega" : "Retorno"} tone="neutral" />
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[var(--cliente-text-soft)] tabular-nums">
                    {formatCrmDate(task.dueAt, "Sem horário")} · {task.lead?.nome || "Cliente"}
                    {task.lead?.empresa ? ` (${task.lead.empresa})` : ""}
                    {task.lead?.owner ? ` · Resp: ${task.lead.owner}` : ""}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {task.shopifyPostSale && onOpenPostSale ? (
                  <CrmButton type="button" tone="secondary" className="!min-h-8 !px-2.5 !py-1 !text-xs"
                    disabled={Boolean(busyId)} onClick={() => void onOpenPostSale(task)}>
                    {busyId === `post-sale:${task.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" />}
                    {busyId === `post-sale:${task.id}` ? "Verificando…" : "Abrir conversa"}
                  </CrmButton>
                ) : null}
                {!task.shopifyPostSale ? (
                  <Link
                    href={`/cliente/painel/inbox?leadId=${encodeURIComponent(task.leadId)}`}
                    className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" /> Chamar
                  </Link>
                ) : null}
                <Link
                  href={`/cliente/painel/crm?leadId=${encodeURIComponent(task.leadId)}`}
                  className="inline-flex h-8 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  Ficha
                </Link>
                {canOperate ? (
                  <CrmButton
                    type="button"
                    tone={task.status === "done" ? "secondary" : "green"}
                    disabled={isBusy}
                    onClick={() => void onToggleTask(task)}
                    className="!min-h-8 !px-2.5 !py-1 !text-xs"
                  >
                    {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    {task.status === "done" ? "Reabrir" : "Concluir"}
                  </CrmButton>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
    </PanelCard>
  );
}
