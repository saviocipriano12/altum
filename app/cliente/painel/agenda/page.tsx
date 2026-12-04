"use client";

import Link from "next/link";
import { FormEvent, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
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
import { clearCommercialCreation, commercialHref, commercialRecordId, commercialReturn } from "@/lib/client-commercial-navigation";
import { AppointmentTimeDialog, canRescheduleAppointment } from "../components/appointment-time-dialog";
import { FollowUpRescheduleDrawer } from "../components/follow-up-reschedule-drawer";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmDetailRequests, crmDetailScope } from "@/lib/crm-detail-refresh";
import { fetchInboxJson } from "@/lib/inbox-request";
import { requestPostSaleConversation } from "@/lib/post-sale-conversation-request";
import { FollowUpUpdateError, updateFollowUp } from "@/lib/follow-up-update";
import { formatLocalCalendarTime } from "@/lib/local-calendar-time";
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
    params.get("view"),
    tenant?.tenantRole,
  ]);
  return <UnifiedAgendaWorkspace key={scope} />;
}

function UnifiedAgendaWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadIdFromQuery = commercialRecordId(searchParams.get("leadId")) || "";
  const appointmentIdFromQuery = commercialRecordId(searchParams.get("appointmentId")) || "";
  const requestedCreation = searchParams.get("create");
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
  const backLink = commercialReturn(searchParams, tenant?.tenantId, leadIdFromQuery);

  function recordHref(page: "inbox" | "crm", leadId: string) {
    const origin = leadId === leadIdFromQuery ? backLink : null;
    if (origin?.page === page) return origin.href;
    return commercialHref(page, {
      tenantId: tenant?.tenantId,
      leadId,
      returnTo: origin?.href || commercialHref("agenda", {
        tenantId: tenant?.tenantId,
        leadId,
        appointmentId: leadId === leadIdFromQuery ? appointmentIdFromQuery : null,
        view: kindFilter === "appointments" ? "appointments" : kindFilter === "tasks" ? "returns" : undefined,
      }),
    });
  }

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

  const [drawerMode, setDrawerMode] = useState<"appointment" | "task" | null>(() => {
    if (!canOperate || !leadIdFromQuery || appointmentIdFromQuery) return null;
    return requestedCreation === "return" ? "task" : requestedCreation === "appointment" ? "appointment" : null;
  });
  const [editingAppointmentTime, setEditingAppointmentTime] = useState<AppointmentItem | null>(null);
  const [postponingTask, setPostponingTask] = useState<FollowUpTask | null>(null);
  const [completedFollowUpPrompt, setCompletedFollowUpPrompt] = useState<{
    leadId: string;
    leadName: string;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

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
  const creationAttempts = useRef<Partial<Record<"appointment" | "task" | "quick", { fingerprint: string; id: string }>>>({});
  const scope = crmDetailScope(tenant?.tenantId, tenant?.userId, leadIdFromQuery || null);

  useEffect(() => {
    if (!canOperate || !leadIdFromQuery || appointmentIdFromQuery) return;
    if (requestedCreation === "return") setDrawerMode("task");
    if (requestedCreation === "appointment") setDrawerMode("appointment");
  }, [appointmentIdFromQuery, canOperate, leadIdFromQuery, requestedCreation]);

  function closeDrawer() {
    if (writeLock.current) return;
    clearCommercialCreation("agenda", leadIdFromQuery);
    setDrawerMode(null);
    setDrawerError(null);
  }

  function attemptId(kind: "appointment" | "task" | "quick", values: unknown) {
    const fingerprint = JSON.stringify(values);
    const previous = creationAttempts.current[kind];
    if (previous?.fingerprint === fingerprint) return previous.id;
    const id = crypto.randomUUID();
    creationAttempts.current[kind] = { fingerprint, id };
    return id;
  }

  const loadAgenda = useCallback(async () => {
    if (!tenant?.tenantId || !active.current) return;
    const ticket = requests.current.begin(scope);
    if (!ticket) return;
    const current = () => requests.current.accepts(ticket, scope);
    setLoading(true);
    setError(null);

    try {
      const target = new URLSearchParams();
      if (leadIdFromQuery) target.set("leadId", leadIdFromQuery);
      if (appointmentIdFromQuery) target.set("appointmentId", appointmentIdFromQuery);
      const followQuery = new URLSearchParams({ view: "agenda" });
      if (leadIdFromQuery) followQuery.set("leadId", leadIdFromQuery);
      const leadUrl = leadIdFromQuery
        ? `/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(leadIdFromQuery)}?view=compact`
        : `/api/tenant/${tenant.tenantId}/leads?limit=120&view=compact`;
      const [aptResult, followResult, leadResult] = await Promise.allSettled([
        fetchInboxJson<{ items?: AppointmentItem[]; error?: string }>(
          (signal) =>
            authedFetch(`/api/tenant/${tenant.tenantId}/appointments?${target}`, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
        fetchInboxJson<{ items?: FollowUpTask[]; error?: string }>(
          (signal) =>
            authedFetch(`/api/tenant/${tenant.tenantId}/follow-ups?${followQuery}`, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
        fetchInboxJson<{ items?: LeadItem[]; lead?: LeadItem; error?: string }>(
          (signal) =>
            authedFetch(leadUrl, {
              signal: AbortSignal.any([signal, ticket.controller.signal]),
            }),
          15000
        ),
      ]);

      if (!current()) return;

      const unavailable = [];
      if (aptResult.status === "fulfilled" && aptResult.value.response.ok) setAppointments(aptResult.value.payload.items || []);
      else unavailable.push("compromissos");
      if (followResult.status === "fulfilled" && followResult.value.response.ok) setTasks(followResult.value.payload.items || []);
      else unavailable.push("retornos");
      if (leadResult.status === "fulfilled" && leadResult.value.response.ok) {
        const { lead, items } = leadResult.value.payload;
        setLeads(lead ? [lead] : items || []);
      } else {
        setLeads([]);
        unavailable.push(leadIdFromQuery ? "oportunidade selecionada" : "clientes para agendamento");
      }
      if (unavailable.length) setError(`Não foi possível atualizar: ${unavailable.join(", ")}. Use Atualizar para tentar de novo.`);
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : "Falha ao carregar a agenda.");
    } finally {
      if (current()) setLoading(false);
      requests.current.finish(ticket);
    }
  }, [appointmentIdFromQuery, leadIdFromQuery, tenant?.tenantId, scope]);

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

  async function saveAppointmentStatus(item: AppointmentItem, nextStatus: string) {
    if (!tenant?.tenantId || !canOperate || writeLock.current) return;
    writeLock.current = true;
    setBusyId(`apt:${item.id}`);
    setError(null);

    try {
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/appointments/${encodeURIComponent(item.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: nextStatus,
            expectedVersion: item.version,
            expectedRevision: item.expectedRevision,
          }),
        }
      );
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; appointmentId?: string; error?: string };
      if (!res.ok || payload?.ok !== true || payload.appointmentId !== item.id) {
        if (res.status === 409) await loadAgenda();
        throw new Error(payload?.error || "Não foi possível confirmar a alteração do compromisso.");
      }

      if (nextStatus === "completed" && item.leadId) {
        setCompletedFollowUpPrompt({
          leadId: item.leadId,
          leadName: item.leadName || "o cliente",
        });
      } else {
        setNotice("Compromisso atualizado.");
      }
      await loadAgenda();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar compromisso.");
    } finally {
      writeLock.current = false;
      setBusyId(null);
    }
  }

  async function toggleTaskStatus(task: FollowUpTask) {
    if (!tenant?.tenantId || !task.leadId || !canOperate || writeLock.current) return;
    writeLock.current = true;
    setBusyId(`task:${task.id}`);
    setError(null);
    const nextStatus = task.status === "done" ? "pending" : "done";

    try {
      await updateFollowUp(tenant.tenantId, task, { status: nextStatus });
      if (!active.current) return;

      if (nextStatus === "done") {
        setCompletedFollowUpPrompt({
          leadId: task.leadId,
          leadName: task.lead?.nome || "o cliente",
        });
      }
      await loadAgenda();
    } catch (err) {
      if (err instanceof FollowUpUpdateError && err.status === 409) await loadAgenda();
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
    if (!tenant?.tenantId || !canOperate || writeLock.current) return;
    writeLock.current = true;
    setSaving(true);
    try {
      const due = new Date();
      due.setDate(due.getDate() + daysAhead);
      due.setHours(10, 0, 0, 0);
      const values = {
        title: `Acompanhar próximo passo com ${leadName}`,
        dueAt: due.toISOString(),
        priority: "medium",
        type: "follow_up",
      };
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(leadId)}/tasks`, {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, requestId: attemptId("quick", [leadId, values]) }),
      });
      const payload = await res.json().catch(() => null) as { ok?: boolean; taskId?: string } | null;
      if (!res.ok || payload?.ok !== true || !payload.taskId) throw new Error("Retorno sem confirmação");
      if (!active.current) return;
      delete creationAttempts.current.quick;
      setCompletedFollowUpPrompt(null);
      setNotice(`Próximo retorno agendado com ${leadName}.`);
      await loadAgenda();
    } catch {
      setError("Não foi possível confirmar o próximo retorno. Tente a mesma data para conferir a tentativa sem duplicar.");
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  async function createAppointment(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || writeLock.current || (appointmentForm.leadId && !leads.some((item) => item.id === appointmentForm.leadId))) return;
    writeLock.current = true;
    setSaving(true);
    setDrawerError(null);

    try {
      const values = {
        leadId: appointmentForm.leadId || null,
        title: appointmentForm.title.trim(),
        type: appointmentForm.type,
        status: "scheduled",
        startAt: new Date(appointmentForm.startAt).toISOString(),
        endAt: null,
        location: appointmentForm.location || null,
        meetingUrl: appointmentForm.meetingUrl || null,
        notes: appointmentForm.notes || null,
      };
      const res = await authedFetch(`/api/tenant/${tenant.tenantId}/appointments`, {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, requestId: attemptId("appointment", values) }),
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string; id?: string; ok?: boolean };
      if (!res.ok || payload.error) { setDrawerError(payload.error || "Falha ao criar reunião."); return; }
      if (payload.ok !== true || !payload.id) throw new Error("Reunião sem confirmação");
      if (!active.current) return;

      delete creationAttempts.current.appointment;
      clearCommercialCreation("agenda", leadIdFromQuery);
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
      setKindFilter("appointments");
      setStatusFilter("open");
      setSearch("");
      setNotice("Reunião adicionada à agenda.");
      await loadAgenda();
    } catch {
      setDrawerError("Não conseguimos confirmar a reunião. Tente novamente com os mesmos dados para conferir a tentativa sem duplicar.");
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  async function createTask(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || writeLock.current || !taskForm.leadId || !leads.some((item) => item.id === taskForm.leadId)) return;
    writeLock.current = true;
    setSaving(true);
    setDrawerError(null);

    try {
      const values = {
        title: taskForm.title.trim(),
        dueAt: taskForm.dueAt ? new Date(taskForm.dueAt).toISOString() : undefined,
        priority: "medium",
        type: "follow_up",
      };
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(taskForm.leadId)}/tasks`,
        {
          method: "POST",
          signal: AbortSignal.timeout(20_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...values, requestId: attemptId("task", [taskForm.leadId, values]) }),
        }
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean; taskId?: string };
      if (!res.ok || payload.error) { setDrawerError(payload.error || "Falha ao criar retorno."); return; }
      if (payload.ok !== true || !payload.taskId) throw new Error("Retorno sem confirmação");
      if (!active.current) return;

      delete creationAttempts.current.task;
      clearCommercialCreation("agenda", leadIdFromQuery);
      setDrawerMode(null);
      setTaskForm({ leadId: leadIdFromQuery, title: "", dueAt: makeDefaultStart(24) });
      setKindFilter("tasks");
      setStatusFilter("open");
      setSearch("");
      setNotice("Retorno agendado.");
      await loadAgenda();
    } catch {
      setDrawerError("Não conseguimos confirmar o retorno. Tente novamente com os mesmos dados para conferir a tentativa sem duplicar.");
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  return (
    <CrmWorkspace>
      {canOperate && tenant?.tenantId && editingAppointmentTime ? (
        <AppointmentTimeDialog
          key={editingAppointmentTime.id}
          tenantId={tenant.tenantId}
          appointment={editingAppointmentTime}
          onDismiss={(refresh) => { setEditingAppointmentTime(null); if (refresh) void loadAgenda(); }}
          onConfirm={(startAt, wasDraft) => {
            setEditingAppointmentTime(null);
            setNotice(`Compromisso ${wasDraft ? "agendado" : "reagendado"} para ${formatLocalCalendarTime(startAt)}.`);
            void loadAgenda();
          }}
        />
      ) : null}

      <div data-v4-clean className="space-y-4">
        <PageHeader
          title="Agenda Comercial"
          subtitle="Reuniões e retornos prometidos em uma única linha do tempo."
          actions={
            <>
              {backLink && <Link href={backLink.href} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold">
                <ArrowLeft className="size-4" aria-hidden="true" /> {backLink.label}
              </Link>}
              <ClientActionButton type="button" tone="secondary" onClick={() => void loadAgenda()}>
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Atualizar
              </ClientActionButton>
              {canOperate ? (
                <>
                  <ClientActionButton
                    type="button"
                    tone="secondary"
                    onClick={() => { setDrawerError(null); setDrawerMode("task"); }}
                  >
                    <Clock3 className="h-3.5 w-3.5" />
                    Novo retorno
                  </ClientActionButton>
                  <ClientActionButton
                    type="button"
                    tone="primary"
                    onClick={() => { setDrawerError(null); setDrawerMode("appointment"); }}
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
                href={recordHref("inbox", completedFollowUpPrompt.leadId)}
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
            <Link href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: leadIdFromQuery, view: "appointments", returnTo: backLink?.href })} className="font-semibold underline">
              Ver outros compromissos
            </Link>
          </CrmNotice>
        ) : leadIdFromQuery ? (
          <CrmNotice tone="blue">
            {leads[0]?.nome ? `Agenda de ${leads[0].nome}.` : "Agenda da oportunidade selecionada."}{" "}
            <Link href={commercialHref("agenda", { tenantId: tenant?.tenantId })} className="font-semibold underline">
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
                onAppointmentAction={saveAppointmentStatus}
                onEditAppointmentTime={setEditingAppointmentTime}
                onToggleTask={toggleTaskStatus}
                onPostponeTask={setPostponingTask}
                recordHref={recordHref}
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
                  onAppointmentAction={saveAppointmentStatus}
                  onEditAppointmentTime={setEditingAppointmentTime}
                  onToggleTask={toggleTaskStatus}
                  onPostponeTask={setPostponingTask}
                  recordHref={recordHref}
                  onOpenPostSale={canOpenPostSale ? openPostSaleConversation : undefined}
                />
                <AgendaBucketSection
                  title="Hoje"
                  tone="info"
                  items={grouped.today}
                  busyId={busyId}
                  canOperate={canOperate}
                  hasAssistedMeetings={hasAssistedMeetings}
                  onAppointmentAction={saveAppointmentStatus}
                  onEditAppointmentTime={setEditingAppointmentTime}
                  onToggleTask={toggleTaskStatus}
                  onPostponeTask={setPostponingTask}
                  recordHref={recordHref}
                  onOpenPostSale={canOpenPostSale ? openPostSaleConversation : undefined}
                />
                <AgendaBucketSection
                  title="Próximos dias"
                  tone="neutral"
                  items={grouped.upcoming}
                  busyId={busyId}
                  canOperate={canOperate}
                  hasAssistedMeetings={hasAssistedMeetings}
                  onAppointmentAction={saveAppointmentStatus}
                  onEditAppointmentTime={setEditingAppointmentTime}
                  onToggleTask={toggleTaskStatus}
                  onPostponeTask={setPostponingTask}
                  recordHref={recordHref}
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
                onAppointmentAction={saveAppointmentStatus}
                onEditAppointmentTime={setEditingAppointmentTime}
                onToggleTask={toggleTaskStatus}
                onPostponeTask={setPostponingTask}
                recordHref={recordHref}
              />
            )}
          </div>
        )}
      </div>

      {canOperate && tenant?.tenantId && postponingTask && (
        <FollowUpRescheduleDrawer key={postponingTask.id} tenantId={tenant.tenantId} task={postponingTask}
          onClose={(refresh) => { setPostponingTask(null); if (refresh) void loadAgenda(); }}
          onSaved={(dueAt) => {
            setPostponingTask(null);
            setNotice(`Retorno adiado para ${formatLocalCalendarTime(dueAt)}.`);
            void loadAgenda();
          }} />
      )}

      {/* Create Appointment Slide-Over Drawer */}
      <CustomerProfileDrawer
        open={drawerMode === "appointment"}
        onClose={closeDrawer}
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

          {drawerError && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{drawerError}</p>}
          {leadIdFromQuery && !loading && !leads.some((item) => item.id === leadIdFromQuery) &&
            <p role="status" className="text-sm text-[var(--cliente-text-muted)]">Não conseguimos localizar a oportunidade. Atualize a agenda ou volte ao atendimento.</p>}
          <CrmButton
            type="submit"
            tone="primary"
            disabled={saving || !appointmentForm.title.trim() || !appointmentForm.startAt || (!!appointmentForm.leadId && !leads.some((item) => item.id === appointmentForm.leadId))}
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
        onClose={closeDrawer}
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

          {drawerError && <p role="alert" className="text-sm text-[var(--cliente-danger)]">{drawerError}</p>}
          {leadIdFromQuery && !loading && !leads.some((item) => item.id === leadIdFromQuery) &&
            <p role="status" className="text-sm text-[var(--cliente-text-muted)]">Não conseguimos localizar a oportunidade. Atualize a agenda ou volte ao atendimento.</p>}
          <CrmButton
            type="submit"
            tone="primary"
            disabled={saving || !leads.some((item) => item.id === taskForm.leadId) || !taskForm.title.trim()}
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
  onEditAppointmentTime,
  onToggleTask,
  onPostponeTask,
  onOpenPostSale,
  recordHref,
}: {
  title: string;
  tone: "danger" | "info" | "neutral" | "success";
  items: UnifiedItem[];
  busyId: string | null;
  canOperate: boolean;
  hasAssistedMeetings: boolean;
  onAppointmentAction: (item: AppointmentItem, nextStatus: string) => Promise<void>;
  onEditAppointmentTime: (item: AppointmentItem) => void;
  onToggleTask: (task: FollowUpTask) => Promise<void>;
  onPostponeTask: (task: FollowUpTask) => void;
  onOpenPostSale?: (task: FollowUpTask) => Promise<void>;
  recordHref: (page: "inbox" | "crm", leadId: string) => string;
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
                      href={recordHref("inbox", apt.leadId)}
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
                      disabled={Boolean(busyId)}
                      onClick={() => onEditAppointmentTime(apt)}
                      className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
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
                  {canOperate && canRescheduleAppointment(apt) && (
                    <CrmButton type="button" tone="secondary" disabled={Boolean(busyId)}
                      onClick={() => onEditAppointmentTime(apt)} className="!min-h-11 sm:!min-h-8 !px-2.5 !text-xs">
                      Reagendar
                    </CrmButton>
                  )}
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
          const isBusy = busyId === `task:${task.id}`;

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
                    <span className="text-xs font-semibold text-[var(--cliente-text)] tabular-nums">
                      {formatCrmDate(task.dueAt, "Sem prazo")}
                    </span>
                    <StateBadge label={task.shopifyPostSale ? "Pós-entrega" : "Retorno"} tone="neutral" />
                  </div>
                  <div className="mt-1">
                    <p className="truncate text-[13.5px] font-semibold text-[var(--cliente-text)]">
                      {task.title || "Retorno comercial"}
                    </p>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[var(--cliente-text-soft)] tabular-nums">
                    {task.lead?.nome || "Cliente"}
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
                    href={recordHref("inbox", task.leadId)}
                    className="inline-flex h-8 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" /> Chamar
                  </Link>
                ) : null}
                <Link
                  href={recordHref("crm", task.leadId)}
                  className="inline-flex h-8 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  Ficha
                </Link>
                {canOperate && task.status === "pending" && (
                  <CrmButton type="button" tone="secondary" disabled={Boolean(busyId)}
                    onClick={() => onPostponeTask(task)} className="!min-h-11 sm:!min-h-8">
                    Adiar
                  </CrmButton>
                )}
                {canOperate ? (
                  <CrmButton
                    type="button"
                    tone={task.status === "done" ? "secondary" : "green"}
                    disabled={Boolean(busyId)}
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
