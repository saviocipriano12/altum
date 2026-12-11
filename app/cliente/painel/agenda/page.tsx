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
  SlidersHorizontal,
  Sparkles,
  Video,
} from "lucide-react";
import { clearCommercialCreation, commercialHref, commercialRecordId, commercialReturn } from "@/lib/client-commercial-navigation";
import { type AgendaCalendarMode, agendaCalendarMode, agendaDateKey, agendaEventsByDay, agendaWeekDays, parseAgendaDate } from "@/lib/agenda-calendar";
import { AgendaCalendar, useDefaultAgendaMode } from "./agenda-calendar";
import { useAppointmentOwners } from "./use-appointment-owners";
import { GoogleCalendarMeetingDialog } from "../components/google-calendar-meeting-dialog";
import { ExternalCalendarAvailability } from '../components/external-calendar-availability';
import { AppointmentTimeDialog, canRescheduleAppointment } from "../components/appointment-time-dialog";
import { AppointmentCancellationDialog } from "../components/appointment-cancellation-dialog";
import { FollowUpRescheduleDrawer } from "../components/follow-up-reschedule-drawer";
import { CustomerProfileDrawer } from "@/app/cliente/painel/components/customer-profile-drawer";
import { authedFetch } from "@/app/lib/authed-fetch";
import { CrmDetailRequests, crmDetailScope } from "@/lib/crm-detail-refresh";
import { fetchInboxJson, retryInitialInboxRead } from "@/lib/inbox-request";
import type { EditableAppointment } from "@/lib/appointment-update";
import type { AppointmentCustomerReview } from "@/lib/appointment-request";
import { formatCustomerAppointmentDay } from "@/lib/appointment-preference";
import { hasTeamWideCommercialAccess, resolveCommercialAssigneeId } from "@/lib/commercial-record-access";
import { requestPostSaleConversation } from "@/lib/post-sale-conversation-request";
import { FollowUpUpdateError, updateFollowUp } from "@/lib/follow-up-update";
import { formatLocalCalendarTime, localDateTimeInput, parseLocalDateTime } from "@/lib/local-calendar-time";
import { appointmentDateTimeInput, appointmentTimeZone, parseAppointmentDateTime } from "@/lib/appointment-clock";
import { resolveCompanyTimeZone } from "@/lib/company-time-zone";
import { scheduledFollowUpAgendaHref } from "@/lib/scheduled-follow-up-agenda";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useClientePersonalProfile } from "@/app/cliente/painel/components/cliente-personal-profile";
import {
  ClientActionButton,
  ClientEmptyState,
  ClientTabs,
  PageHeader,
  PanelCard,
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

import { commercialConversationSourceHref, conversationSourceHref } from "@/lib/conversation-source-link";
import { appointmentCustomerNoticeKind, type AppointmentCustomerNoticeKind } from "@/lib/appointment-customer-notice";

type LeadItem = {
  id: string;
  nome?: string;
  empresa?: string;
  owner?: string;
  ownerId?: string;
};

type AppointmentItem = EditableAppointment & {
  leadCompany?: string | null;
  type?: string;
  location?: string | null;
  meetingUrl?: string | null;
  ownerUserId?: string | null;
  sourceChatId?: string;
  sourceMessageId?: string;
  sourceMessageGeneration?: string;
  sourceMessageRevision?: string;
  confirmedByAi?: boolean;
};

function appointmentNoticeHref(appointment: AppointmentItem, tenantId: string | undefined, returnTo: string,
  noticeKind: AppointmentCustomerNoticeKind) {
  if (!tenantId || !appointment.leadId || !appointment.requestedByCustomer || !appointment.sourceMessageId) return null;
  const source = conversationSourceHref(appointment.sourceChatId, appointment.sourceMessageId,
    appointment.sourceMessageGeneration, appointment.sourceMessageRevision);
  const conversation = commercialConversationSourceHref(source, { tenantId, leadId: appointment.leadId, returnTo });
  return conversation ? conversation + "&" + new URLSearchParams({
    confirmAppointmentId: appointment.id, appointmentNotice: noticeKind,
  }) : null;
}

type FollowUpTask = {
  id: string;
  leadId: string;
  title: string;
  status: "pending" | "done";
  ownerUserId?: string | null;
  ownerName?: string | null;
  shopifyPostSale?: boolean;
  hasConversationOrigin?: boolean;
  conversationContext?: { chatId: string; latestReplyAt: string | null } | null;
  conversationContextUnavailable?: boolean;
  version?: number;
  expectedRevision?: string;
  dueAt?: unknown;
  lead?: {
    id: string;
    nome: string;
    empresa?: string;
    owner?: string;
    ownerId?: string;
  } | null;
};

type AppointmentForm = {
  leadId: string;
  title: string;
  type: string;
  startAt: string;
  duration: number;
  ownerUserId: string;
  location: string;
  meetingUrl: string;
  notes: string;
};

type TaskForm = {
  leadId: string;
  title: string;
  dueAt: string;
};

type AgendaSource = "appointments" | "tasks" | "leads";
type AgendaSourceState = "loading" | "ready" | "unavailable" | "idle";

type UnifiedItem =
  | {
      kind: "appointment";
      id: string;
      start: number | null;
      end?: number;
      bucket: "overdue" | "today" | "upcoming" | "done";
      raw: AppointmentItem;
    }
  | {
      kind: "task";
      id: string;
      start: number | null;
      end?: never;
      bucket: "overdue" | "today" | "upcoming" | "done";
      raw: FollowUpTask;
    };

const typeOptions = [
  { value: "reuniao", label: "Reunião" },
  { value: "call", label: "Ligação" },
  { value: "demo", label: "Demonstração" },
  { value: "visita", label: "Visita presencial" },
];

const meetingDurations = [15, 30, 45, 60, 90, 120];

function makeDefaultStart(hoursFromNow = 1, day?: Date, timeZone?: string) {
  const now = new Date();
  const usualTime = new Date(now.getTime() + (day ? 1 : hoursFromNow) * 60 * 60_000);
  const format = (date: Date) => timeZone ? appointmentDateTimeInput(date, timeZone) : localDateTimeInput(date);
  if (!day) return format(usualTime);
  const key = agendaDateKey(day);
  if (key !== format(now).slice(0, 10)) return `${key}T10:00`;
  const usualInput = format(usualTime);
  return usualInput.startsWith(key) ? usualInput : `${key}T23:59`;
}

function isOpenAppointment(item: AppointmentItem) {
  return item.status !== "completed" && item.status !== "canceled" && item.status !== "no_show";
}

function classifyDateBucket(date: Date | null, isCompleted: boolean, now: Date): UnifiedItem["bucket"] {
  if (isCompleted) return "done";
  if (!date) return "upcoming";
  if (date.getTime() < now.getTime()) {
    return "overdue";
  }
  if (agendaDateKey(date) === agendaDateKey(now)) {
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
    params.get("taskId"),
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
  const taskIdFromQuery = appointmentIdFromQuery ? null : commercialRecordId(searchParams.get("taskId"));
  const focusedRecord = Boolean(appointmentIdFromQuery || taskIdFromQuery);
  const initialView = searchParams.get("view");
  const requestedCreation = searchParams.get("create");
  const explicitCalendar = agendaCalendarMode(searchParams.get("calendar"));
  const defaultCalendar = useDefaultAgendaMode();
  const calendarMode = explicitCalendar ?? (initialView === "overdue" ? "list" : defaultCalendar);
  const [now, setNow] = useState(() => new Date());
  const todayKey = agendaDateKey(now);
  const selectedKey = searchParams.get("date");
  const selectedDate = useMemo(() => parseAgendaDate(selectedKey) ?? new Date(`${todayKey}T12:00:00`), [selectedKey, todayKey]);
  const initialKind =
    initialView === "appointments"
      ? "appointments"
      : initialView === "returns" || initialView === "overdue"
        ? "tasks"
        : "all";

  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const { profile } = useClientePersonalProfile();
  const tenantId = tenant?.tenantId;
  const canOperate = hasCapability("edit_leads");
  const companyTimeZone = resolveCompanyTimeZone(tenant?.companyTimeZone);
  const canAssignAppointment = canOperate && hasTeamWideCommercialAccess({
    role: tenant?.tenantRole,
    capabilities: tenant?.capabilities ?? [],
  });
  const canOpenPostSale = canOperate && hasCapability("respond_inbox") && hasModule("inbox");
  const hasAssistedMeetings = hasModule("assisted_meetings");
  const backLink = commercialReturn(searchParams, tenant?.tenantId, leadIdFromQuery);
  const fromConversation = backLink?.page === "inbox";
  const sourceChatId = fromConversation && backLink
    ? commercialRecordId(new URL(backLink.href, "https://cyprian.invalid").searchParams.get("chatId"))
    : null;

  function recordHref(page: "inbox" | "crm", leadId: string, task?: FollowUpTask) {
    const origin = leadId === leadIdFromQuery ? backLink : null;
    const chatId = page === "inbox"
      ? task?.conversationContext?.chatId || (!task?.hasConversationOrigin && origin?.page === "inbox" ? sourceChatId : undefined)
      : undefined;
    if (origin?.page === page && (page === "crm" || !task)) return origin.href;
    return commercialHref(page, {
      tenantId: tenant?.tenantId,
      leadId,
      chatId,
      returnTo: page === "inbox" && task ? followUpHref(task) : origin?.href || commercialHref("agenda", {
        tenantId: tenant?.tenantId,
        leadId,
        appointmentId: !task && leadId === leadIdFromQuery ? appointmentIdFromQuery : null,
        taskId: task?.id ?? (leadId === leadIdFromQuery || !leadIdFromQuery ? taskIdFromQuery : null),
        view: task ? "returns" : kindFilter === "appointments" ? "appointments" : kindFilter === "tasks" ? (statusFilter === "overdue" ? "overdue" : "returns") : undefined,
        calendar: focusedRecord || task ? undefined : calendarMode,
        date: focusedRecord || task ? undefined : agendaDateKey(selectedDate),
      }),
    });
  }

  function followUpHref(task: Pick<FollowUpTask, "id" | "leadId">) {
    return commercialHref("agenda", { tenantId, leadId: task.leadId, taskId: task.id, view: "returns",
      returnTo: task.leadId === leadIdFromQuery ? backLink?.href : undefined });
  }

  function appointmentHref(appointment: Pick<AppointmentItem, "id" | "leadId">) {
    return commercialHref("agenda", {
      tenantId, appointmentId: appointment.id, leadId: appointment.leadId, view: "appointments", calendar: "list",
      returnTo: appointment.leadId === leadIdFromQuery ? backLink?.href : undefined,
    });
  }

  function appointmentInboxHref(appointment: Pick<AppointmentItem, "id" | "leadId">) {
    return commercialHref("inbox", {
      tenantId, leadId: appointment.leadId, returnTo: appointmentHref(appointment),
      chatId: appointment.leadId === leadIdFromQuery ? sourceChatId : null,
    });
  }

  const [kindFilter, setKindFilter] = useState<"all" | "appointments" | "tasks">(initialKind);
  const [statusFilter, setStatusFilter] = useState<"open" | "overdue" | "done">(initialView === "overdue" ? "overdue" : "open");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const activeFilters = Number(kindFilter !== "all") + Number(statusFilter !== "open") + Number(!!search.trim());

  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);
  const [tasks, setTasks] = useState<FollowUpTask[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [sources, setSources] = useState<Record<AgendaSource, AgendaSourceState>>({
    appointments: taskIdFromQuery ? "idle" : "loading",
    tasks: appointmentIdFromQuery ? "idle" : "loading",
    leads: taskIdFromQuery ? "idle" : "loading",
  });
  const loading = Object.values(sources).includes("loading");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [drawerMode, setDrawerMode] = useState<"appointment" | "task" | null>(() => {
    if (!canOperate || focusedRecord) return null;
    if (requestedCreation === "return" && leadIdFromQuery) return "task";
    return requestedCreation === "appointment" ? "appointment" : null;
  });
  const [editingAppointmentTime, setEditingAppointmentTime] = useState<{
    appointment: AppointmentItem;
    confirmationReview?: AppointmentCustomerReview;
  } | null>(null);
  const [googleCalendarTenant, setGoogleCalendarTenant] = useState<string | null>(null);
  const googleCalendarConfigured = Boolean(tenantId && googleCalendarTenant === tenantId);
  const [googleCalendarMeeting, setGoogleCalendarMeeting] = useState<string | null>(null);
  const [cancelingAppointment, setCancelingAppointment] = useState<AppointmentItem | null>(null);
  const [canceledAppointment, setCanceledAppointment] = useState<(AppointmentItem & { noticeKind?: AppointmentCustomerNoticeKind | null }) | null>(null);
  const [postponingTask, setPostponingTask] = useState<FollowUpTask | null>(null);
  const [completedFollowUpPrompt, setCompletedFollowUpPrompt] = useState<{
    leadId: string;
    leadName: string;
    task?: FollowUpTask;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | { message: string; href: string; label: string } | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const [appointmentForm, setAppointmentForm] = useState<AppointmentForm>({
    leadId: leadIdFromQuery,
    title: "",
    type: "reuniao",
    startAt: makeDefaultStart(1, parseAgendaDate(selectedKey) ?? undefined, companyTimeZone),
    duration: 60,
    ownerUserId: "",
    location: "",
    meetingUrl: "",
    notes: "",
  });

  const [taskForm, setTaskForm] = useState<TaskForm>({
    leadId: leadIdFromQuery,
    title: "",
    dueAt: makeDefaultStart(24, parseAgendaDate(selectedKey) ?? undefined),
  });

  const requests = useRef(new CrmDetailRequests());
  const active = useRef(false);
  const writeLock = useRef(false);
  const appointmentEdited = useRef(false);
  const cancellationNotice = useRef<HTMLDivElement>(null);
  const creationAttempts = useRef<Partial<Record<"appointment" | "task" | "quick", { fingerprint: string; id: string }>>>({});
  const scope = crmDetailScope(tenant?.tenantId, tenant?.userId, leadIdFromQuery || null);
  const ownerDirectory = useAppointmentOwners(tenant?.tenantId, canAssignAppointment && drawerMode === "appointment");
  const appointmentLeadId = leadIdFromQuery || appointmentForm.leadId;
  const appointmentLead = leads.find((lead) => lead.id === appointmentLeadId);
  const taskLeadId = leadIdFromQuery || taskForm.leadId;
  const taskLead = leads.find((lead) => lead.id === taskLeadId);
  const linkedLeadPlaceholder = sources.leads === "loading" ? "Carregando cliente vinculado…" : "Cliente vinculado indisponível";
  const selfOwnerId = tenant?.userId ?? "";
  const profileName = profile?.name;
  const personalName = profileName || tenant?.userName?.trim();
  const selfOwner = personalName ? `Eu · ${personalName}` : "Eu";
  const ownerId = canAssignAppointment
    ? appointmentForm.ownerUserId || appointmentLead?.ownerId || selfOwnerId
    : selfOwnerId;
  const teamOwners = ownerDirectory.options.filter(({ id }) => id !== selfOwnerId);
  const directoryOwner = teamOwners.find(({ id }) => id === ownerId);
  const ownerOutsideDirectory = Boolean(canAssignAppointment && ownerId && ownerId !== selfOwnerId && !directoryOwner);
  const ownerUnavailable = ownerOutsideDirectory && (
    ownerDirectory.unavailable.has(ownerId) || (ownerDirectory.status === "ready" && !ownerDirectory.partial)
  );
  const appointmentStart = drawerMode === "appointment" ? parseAppointmentDateTime(appointmentForm.startAt, companyTimeZone) : null;
  const appointmentEnd = appointmentStart && new Date(appointmentStart.getTime() + appointmentForm.duration * 60_000);

  useEffect(() => {
    const updateTime = () => setNow(new Date());
    const timer = window.setInterval(updateTime, 60_000);
    document.addEventListener("visibilitychange", updateTime);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", updateTime);
    };
  }, []);

  useEffect(() => {
    if (!canOperate || focusedRecord) return;
    if (requestedCreation === "return" && leadIdFromQuery) setDrawerMode("task");
    if (requestedCreation === "appointment") setDrawerMode("appointment");
  }, [focusedRecord, canOperate, leadIdFromQuery, requestedCreation]);

  useEffect(() => {
    if (!canceledAppointment) return;
    const frame = window.requestAnimationFrame(() => cancellationNotice.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [canceledAppointment]);

  function closeDrawer() {
    if (writeLock.current) return;
    clearCommercialCreation("agenda", leadIdFromQuery);
    setDrawerMode(null);
    setDrawerError(null);
  }

  function changeCalendar(mode: AgendaCalendarMode, date: Date, replace = false) {
    const url = new URL(window.location.href);
    const key = agendaDateKey(date);
    if (url.searchParams.get("calendar") === mode && url.searchParams.get("date") === key) return;
    url.searchParams.set("calendar", mode);
    url.searchParams.set("date", key);
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  function revealSavedDate(date: Date | null) {
    if (focusedRecord || calendarMode === "list") return;
    if (!date) changeCalendar("list", selectedDate, true);
    else if (agendaDateKey(date) !== agendaDateKey(selectedDate)) changeCalendar(calendarMode, date, true);
  }

  function openCreation(mode: "appointment" | "task") {
    const day = calendarMode !== "list" && !focusedRecord ? selectedDate : undefined;
    if (mode === "appointment") {
      setAppointmentForm((form) => appointmentEdited.current || creationAttempts.current.appointment ? form : {
        ...form, startAt: makeDefaultStart(1, day, companyTimeZone),
      });
    } else {
      setTaskForm((form) => form.title || creationAttempts.current.task ? form : {
        ...form, dueAt: makeDefaultStart(24, day),
      });
    }
    setDrawerError(null);
    setDrawerMode(mode);
  }

  function attemptId(kind: "appointment" | "task" | "quick", values: unknown) {
    const fingerprint = JSON.stringify(values);
    const previous = creationAttempts.current[kind];
    if (previous?.fingerprint === fingerprint) return previous.id;
    const id = crypto.randomUUID();
    creationAttempts.current[kind] = { fingerprint, id };
    return id;
  }

  const loadAgenda = useCallback(async (quiet = false) => {
    if (!tenantId || !active.current) return;
    const ticket = requests.current.begin(scope, quiet);
    if (!ticket) return;
    const current = () => requests.current.accepts(ticket, scope);
    const requestSignal = ticket.controller.signal;
    if (!quiet) setSources({
      appointments: taskIdFromQuery ? "idle" : "loading",
      tasks: appointmentIdFromQuery ? "idle" : "loading",
      leads: taskIdFromQuery ? "idle" : "loading",
    });

    const base = `/api/tenant/${encodeURIComponent(tenantId)}`;
    const target = new URLSearchParams();
    if (leadIdFromQuery) target.set("leadId", leadIdFromQuery);
    if (appointmentIdFromQuery) target.set("appointmentId", appointmentIdFromQuery);
    const followQuery = new URLSearchParams({ view: "agenda" });
    if (leadIdFromQuery) followQuery.set("leadId", leadIdFromQuery);
    if (taskIdFromQuery) followQuery.set("taskId", taskIdFromQuery);
    const leadUrl = leadIdFromQuery
      ? `${base}/leads/${encodeURIComponent(leadIdFromQuery)}?view=compact`
      : `${base}/leads?limit=120&view=compact`;

    async function readSource<T>(
      source: AgendaSource,
      path: string,
      commit: (items: T[]) => void,
    ) {
      try {
        const read = () => fetchInboxJson<{ items?: T[]; lead?: T; tenantId?: string }>(
          signal => authedFetch(path, { signal: AbortSignal.any([signal, requestSignal]), cache: "no-store" }),
          15_000,
        );
        const { response, payload } = await (quiet ? read() : retryInitialInboxRead(read, requestSignal));
        if (!current()) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) commit([]);
        if (source === "leads" && leadIdFromQuery && response.status === 404) {
          setSources(previous => ({ ...previous, leads: "ready" }));
          return;
        }
        const items = source === "leads" && leadIdFromQuery && payload?.lead ? [payload.lead] : payload?.items;
        if (!response.ok || (payload?.tenantId && payload.tenantId !== tenantId) || !Array.isArray(items)) {
          throw new Error("Consulta indisponível");
        }
        commit(items);
        setSources(previous => ({ ...previous, [source]: "ready" }));
      } catch {
        if (!current()) return;
        if (quiet && source === "tasks") {
          setTasks(previous => previous.map(task => task.id === taskIdFromQuery
            ? { ...task, conversationContextUnavailable: true } : task));
        } else {
          setSources(previous => ({ ...previous, [source]: "unavailable" }));
        }
      }
    }

    await Promise.all([
      taskIdFromQuery ? null : readSource("appointments", `${base}/appointments?${target}`, setAppointments),
      appointmentIdFromQuery ? null : readSource("tasks", `${base}/follow-ups?${followQuery}`, setTasks),
      taskIdFromQuery ? null : readSource("leads", leadUrl, setLeads),
    ]);
    requests.current.finish(ticket);
  }, [appointmentIdFromQuery, taskIdFromQuery, leadIdFromQuery, tenantId, scope]);

  useEffect(() => {
    active.current = true;
    const manager = requests.current;
    void loadAgenda();
    return () => {
      active.current = false;
      manager.cancelScope(scope);
    };
  }, [loadAgenda, scope]);

  const watchLinkedTask = Boolean(taskIdFromQuery && tasks.some(task =>
    task.id === taskIdFromQuery && task.status === "pending" && task.hasConversationOrigin));
  useEffect(() => {
    if (!watchLinkedTask) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && !writeLock.current) void loadAgenda(true);
    };
    const timer = window.setInterval(refresh, 25_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadAgenda, watchLinkedTask]);

  const unifiedItems = useMemo(() => {
    const term = deferredSearch.trim().toLowerCase();
    const result: UnifiedItem[] = [];

    if (appointmentIdFromQuery || (!taskIdFromQuery && kindFilter !== "tasks")) {
      for (const stored of appointments) {
        const apt = selfOwnerId && profileName && resolveCommercialAssigneeId(stored) === selfOwnerId
          ? { ...stored, ownerName: profileName } : stored;
        if (leadIdFromQuery && apt.leadId !== leadIdFromQuery) continue;
        const open = isOpenAppointment(apt);
        if (appointmentIdFromQuery ? apt.id !== appointmentIdFromQuery : (statusFilter !== "done") !== open) continue;

        if (term) {
          const text = `${apt.title || ""} ${apt.leadName || ""} ${apt.leadCompany || ""} ${apt.ownerName || ""}`.toLowerCase();
          if (!text.includes(term)) continue;
        }

        const date = toCrmDate(apt.startAt);
        const bucket = classifyDateBucket(date, !open, now);
        if (!appointmentIdFromQuery && statusFilter === "overdue" && bucket !== "overdue") continue;
        result.push({
          kind: "appointment",
          id: `apt:${apt.id}`,
          start: date?.getTime() ?? null,
          end: toCrmDate(apt.endAt)?.getTime(),
          bucket,
          raw: apt,
        });
      }
    }

    if (!appointmentIdFromQuery && (taskIdFromQuery || kindFilter !== "appointments")) {
      for (const task of tasks) {
        if (leadIdFromQuery && task.leadId !== leadIdFromQuery) continue;
        const isDone = task.status === "done";
        if (taskIdFromQuery ? task.id !== taskIdFromQuery : (statusFilter === "done") !== isDone) continue;

        if (term) {
          const text = `${task.title || ""} ${task.lead?.nome || ""} ${task.lead?.empresa || ""} ${task.ownerName || task.lead?.owner || ""}`.toLowerCase();
          if (!text.includes(term)) continue;
        }

        const date = toCrmDate(task.dueAt);
        const bucket = classifyDateBucket(date, isDone, now);
        if (!taskIdFromQuery && statusFilter === "overdue" && bucket !== "overdue") continue;
        result.push({
          kind: "task",
          id: `task:${task.id}`,
          start: date?.getTime() ?? null,
          bucket,
          raw: task,
        });
      }
    }

    return result.sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
  }, [appointments, tasks, kindFilter, statusFilter, deferredSearch, leadIdFromQuery, appointmentIdFromQuery, taskIdFromQuery, now, selfOwnerId, profileName]);

  const grouped = useMemo(() => {
    const overdue = unifiedItems.filter((i) => i.bucket === "overdue");
    const today = unifiedItems.filter((i) => i.bucket === "today");
    const upcoming = unifiedItems.filter((i) => i.bucket === "upcoming" && i.start !== null);
    const done = unifiedItems.filter((i) => i.bucket === "done" && i.start !== null);
    const undated = unifiedItems.filter((i) => i.start === null);
    return { overdue, today, upcoming, done, undated };
  }, [unifiedItems]);

  const week = useMemo(() => calendarMode === "week" ? agendaWeekDays(selectedDate) : [], [calendarMode, selectedDate]);
  const itemsByDay = useMemo(() => {
    if (focusedRecord || calendarMode === "list") return null;
    return agendaEventsByDay(week.length ? week : [selectedDate], unifiedItems, (item) =>
      item.start === null ? null : { start: item.start, end: item.end },
    );
  }, [focusedRecord, calendarMode, selectedDate, unifiedItems, week]);
  const selectedItems = itemsByDay?.get(agendaDateKey(selectedDate)) ?? [];
  const listSources: Array<"appointments" | "tasks"> = appointmentIdFromQuery || (!taskIdFromQuery && kindFilter === "appointments")
    ? ["appointments"] : taskIdFromQuery || kindFilter === "tasks" ? ["tasks"] : ["appointments", "tasks"];
  const waitingForList = listSources.some(source => sources[source] === "loading");
  const unavailableSources = listSources.filter(source => sources[source] === "unavailable").map(source =>
    source === "appointments" ? "reuniões" : "retornos",
  );
  const missingResults = unavailableSources.length > 0;
  const overdueReturns = !focusedRecord && kindFilter === "tasks" && statusFilter === "overdue";
  const inDateView = !focusedRecord && calendarMode !== "list";
  const hasResults = inDateView ? selectedItems.length > 0 : unifiedItems.length > 0;

  async function saveAppointmentStatus(item: AppointmentItem, nextStatus: "confirmed" | "completed") {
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
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean; appointmentId?: string; error?: string; customerReview?: AppointmentCustomerReview; googleCalendarPublicationQueued?: boolean;
      };
      if (res.status === 409 && nextStatus === "confirmed" && payload.customerReview) {
        setEditingAppointmentTime({ appointment: item, confirmationReview: payload.customerReview });
        return;
      }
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
        setNotice(payload.googleCalendarPublicationQueued ? "Reunião confirmada. Publicação no Google Calendar na fila." : "Compromisso atualizado.");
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
          task,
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
      if (active.current) router.push(commercialHref("inbox", {
        tenantId: tenant.tenantId, leadId: task.leadId, chatId, postSaleTaskId: task.id, returnTo: followUpHref(task),
      }));
    } catch (error) {
      if (active.current) setError(error instanceof Error ? error.message : "Não foi possível abrir a conversa.");
    } finally {
      writeLock.current = false;
      if (active.current) setBusyId(null);
    }
  }

  async function scheduleNextStepQuick(daysAhead: number) {
    if (!tenant?.tenantId || !canOperate || writeLock.current || !completedFollowUpPrompt) return;
    const { leadId, leadName, task } = completedFollowUpPrompt;
    writeLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const due = new Date();
      due.setDate(due.getDate() + daysAhead);
      due.setHours(10, 0, 0, 0);
      const values = {
        title: `Acompanhar próximo passo com ${leadName}`,
        dueAt: due.toISOString(),
        priority: "medium",
        type: "follow_up",
        sourceChatId: task?.conversationContext?.chatId,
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
      setKindFilter("tasks");
      setStatusFilter("open");
      setSearch("");
      revealSavedDate(due);
      setNotice({
        message: `Próximo retorno agendado com ${leadName}.`,
        href: followUpHref({ id: payload.taskId, leadId }), label: "Ver retorno",
      });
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
    if (!tenant?.tenantId || !canOperate || writeLock.current || !ownerId || ownerUnavailable
      || (appointmentLeadId && !appointmentLead) || !appointmentForm.title.trim()) return;
    if (!appointmentStart || !appointmentEnd) {
      setDrawerError("Escolha uma data e hora válidas e sem ambiguidade no fuso da empresa.");
      return;
    }
    writeLock.current = true;
    setSaving(true);
    setDrawerError(null);
    if (canAssignAppointment && !appointmentForm.ownerUserId) {
      setAppointmentForm((form) => ({ ...form, ownerUserId: ownerId }));
    }

    try {
      const values = {
        leadId: appointmentLeadId || null,
        title: appointmentForm.title.trim(),
        type: appointmentForm.type,
        status: "scheduled",
        startAt: appointmentStart.toISOString(),
        endAt: appointmentEnd.toISOString(),
        ownerUserId: ownerId,
        location: appointmentForm.location || null,
        meetingUrl: appointmentForm.meetingUrl || null,
        notes: appointmentForm.notes || null,
      };
      const requestId = attemptId("appointment", values);
      const { response, payload } = await fetchInboxJson<{ error?: string; code?: string; id?: string; ok?: boolean }>(
        (signal) => authedFetch(`/api/tenant/${tenant.tenantId}/appointments`, {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...values, requestId }),
        }), 20_000,
      );
      if (!active.current) return;
      if (response.status >= 500 || !payload) throw new Error("Reunião sem confirmação");
      if (!response.ok || payload.error) {
        if (payload.code === "commercial_record_access_denied") {
          setDrawerError("Confira se você e o responsável têm acesso à ficha deste cliente.");
        } else if (payload.code === "appointment_owner_denied" || payload.code === "user_blocked"
          || payload.code === "tenant_access_denied" || payload.code === "tenant_capability_denied") {
          setDrawerError("Não conseguimos confirmar o responsável. Confira as permissões ou escolha outra pessoa.");
          if (canAssignAppointment) ownerDirectory.retry();
        } else {
          setDrawerError(payload.error || "Falha ao criar reunião.");
        }
        return;
      }
      if (payload.ok !== true || !payload.id) throw new Error("Reunião sem confirmação");
      delete creationAttempts.current.appointment;
      appointmentEdited.current = false;
      clearCommercialCreation("agenda", leadIdFromQuery);
      setDrawerMode(null);
      setAppointmentForm({
        leadId: leadIdFromQuery,
        title: "",
        type: "reuniao",
        startAt: makeDefaultStart(1, undefined, companyTimeZone),
        duration: 60,
        ownerUserId: "",
        location: "",
        meetingUrl: "",
        notes: "",
      });
      setKindFilter("appointments");
      setStatusFilter("open");
      setSearch("");
      revealSavedDate(appointmentStart);
      setNotice("Reunião adicionada à agenda.");
      await loadAgenda();
    } catch {
      if (active.current) setDrawerError("Não conseguimos confirmar a reunião. Tente novamente com os mesmos dados para conferir a tentativa sem duplicar.");
    } finally {
      writeLock.current = false;
      if (active.current) setSaving(false);
    }
  }

  async function createTask(event: FormEvent) {
    event.preventDefault();
    if (!tenant?.tenantId || !canOperate || writeLock.current || !taskLead) return;
    const dueAt = parseLocalDateTime(taskForm.dueAt);
    if (taskForm.dueAt && !dueAt) {
      setDrawerError("Escolha uma data e hora válidas no fuso do aparelho.");
      return;
    }
    writeLock.current = true;
    setSaving(true);
    setDrawerError(null);

    try {
      const values = {
        title: taskForm.title.trim(),
        dueAt: dueAt?.toISOString(),
        priority: "medium",
        type: "follow_up",
        ...(sourceChatId && taskLeadId === leadIdFromQuery ? { sourceChatId } : {}),
      };
      const res = await authedFetch(
        `/api/tenant/${tenant.tenantId}/leads/${encodeURIComponent(taskLeadId)}/tasks`,
        {
          method: "POST",
          signal: AbortSignal.timeout(20_000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...values, requestId: attemptId("task", [taskLeadId, values]) }),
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
      revealSavedDate(dueAt);
      setNotice({
        message: "Retorno agendado.",
        href: followUpHref({ id: payload.taskId, leadId: taskLeadId }), label: "Ver retorno",
      });
      await loadAgenda();
    } catch {
      setDrawerError("Não conseguimos confirmar o retorno. Tente novamente com os mesmos dados para conferir a tentativa sem duplicar.");
    } finally {
      writeLock.current = false;
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!tenantId || !canOperate) return;
    const controller = new AbortController();
    const endpoint = "/api/tenant/" + encodeURIComponent(tenantId) + "/google-calendar";
    void authedFetch(endpoint, {cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])})
      .then(response => response.ok ? response.json() : null)
      .then(result => { if (!controller.signal.aborted) setGoogleCalendarTenant(result?.configured === true ? tenantId : null); })
      .catch(() => { /* The internal schedule remains available while Google settings cannot be read. */ });
    return () => controller.abort();
  }, [tenantId, canOperate]);

  const rowActions = {
    busyId,
    now,
    canOperate,
    hasAssistedMeetings,
    onAppointmentAction: saveAppointmentStatus,
    onEditAppointmentTime: (appointment: AppointmentItem) => setEditingAppointmentTime({ appointment }),
    onCancelAppointment: setCancelingAppointment,
    onGoogleCalendar: googleCalendarConfigured ? setGoogleCalendarMeeting : undefined,
    onToggleTask: toggleTaskStatus,
    onPostponeTask: setPostponingTask,
    canViewInbox: hasModule("inbox"),
    canReplyInInbox: hasCapability("respond_inbox"),
    tenantId: tenant?.tenantId,
    onOpenPostSale: canOpenPostSale ? openPostSaleConversation : undefined,
    recordHref,
    followUpHref,
    appointmentHref,
    appointmentInboxHref,
  };
  const canceledNoticeHref = canceledAppointment?.noticeKind && hasModule("inbox") && hasCapability("respond_inbox")
    ? appointmentNoticeHref(canceledAppointment, tenant?.tenantId, appointmentHref(canceledAppointment), canceledAppointment.noticeKind)
    : null;
  const refreshButton = (
    <ClientActionButton type="button" tone="secondary" aria-label="Atualizar" disabled={loading} onClick={() => { setError(null); void loadAgenda(); }}>
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />}
      Atualizar
    </ClientActionButton>
  );

  return (
    <CrmWorkspace>
      {canOperate && tenantId && googleCalendarMeeting && <GoogleCalendarMeetingDialog
        key={tenantId + "/" + googleCalendarMeeting} tenantId={tenantId} appointmentId={googleCalendarMeeting}
        onDismiss={() => setGoogleCalendarMeeting(null)} />}
      {canOperate && tenant?.tenantId && editingAppointmentTime ? (
        <AppointmentTimeDialog
          key={editingAppointmentTime.appointment.id}
          tenantId={tenant.tenantId}
          appointment={editingAppointmentTime.appointment}
          confirmationReview={editingAppointmentTime.confirmationReview}
          onDismiss={(refresh) => { setEditingAppointmentTime(null); if (refresh) void loadAgenda(); }}
          onConfirm={(startAt, wasDraft, publicationQueued, noticeKind) => {
            setEditingAppointmentTime(null);
            revealSavedDate(startAt);
            const action = editingAppointmentTime.confirmationReview ? "confirmado" : wasDraft ? "agendado" : "reagendado";
            const message = `Compromisso ${action} para ${formatLocalCalendarTime(startAt, "Sem data", companyTimeZone)}.${publicationQueued ? " Publicação no Google Calendar na fila." : ""}`;
            const meeting = editingAppointmentTime.appointment;
            const href = noticeKind && hasModule("inbox") && hasCapability("respond_inbox")
              ? appointmentNoticeHref(meeting, tenant?.tenantId, appointmentHref(meeting), noticeKind) : null;
            setNotice(href ? { message, href, label: "Avisar cliente" } : message);
            void loadAgenda();
          }}
        />
      ) : null}
      {canOperate && tenant?.tenantId && cancelingAppointment ? (
        <AppointmentCancellationDialog
          key={cancelingAppointment.id}
          tenantId={tenant.tenantId}
          appointment={cancelingAppointment}
          onDismiss={(refresh) => {
            setCancelingAppointment(null);
            if (refresh) void loadAgenda();
          }}
          onCanceled={(noticeKind) => {
            setCancelingAppointment(null);
            setCanceledAppointment({ ...cancelingAppointment, noticeKind });
            setNotice(null);
            setAppointments((items) => items.map((item) =>
              item.id === cancelingAppointment.id ? { ...item, status: "canceled",
                ...(noticeKind === "cancellation" ? { customerScheduleNotice: "cancellation" } : {}) } : item,
            ));
            void loadAgenda();
          }}
        />
      ) : null}

      <div data-v4-clean className="space-y-4">
        <PageHeader
          title={overdueReturns ? "Retornos atrasados" : "Agenda Comercial"}
          actions={
            <>
              {backLink && <Link href={backLink.href} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold">
                <ArrowLeft className="size-4" aria-hidden="true" /> {backLink.label}
              </Link>}
              {canOperate && !taskIdFromQuery && !overdueReturns ? (
                <>
                  <ClientActionButton
                    type="button"
                    tone="primary"
                    onClick={() => openCreation("appointment")}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agendar reunião
                  </ClientActionButton>
                  <ClientActionButton
                    type="button"
                    tone="secondary"
                    onClick={() => openCreation("task")}
                  >
                    <Clock3 className="h-3.5 w-3.5" />
                    Novo retorno
                  </ClientActionButton>
                </>
              ) : null}
              <div className={focusedRecord ? undefined : "hidden sm:block"}>{refreshButton}</div>
            </>
          }
        />

        {error ? <CrmNotice tone="red">{error}</CrmNotice> : null}
        {notice ? (
          <CrmNotice tone="green">
            {typeof notice === "string" ? notice : (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{notice.message}</span>
                <Link href={notice.href} className="font-semibold underline underline-offset-2">{notice.label}</Link>
              </span>
            )}
          </CrmNotice>
        ) : null}
        {canceledAppointment ? (
          <div ref={cancellationNotice} tabIndex={-1}>
            <CrmNotice tone="green">
              {canceledAppointment.status === "draft" ? "Sugestão descartada." : "Reunião cancelada na Cyprian."}{" "}
              {!appointmentIdFromQuery && <Link
                className="font-semibold underline"
                href={commercialHref("agenda", {
                  tenantId: tenant?.tenantId, leadId: canceledAppointment.leadId, appointmentId: canceledAppointment.id,
                  returnTo: canceledAppointment.leadId === leadIdFromQuery ? backLink?.href : undefined,
                })}
              >Ver registro</Link>}
              {canceledNoticeHref ? <Link href={canceledNoticeHref} className="mx-2 inline-flex min-h-11 items-center font-semibold underline underline-offset-2">Avisar cliente</Link> : null}
              {googleCalendarConfigured && canceledAppointment.startAt && <CrmButton type="button" tone="subtle"
                onClick={() => setGoogleCalendarMeeting(canceledAppointment.id)}>Google Calendar</CrmButton>}
            </CrmNotice>
          </div>
        ) : null}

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
                disabled={saving || Boolean(busyId)}
                onClick={() => void scheduleNextStepQuick(1)}
              >
                Amanhã 10h
              </CrmButton>
              <CrmButton
                type="button"
                disabled={saving || Boolean(busyId)}
                onClick={() => void scheduleNextStepQuick(3)}
              >
                Em 3 dias
              </CrmButton>
              {hasModule("inbox") ? (
                <Link
                  href={recordHref("inbox", completedFollowUpPrompt.leadId, completedFollowUpPrompt.task)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-1.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]"
                >
                  <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" />
                  {completedFollowUpPrompt.task?.conversationContext?.chatId ? "Abrir conversa" : "Ver conversas"}
                </Link>
              ) : null}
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
            {fromConversation ? "Mostrando o compromisso da conversa." : "Mostrando o compromisso selecionado."}{" "}
            <Link href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: leadIdFromQuery, view: "appointments", calendar: "list", returnTo: backLink?.href })} className="font-semibold underline">
              Ver outros compromissos
            </Link>
          </CrmNotice>
        ) : taskIdFromQuery ? (
          <Link href={commercialHref("agenda", { tenantId: tenant?.tenantId, leadId: leadIdFromQuery, view: "returns", calendar: "list", returnTo: backLink?.href })} className="inline-flex min-h-11 items-center text-sm font-semibold underline">
            Ver outros retornos
          </Link>
        ) : leadIdFromQuery ? (
          <CrmNotice tone="blue">
            {leads[0]?.nome ? `Agenda de ${leads[0].nome}.` : "Agenda da oportunidade selecionada."}{" "}
            <Link href={commercialHref("agenda", { tenantId: tenant?.tenantId, calendar: calendarMode, date: agendaDateKey(selectedDate) })} className="font-semibold underline">
              Mostrar toda a agenda
            </Link>
          </CrmNotice>
        ) : null}

        {!focusedRecord ? (
          <AgendaCalendar
            mode={calendarMode}
            date={selectedDate}
            today={now}
            week={week}
            count={(day) => waitingForList || missingResults ? null : itemsByDay?.get(agendaDateKey(day))?.length ?? 0}
            pending={waitingForList || missingResults || statusFilter !== "open" ? null : {
              overdue: grouped.overdue.length, undated: grouped.undated.length,
            }}
            onChange={changeCalendar}
          />
        ) : null}

        {!focusedRecord ? (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:hidden">
              <ClientActionButton
                type="button"
                tone="secondary"
                aria-expanded={filtersOpen}
                aria-controls="agenda-filtros"
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <SlidersHorizontal className="size-4" aria-hidden="true" />
                {activeFilters ? `Filtros (${activeFilters})` : "Filtros"}
              </ClientActionButton>
              {refreshButton}
            </div>
            <div id="agenda-filtros" className={`flex-wrap items-center gap-2.5 rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 sm:flex ${filtersOpen ? "mt-2 flex sm:mt-0" : "hidden"}`}>
              <div className="relative w-full sm:min-w-[220px] sm:max-w-[280px] sm:flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cliente-text-soft)]" />
                <CrmInput
                  aria-label="Buscar na agenda"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Cliente, assunto ou responsável"
                  className="w-full pl-8"
                />
              </div>
              <ClientTabs
                className="max-sm:[&_button]:min-h-11"
                value={kindFilter}
                onChange={(value) => setKindFilter(value as "all" | "appointments" | "tasks")}
                items={[
                  { value: "all", label: "Tudo" },
                  { value: "appointments", label: "Reuniões" },
                  { value: "tasks", label: "Retornos" },
                ]}
              />
              <ClientTabs
                className="max-sm:[&_button]:min-h-11"
                value={statusFilter}
                onChange={(value) => setStatusFilter(value as typeof statusFilter)}
                items={[
                  { value: "open", label: "Em aberto" },
                  { value: "overdue", label: "Atrasados" },
                  { value: "done", label: "Concluídos" },
                ]}
              />
            </div>
          </div>
        ) : null}

        {!focusedRecord && tenantId && hasModule("crm") && hasModule("inbox") && kindFilter !== "appointments" && (
          <Link href={scheduledFollowUpAgendaHref(tenantId)}
            className="inline-flex min-h-11 w-fit items-center gap-2 rounded-lg border border-[var(--cliente-border)] px-3 text-sm font-semibold hover:bg-[var(--cliente-surface-hover)]">
            <MessageSquare className="size-4" aria-hidden="true" /> Mensagens programadas
          </Link>
        )}

        {hasResults && (missingResults || waitingForList) && (
          <p role="status" className="text-sm text-[var(--cliente-text-muted)]">
            {missingResults
              ? `Não foi possível atualizar ${unavailableSources.join(" e ")}. A lista pode estar incompleta.`
              : "A agenda ainda está sendo atualizada."}
          </p>
        )}
        {!hasResults && waitingForList ? (
          <div className="space-y-2.5" role="status">
            <p className="sr-only">Carregando agenda</p>
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-16 animate-pulse rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)]"
              />
            ))}
          </div>
        ) : !hasResults && missingResults ? (
          <CrmEmpty title={taskIdFromQuery ? "Não foi possível carregar o retorno" : appointmentIdFromQuery ? "Não foi possível carregar o compromisso" : "Não foi possível carregar toda a agenda"}
            description="Use Atualizar para consultar os itens que faltam." />
        ) : !hasResults ? (
          <ClientEmptyState
            title={appointmentIdFromQuery ? "Compromisso indisponível" : taskIdFromQuery ? "Retorno indisponível" : inDateView ? "Nenhum item nesta data" : "Nenhum item nesta lista"}
            description={appointmentIdFromQuery
              ? "Confira os compromissos disponíveis na Agenda do cliente."
              : taskIdFromQuery ? "Confira os outros retornos da Agenda." : search || kindFilter !== "all" || statusFilter === "done"
                ? "Ajuste os filtros para ver outros itens."
                : inDateView ? "Escolha outra data ou consulte a lista completa." : undefined}
            action={inDateView && search.trim() ? (
              <ClientActionButton type="button" tone="secondary" onClick={() => changeCalendar("list", selectedDate)}>
                Buscar na lista completa
              </ClientActionButton>
            ) : undefined}
          />
        ) : (
          <div className="space-y-4">
            {focusedRecord ? (
              <AgendaBucketSection
                {...rowActions}
                title={taskIdFromQuery ? "Retorno selecionado" : fromConversation ? "Compromisso da conversa" : "Compromisso selecionado"}
                tone="neutral"
                items={unifiedItems}
              />
            ) : inDateView ? (
              <AgendaBucketSection {...rowActions} title="Atividades do dia" tone="info" items={selectedItems} />
            ) : statusFilter !== "done" ? (
              <>
                <AgendaBucketSection {...rowActions} title="Atrasados" tone="danger" items={grouped.overdue} />
                <AgendaBucketSection {...rowActions} title="Hoje" tone="info" items={grouped.today} />
                <AgendaBucketSection {...rowActions} title="Próximos dias" tone="neutral" items={grouped.upcoming} />
                <AgendaBucketSection {...rowActions} title="Sem data" tone="neutral" items={grouped.undated} />
              </>
            ) : (
              <>
                <AgendaBucketSection {...rowActions} title="Concluídos" tone="success" items={grouped.done} />
                <AgendaBucketSection {...rowActions} title="Sem data" tone="neutral" items={grouped.undated} />
              </>
            )}
          </div>
        )}
      </div>

      {canOperate && tenant?.tenantId && postponingTask && (
        <FollowUpRescheduleDrawer key={postponingTask.id} tenantId={tenant.tenantId} task={postponingTask}
          onClose={(refresh) => { setPostponingTask(null); if (refresh) void loadAgenda(); }}
          onSaved={(dueAt) => {
            setPostponingTask(null);
            revealSavedDate(dueAt);
            setNotice(`Retorno adiado para ${formatLocalCalendarTime(dueAt)}.`);
            void loadAgenda();
          }} />
      )}

      {/* Create Appointment Slide-Over Drawer */}
      <CustomerProfileDrawer
        open={drawerMode === "appointment"}
        onClose={closeDrawer}
        title="Agendar reunião"
        footer={
          <div className="space-y-2">
            {drawerError && <CrmNotice tone="red">{drawerError}</CrmNotice>}
            <CrmButton
              type="submit"
              form="agenda-create-meeting"
              tone="primary"
              disabled={saving || !appointmentForm.title.trim() || !!(appointmentLeadId && !appointmentLead)
                || !appointmentStart || !ownerId || ownerUnavailable}
              className="w-full"
            >
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
              {saving ? "Salvando…" : "Salvar reunião"}
            </CrmButton>
          </div>
        }
        width="md"
      >
        <form id="agenda-create-meeting" onSubmit={(event) => void createAppointment(event)}
          onChangeCapture={() => { appointmentEdited.current = true; setDrawerError(null); }}>
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <label className="block text-sm font-medium">
              Cliente / Negócio
              <CrmSelect
                value={appointmentLeadId}
                disabled={Boolean(leadIdFromQuery)}
                onChange={(e) => setAppointmentForm((prev) => ({ ...prev, leadId: e.target.value, ownerUserId: "" }))}
                className="mt-1 min-w-0 w-full max-sm:text-base"
              >
                <option value="">Sem cliente vinculado</option>
                {appointmentLeadId && !appointmentLead && (
                  <option value={appointmentLeadId}>{linkedLeadPlaceholder}</option>
                )}
                {leads.map((lead) => (
                  <option key={lead.id} value={lead.id}>
                    {lead.nome || "Contato"} {lead.empresa ? `· ${lead.empresa}` : ""}
                  </option>
                ))}
              </CrmSelect>
            </label>
            {sources.leads === "unavailable" ? (
              <div role="status" className="space-y-2">
                <CrmNotice tone="orange">Não foi possível atualizar a lista de clientes.</CrmNotice>
                <CrmButton type="button" disabled={loading} onClick={() => void loadAgenda()}>Tentar carregar clientes</CrmButton>
              </div>
            ) : appointmentLeadId && sources.leads === "ready" && !appointmentLead && (
              <CrmNotice tone="orange">{leadIdFromQuery ? "Volte à tela anterior para conferir se o cliente ainda está disponível." : "Confira se o cliente ainda está disponível ou selecione outro na lista."}</CrmNotice>
            )}

            <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <label className="block min-w-0 text-sm font-medium">
                Data e horário da empresa
                <CrmInput
                  required
                  type="datetime-local"
                  value={appointmentForm.startAt}
                  onChange={(e) => setAppointmentForm((prev) => ({ ...prev, startAt: e.target.value }))}
                  aria-describedby="agenda-meeting-end"
                  className="mt-1 w-full min-w-0 max-sm:text-base"
                />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Duração
                <CrmSelect
                  value={appointmentForm.duration}
                  onChange={(e) => setAppointmentForm((prev) => ({ ...prev, duration: Number(e.target.value) }))}
                  className="mt-1 w-full max-sm:text-base"
                >
                  {meetingDurations.map((minutes) => <option key={minutes} value={minutes}>{minutes} min</option>)}
                </CrmSelect>
              </label>
            </div>
            <p id="agenda-meeting-end" className="text-xs text-[var(--cliente-text-muted)]">
              {appointmentEnd ? `Termina em ${formatLocalCalendarTime(appointmentEnd, "Sem data", companyTimeZone)}`
                : appointmentForm.startAt ? "Escolha uma data e hora válidas e sem ambiguidade no fuso da empresa."
                : "O horário segue o fuso da empresa."}
            </p>
            {tenantId && <ExternalCalendarAvailability key={tenantId} tenantId={tenantId} start={appointmentStart} end={appointmentEnd} />}

            <label className="block text-sm font-medium">
              Formato
              <CrmSelect
                value={appointmentForm.type}
                onChange={(e) => setAppointmentForm((prev) => ({ ...prev, type: e.target.value }))}
                className="mt-1 w-full max-sm:text-base"
              >
                {typeOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </CrmSelect>
            </label>

            {canAssignAppointment ? (
              <div className="space-y-2">
                <label className="block text-sm font-medium">
                  Responsável
                  <CrmSelect
                    value={ownerId}
                    onChange={(event) => setAppointmentForm((form) => ({ ...form, ownerUserId: event.target.value }))}
                    aria-describedby={ownerUnavailable ? "agenda-owner-unavailable" : "agenda-owner-help"}
                    aria-invalid={ownerUnavailable || undefined}
                    className="mt-1 w-full max-sm:text-base"
                  >
                    <option value={selfOwnerId}>{selfOwner}</option>
                    {ownerOutsideDirectory && (
                      <option value={ownerId} disabled={ownerUnavailable}>
                        {appointmentLead?.ownerId === ownerId && appointmentLead.owner?.trim()
                          ? appointmentLead.owner.trim() : "Responsável da ficha"}
                        {ownerUnavailable ? " · indisponível" : ""}
                      </option>
                    )}
                    {teamOwners.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </CrmSelect>
                </label>
                {ownerUnavailable && (
                  <div id="agenda-owner-unavailable">
                    <CrmNotice tone="orange">O responsável indicado está indisponível. Escolha outra pessoa para salvar.</CrmNotice>
                  </div>
                )}
                <p id="agenda-owner-help" className="text-xs text-[var(--cliente-text-muted)]">
                  {ownerDirectory.status === "loading" ? "Consultando a equipe…"
                    : ownerDirectory.status === "error" ? "A equipe não carregou. Você pode agendar para si ou tentar de novo."
                    : appointmentLead && "O responsável precisa ter acesso à ficha deste cliente."}
                </p>
                {ownerDirectory.status === "error" && (
                  <CrmButton type="button" onClick={ownerDirectory.retry}>Tentar carregar equipe</CrmButton>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-sm font-medium">Responsável</p>
                <p className="text-sm text-[var(--cliente-text-muted)]">{selfOwner}</p>
              </div>
            )}

            <label className="block text-sm font-medium">
              Título da reunião
              <CrmInput
                required
                value={appointmentForm.title}
                onChange={(e) => setAppointmentForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="Ex.: Apresentação comercial"
                maxLength={180}
                className="mt-1 w-full max-sm:text-base"
              />
            </label>

            <details className="rounded-lg border border-[var(--cliente-border)] px-3">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Local, link e notas</summary>
              <div className="space-y-3 pb-3">
                <label className="block text-sm font-medium">
                  Link da videochamada
                  <CrmInput
                    value={appointmentForm.meetingUrl}
                    onChange={(e) => setAppointmentForm((prev) => ({ ...prev, meetingUrl: e.target.value }))}
                    placeholder="https://meet.google.com/..."
                    className="mt-1 w-full max-sm:text-base"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Local
                  <CrmInput
                    value={appointmentForm.location}
                    onChange={(e) => setAppointmentForm((prev) => ({ ...prev, location: e.target.value }))}
                    className="mt-1 w-full max-sm:text-base"
                  />
                </label>
                <label className="block text-sm font-medium">
                  Notas para a reunião
                  <CrmTextarea
                    rows={3}
                    value={appointmentForm.notes}
                    onChange={(e) => setAppointmentForm((prev) => ({ ...prev, notes: e.target.value }))}
                    className="mt-1 w-full max-sm:text-base"
                  />
                </label>
              </div>
            </details>
          </fieldset>
        </form>
      </CustomerProfileDrawer>

      {/* Create Follow-up Task Slide-Over Drawer */}
      <CustomerProfileDrawer
        open={drawerMode === "task"}
        onClose={closeDrawer}
        title="Novo retorno comercial"
        subtitle={sourceChatId ? "O retorno ficará vinculado à conversa de origem." : "Crie um lembrete de acompanhamento vinculado a um cliente."}
        width="md"
      >
        <form onSubmit={(event) => void createTask(event)} className="space-y-3">
          <label className="block text-xs font-medium text-[var(--cliente-text-soft)]">
            Cliente / Negócio *
            <CrmSelect
              required
              value={taskLeadId}
              disabled={Boolean(leadIdFromQuery) || saving}
              onChange={(e) => setTaskForm((prev) => ({ ...prev, leadId: e.target.value }))}
              className="mt-1 w-full"
            >
              <option value="">Selecione um cliente</option>
              {taskLeadId && !taskLead ? <option value={taskLeadId}>{linkedLeadPlaceholder}</option> : null}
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
          {sources.leads === "loading" && leads.length === 0 && (
            <p role="status" className="text-sm text-[var(--cliente-text-muted)]">Carregando clientes…</p>
          )}
          {sources.leads === "unavailable" ? (
            <div role="status" className="space-y-2">
              <p className="text-sm text-[var(--cliente-text-muted)]">Não foi possível atualizar a lista de clientes.</p>
              <CrmButton type="button" disabled={loading} onClick={() => void loadAgenda()}>Tentar carregar clientes</CrmButton>
            </div>
          ) : leadIdFromQuery && sources.leads === "ready" && !leads.some((item) => item.id === leadIdFromQuery) && (
            <p role="status" className="text-sm text-[var(--cliente-text-muted)]">Não conseguimos localizar a oportunidade. Volte ao atendimento para conferir o cliente.</p>
          )}
          <CrmButton
            type="submit"
            tone="primary"
            disabled={saving || !taskLead || !taskForm.title.trim()}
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
  now,
  canOperate,
  hasAssistedMeetings,
  onAppointmentAction,
  onEditAppointmentTime,
  onCancelAppointment,
  onGoogleCalendar,
  onToggleTask,
  onPostponeTask,
  onOpenPostSale,
  canViewInbox,
  canReplyInInbox,
  tenantId,
  recordHref,
  followUpHref,
  appointmentHref,
  appointmentInboxHref,
}: {
  title: string;
  tone: "danger" | "info" | "neutral" | "success";
  items: UnifiedItem[];
  busyId: string | null;
  now: Date;
  canOperate: boolean;
  hasAssistedMeetings: boolean;
  onAppointmentAction: (item: AppointmentItem, nextStatus: "confirmed" | "completed") => Promise<void>;
  onEditAppointmentTime: (item: AppointmentItem) => void;
  onCancelAppointment: (item: AppointmentItem) => void;
  onGoogleCalendar?: (appointmentId: string) => void;
  onToggleTask: (task: FollowUpTask) => Promise<void>;
  onPostponeTask: (task: FollowUpTask) => void;
  canViewInbox: boolean;
  canReplyInInbox: boolean;
  tenantId?: string;
  onOpenPostSale?: (task: FollowUpTask) => Promise<void>;
  recordHref: (page: "inbox" | "crm", leadId: string, task?: FollowUpTask) => string;
  followUpHref: (task: FollowUpTask) => string;
  appointmentHref: (appointment: Pick<AppointmentItem, "id" | "leadId">) => string;
  appointmentInboxHref: (appointment: Pick<AppointmentItem, "id" | "leadId">) => string;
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
            const customerRequest = apt.status === "draft" && apt.requestedByCustomer;
            const customerUpdate = apt.customerRequestUpdate;
            const requestedDay = customerRequest ? formatCustomerAppointmentDay(apt.customerAppointmentDay) : null;
            const requestedTime = customerRequest && apt.customerAppointmentPreference
              ? formatLocalCalendarTime(apt.customerAppointmentPreference.startAt, "", appointmentTimeZone(apt.customerAppointmentPreference.timeZone) ?? undefined)
              : "";
            const customerWithdrawal = apt.status === "canceled" && customerUpdate?.kind === "cancel";
            const badge = customerRequest ? { label: customerUpdate ? "Pedido atualizado" : "Pedido do cliente", tone: "ai" as const }
              : customerWithdrawal ? { label: "Retirado pelo cliente", tone: "neutral" as const }
              : appointmentStatusBadge(apt.status);
            const appointmentTarget = appointmentHref(apt);
            const source = apt.requestedByCustomer && apt.sourceMessageId
              ? conversationSourceHref(apt.sourceChatId, apt.sourceMessageId, apt.sourceMessageGeneration, apt.sourceMessageRevision) : null;
            const update = customerUpdate ? conversationSourceHref(apt.sourceChatId, customerUpdate.messageId,
              customerUpdate.messageGeneration, customerUpdate.messageRevision) : null;
            const noticeKind = appointmentCustomerNoticeKind(apt);
            const canNotify = canReplyInInbox && noticeKind && !apt.confirmedByAi &&
              (noticeKind === "cancellation" || entry.start !== null && entry.start > now.getTime());
            const conversation = tenantId && apt.leadId ? commercialConversationSourceHref(update || source,
              { tenantId, leadId: apt.leadId, returnTo: appointmentTarget }) : null;
            const notifyHref = noticeKind && canNotify ? appointmentNoticeHref(apt, tenantId, appointmentTarget, noticeKind) : null;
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
                      <Link href={appointmentTarget}
                        className="break-words text-[13.5px] font-semibold text-[var(--cliente-text)] hover:underline focus-visible:underline">
                        {apt.title || "Reunião comercial"}
                      </Link>
                      <StateBadge label={badge.label} tone={badge.tone} />
                      {apt.location ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--cliente-text-soft)]">
                          <MapPin className="h-3 w-3" /> {apt.location}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 break-words text-xs text-[var(--cliente-text-soft)] tabular-nums">
                      {requestedTime ? "Horário pedido · " + requestedTime
                        : requestedDay ? "Dia pedido · " + requestedDay + " · horário a combinar"
                          : formatCrmDate(apt.startAt, customerWithdrawal ? "Sem horário reservado" : "Horário a definir")}
                      {entry.end !== undefined && entry.start !== null && entry.end > entry.start ? ` – ${formatCrmDate(apt.endAt)}` : ""}
                      {" · "}
                      {apt.leadName || "Sem cliente"}
                      {apt.leadCompany ? ` (${apt.leadCompany})` : ""}
                      {apt.ownerName ? ` · Resp: ${apt.ownerName}` : ""}
                    </p>
                    {apt.confirmedByAi && <p className="mt-1 text-xs text-[var(--cliente-text-soft)]">Confirmada pela IA</p>}
                    {(customerRequest || customerWithdrawal) && (customerUpdate?.text || apt.notes) ? (
                      <p className="mt-1 max-w-prose break-words text-xs text-[var(--cliente-text)]">{customerUpdate?.text || apt.notes}</p>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:max-w-[58%] sm:justify-end">
                  {apt.meetingUrl ? (
                    <a
                      href={apt.meetingUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      data-v4-solid
                      className="inline-flex min-h-11 items-center gap-1 rounded-[7px] bg-[var(--cliente-primary)] px-2.5 text-xs font-medium text-white hover:bg-[var(--cliente-primary-hover)] sm:min-h-8"
                    >
                      <Video className="h-3.5 w-3.5" /> Entrar <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                  {canViewInbox && apt.leadId ? (
                    <Link
                      href={notifyHref || conversation || appointmentInboxHref(apt)}
                      className="inline-flex min-h-11 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)] sm:min-h-8"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" aria-hidden="true" />
                      {notifyHref ? "Avisar cliente" : apt.confirmedByAi && source ? "Conferir conversa" : update ? "Ver resposta" : source ? "Ver pedido" : "Ver conversas"}
                    </Link>
                  ) : null}
                  {apt.leadId && hasAssistedMeetings && apt.startAt && apt.status !== "canceled" ? (
                    <Link
                      href={`/cliente/painel/reunioes-assistidas?appointmentId=${encodeURIComponent(apt.id)}&leadId=${encodeURIComponent(apt.leadId)}`}
                      className="inline-flex min-h-11 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-ai)] hover:bg-[var(--cliente-surface-hover)] sm:min-h-8"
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
                  {canOperate && onGoogleCalendar && apt.startAt && (canRescheduleAppointment(apt) || apt.status === "canceled") && (
                    <CrmButton type="button" tone="subtle" className="!min-h-11 sm:!min-h-8 !px-2.5 !text-xs"
                      onClick={() => onGoogleCalendar(apt.id)}>Google Calendar</CrmButton>
                  )}
                  {canOperate && apt.status === "scheduled" ? (
                    <CrmButton
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onAppointmentAction(apt, "confirmed")}
                      className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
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
                      className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
                    >
                      {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      Concluir
                    </CrmButton>
                  ) : null}
                  {canOperate && open ? (
                    <CrmButton
                      type="button"
                      tone="subtle"
                      disabled={Boolean(busyId)}
                      onClick={() => onCancelAppointment(apt)}
                      className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
                      aria-label={apt.status === "draft" ? undefined : "Cancelar reunião"}
                    >
                      {apt.status === "draft" ? "Descartar sugestão" : "Cancelar"}
                    </CrmButton>
                  ) : null}
                </div>
              </article>
            );
          }

          const task = entry.raw;
          const isBusy = busyId === `task:${task.id}`;
          const ownerName = task.ownerName?.trim() || (task.ownerUserId ? "Responsável sem nome"
            : task.lead?.owner?.trim() || (task.lead?.ownerId ? "Responsável sem nome" : "Sem responsável"));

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
                    {entry.bucket === "overdue" && tone !== "danger" && <StateBadge label="Atrasado" tone="danger" />}
                    {entry.bucket === "done" && <StateBadge label="Concluído" tone="success" />}
                  </div>
                  <div className="mt-1">
                    <Link href={followUpHref(task)} className="break-words text-[13.5px] font-semibold text-[var(--cliente-text)] hover:underline">
                      {task.title || "Retorno comercial"}
                    </Link>
                  </div>
                  <p className="mt-0.5 break-words text-xs text-[var(--cliente-text-soft)] tabular-nums">
                    {task.lead?.nome || "Cliente"}
                    {task.lead?.empresa ? ` (${task.lead.empresa})` : ""}
                    {` · ${ownerName}`}
                  </p>
                  {task.conversationContext?.latestReplyAt ? (
                    <p role="status" className="mt-1 text-xs font-medium text-[var(--cliente-text)]">
                      Cliente respondeu após o agendamento · {formatCrmDate(task.conversationContext.latestReplyAt)}
                    </p>
                  ) : null}
                  {task.conversationContextUnavailable ? (
                    <p role="status" className="mt-1 text-xs text-[var(--cliente-text-soft)]">Não foi possível verificar as respostas recentes agora.</p>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:max-w-[58%] sm:justify-end">
                {task.shopifyPostSale && onOpenPostSale ? (
                  <CrmButton type="button" tone="secondary" className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
                    disabled={Boolean(busyId)} onClick={() => void onOpenPostSale(task)}>
                    {busyId === `post-sale:${task.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" />}
                    {busyId === `post-sale:${task.id}` ? "Verificando…" : "Abrir conversa"}
                  </CrmButton>
                ) : null}
                {!task.shopifyPostSale && canViewInbox && task.leadId ? (
                  <Link
                    href={recordHref("inbox", task.leadId, task)}
                    className="inline-flex min-h-11 items-center gap-1 rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)] sm:min-h-8"
                  >
                    <MessageSquare className="h-3.5 w-3.5 text-[var(--cliente-whatsapp)]" /> {task.conversationContext ? "Abrir conversa" : "Ver conversas"}
                  </Link>
                ) : null}
                <Link
                  href={recordHref("crm", task.leadId, task)}
                  className="inline-flex min-h-11 items-center rounded-[7px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-2.5 text-xs font-medium text-[var(--cliente-text-muted)] hover:bg-[var(--cliente-surface-hover)] sm:min-h-8"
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
                    className="!min-h-11 sm:!min-h-8 !px-2.5 !py-1 !text-xs"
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
