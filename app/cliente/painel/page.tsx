"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Bot,
  CalendarDays,
  ChevronDown,
  Clock3,
  Sparkles,
  Users,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import {
  ClientContactAvatar,
  ClientTabs,
  PanelCard,
  StateBadge,
  type BadgeTone,
} from "@/app/cliente/painel/components/ui";
import { getPipelineStageLabel, normalizePipelineStageId } from "@/lib/pipeline";
import { crmPipelineDistribution, crmPipelineStageIsActive } from "@/lib/crm-pipeline-view";
import { useTenantPipeline } from "./hooks/use-tenant-pipeline";
import { TenantPipelineNotice } from "./components/tenant-pipeline-notice";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { clientReadinessHref } from "@/lib/client-readiness-navigation";
import { billingDashboardHref } from "@/lib/client-billing-redirect";
import { inboxResponseState } from "@/lib/inbox-response-state";
import { isOpenUnassignedConversation } from "@/lib/commercial-record-access";
import { fetchInboxJson } from "@/lib/inbox-request";
import { agendaDateKey } from "@/lib/agenda-calendar";
import { commercialValueCoverage } from "@/lib/crm-commercial-record";
import HomeToday, { type HomeMetric, type HomePriority } from "./home-today";
import { ConversationChannelBadge } from "./inbox/conversation-channel-badge";
import styles from "./home.module.css";

type LeadItem = {
  id: string;
  nome?: string;
  name?: string;
  stage?: string;
  pipelineStage?: string;
  potentialValue?: number | null;
  value?: number;
  score?: number;
  updatedAt?: unknown;
  createdAt?: unknown;
  timeline?: Array<{
    id?: string;
    title?: string;
    detail?: string;
    createdAt?: unknown;
  }>;
};

type ChatItem = {
  id: string;
  contactName?: string;
  customerName?: string;
  name?: string;
  channel?: string;
  status?: string;
  updatedAt?: unknown;
  lastMessageAt?: unknown;
  lastMessageTime?: unknown;
};

type FollowUpItem = {
  id: string;
  leadId?: string;
  title?: string;
  status?: "pending" | "done";
  dueAt?: unknown;
  overdue?: boolean;
  dueToday?: boolean;
  lead?: {
    nome?: string;
    pipelineStage?: string;
  } | null;
};

type FollowUpsResponse = {
  summary?: {
    overdue?: number;
    dueToday?: number;
    pending?: number;
    proposal?: number;
  };
  items?: FollowUpItem[];
};

type AppointmentItem = {
  id: string;
  leadId?: string | null;
  leadName?: string | null;
  title?: string;
  type?: string;
  status?: string;
  startAt?: string;
  ownerName?: string | null;
};

type AttributionGroup = {
  key: string;
  label: string;
  source?: string | null;
  lastTouchLeads?: number;
  firstTouchLeads?: number;
  wonLeads?: number;
  meetings?: number;
  spend?: number;
  campaignCount?: number | null;
};

type MetricsSummaryPayload = {
  scope?: "team" | "own";
  metrics?: {
    conversionRate?: number;
    avgFirstResponseMinutes?: number;
    cpl?: number;
    conversations?: number;
    handoffChats?: number;
    wonLeads?: number;
    qualifiedLeads?: number;
    meetings?: number;
    totalLeads?: number;
    paidRevenue?: number;
  };
  traffic?: {
    spend?: number;
    leads?: number;
    cpl?: number;
  };
  operations?: {
    teamPerformance?: Array<{
      ownerId: string;
      ownerName: string;
      activeChats: number;
      overdueChats: number;
      awaitingReplyChats: number;
      wonLeads: number;
      totalLeads: number;
      avgFirstResponseMinutes: number;
      responseSamples: number;
    }>;
    activeChats?: number;
    overdueChats?: number;
    unassignedChats?: number;
    awaitingReply?: number;
  };
  ai?: {
    responded?: number;
    handoff?: number;
  };
  commercialAttribution?: {
    byCampaign?: AttributionGroup[];
  };
};

type AutomationSummaryPayload = {
  summary?: {
    activeAutomations?: number;
    kbDocs?: number;
    finance?: {
      dueSoonCount?: number;
      dueSoonTotal?: number;
    };
  };
};

type ReadinessPayload = {
  setup?: { status: "not_started" | "in_progress" | "ready" };
  activation?: { status: "approved" | "ready_to_activate" | "blocked" };
  summary?: {
    pilotReady?: boolean;
    readinessScore?: number;
    configuredMessagingChannels?: number;
  };
  blockers?: Array<{
    id: string;
    description: string;
    tone: BadgeTone;
  }>;
};

type ProactiveRecommendationItem = {
  id: string;
  leadId?: string;
  kind?:
    | "human_takeover"
    | "overdue_commitment"
    | "appointment_risk"
    | "proposal_followup"
    | "hot_lead_recovery"
    | "retention_recovery";
  status?: string;
};

type ProactiveResponse = {
  items?: ProactiveRecommendationItem[];
};


function num(value: unknown) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function brl(value: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value || 0);
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === "number" || typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === "object" && value && "_seconds" in value) {
    return new Date(Number((value as { _seconds: number })._seconds) * 1000);
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

function formatDateTime(value?: string | null) {
  const date = toDate(value);
  if (!date) return "Sem horário";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatClock(value: number) {
  return new Date(value).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function relativeTime(value: unknown) {
  const date = toDate(value);
  if (!date) return "sem data";
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.max(0, Math.round(diffMs / 60000));
  if (minutes < 60) return `${minutes || 1}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function leadName(lead: LeadItem) {
  return lead.nome || lead.name || "Cliente sem nome";
}

function leadValue(lead: LeadItem) {
  return lead.potentialValue === undefined ? lead.value : lead.potentialValue;
}

function chatName(chat: ChatItem) {
  return chat.contactName || chat.customerName || chat.name || "Contato sem nome";
}

function normalizeStage(stage?: string) {
  return normalizePipelineStageId(stage || "captado");
}

function lastLeadActivity(lead: LeadItem) {
  const timelineDates = (lead.timeline || [])
    .map((item) => toDate(item.createdAt))
    .filter(Boolean) as Date[];
  const directDates = [toDate(lead.updatedAt), toDate(lead.createdAt)].filter(Boolean) as Date[];
  return [...timelineDates, ...directDates].sort((a, b) => b.getTime() - a.getTime())[0] || null;
}

export default function ClientePainelOverviewPage() {
  const { tenant } = useClienteTenant();
  const scope = JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole]);
  return <CommercialOverview key={scope} />;
}

function CommercialOverview() {
  const searchParams = useSearchParams();
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canViewTeam =
    hasCapability("view_team_records") ||
    hasCapability("manage_users") ||
    hasCapability("manage_settings");
  const canConfigure = hasCapability("manage_settings");
  const canConfigureChannels = canConfigure && hasCapability("manage_channels");
  const canEditLeads = hasCapability("edit_leads");
  const canAskCyprian = hasModule("ai") && hasCapability("manage_ai");
  const tenantId = tenant?.tenantId;
  const showInbox = hasModule("inbox");
  const showCrm = hasModule("crm");
  const pipeline = useTenantPipeline(tenantId, tenant?.userId, showCrm);
  const showMarketing = hasModule("marketing");
  const showAi = hasModule("ai");
  const canViewSuggestions = showAi && showCrm && canEditLeads;

  const welcome = searchParams.get("welcome") === "1";
  const trial = tenant?.billingStatus === "trial";
  const [loadedSections, setLoadedSections] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [unavailableSections, setUnavailableSections] = useState<string[]>([]);
  const [workTab, setWorkTab] = useState<string>("conversas");

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [hasMoreLeads, setHasMoreLeads] = useState(false);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [hasMoreChats, setHasMoreChats] = useState(false);
  const [followUps, setFollowUps] = useState<FollowUpsResponse>({});
  const [appointments, setAppointments] = useState<AppointmentItem[]>([]);
  const [metricsSummary, setMetricsSummary] = useState<MetricsSummaryPayload>({});
  const [automationSummary, setAutomationSummary] = useState<AutomationSummaryPayload>({});
  const [readiness, setReadiness] = useState<ReadinessPayload>({});
  const [proactive, setProactive] = useState<ProactiveResponse>({});
  const [snapshotAt, setSnapshotAt] = useState<number>(() => Date.now());
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [hasMetrics, setHasMetrics] = useState(false);
  const overviewRequest = useRef<AbortController | null>(null);

  const loadOverview = useCallback(async () => {
    if (!tenantId || overviewRequest.current) return;
    const request = new AbortController();
    overviewRequest.current = request;
    const { signal } = request;
    const base = `/api/tenant/${encodeURIComponent(tenantId)}`;
    setRefreshing(true);
    setSnapshotAt(Date.now());
    let secondaryTimer: number | undefined;

    async function loadSection<T>(name: string, path: string, apply: (payload: T) => void, required = true, clearOnAccessDenied?: () => void) {
      let available = false;
      try {
        const { response, payload } = await fetchInboxJson<T>(deadline => authedFetch(
          `${base}/${path}`, { signal: AbortSignal.any([signal, deadline]) }), 20_000);
        if (signal.aborted) return;
        if (response.ok) {
          apply(payload);
          if (required) {
            setLastUpdated(Date.now());
            setLoadedSections(current => current.includes(name) ? current : [...current, name]);
          }
          available = true;
        } else if (response.status === 401 || response.status === 403) {
          clearOnAccessDenied?.();
        }
      } catch {
        // Retain the most recent successful snapshot when the connection drops.
      }
      if (required && !signal.aborted) {
        setUnavailableSections(current => available ? current.filter(section => section !== name)
          : current.includes(name) ? current : [...current, name]);
      }
    }

    const primary: Promise<void>[] = [];
    if (showInbox) primary.push(loadSection<{ items?: ChatItem[]; hasMore?: boolean }>("Conversas", "chats?view=compact&limit=100", payload => {
      setChats(payload.items || []);
      setHasMoreChats(payload.hasMore === true);
    }));
    if (showCrm) {
      primary.push(loadSection<FollowUpsResponse>("Retornos", "follow-ups?view=agenda", setFollowUps));
      primary.push(loadSection<{ items?: AppointmentItem[] }>("Agenda", "appointments", payload => setAppointments(payload.items || [])));
      primary.push(loadSection<{ items?: LeadItem[]; pagination?: { hasMore?: boolean } }>("Clientes", "leads?view=compact", payload => {
        setLeads(payload.items || []);
        setHasMoreLeads(payload.pagination?.hasMore === true);
      }));
    }

    const startReadiness = () => loadSection<ReadinessPayload>("Configuração", "readiness", setReadiness, true, () => setReadiness({}));
    const earlyReadiness = canConfigure && (welcome || trial) ? startReadiness() : null;
    const primaryReady = Promise.all(primary);
    try {
      await Promise.race([
        primaryReady,
        new Promise<void>(resolve => { secondaryTimer = window.setTimeout(resolve, 2_500); }),
      ]);
      if (signal.aborted) return;
      window.clearTimeout(secondaryTimer);
      const secondary: Promise<void>[] = [];
      if (showCrm) secondary.push(loadSection<MetricsSummaryPayload>("Indicadores", "metrics-summary", payload => {
        setMetricsSummary(payload);
        setHasMetrics(true);
      }));
      if (canViewSuggestions) secondary.push(loadSection<ProactiveResponse>("Sugestões da IA", "ai-proactive", setProactive));
      if (canConfigure) {
        secondary.push(loadSection<AutomationSummaryPayload>("Automações", "automation-summary", setAutomationSummary, showInbox));
        secondary.push(earlyReadiness ?? startReadiness());
      }
      await Promise.all([primaryReady, ...secondary]);
    } finally {
      window.clearTimeout(secondaryTimer);
      if (overviewRequest.current === request) overviewRequest.current = null;
      if (!signal.aborted) setRefreshing(false);
    }
  }, [tenantId, showInbox, showCrm, canConfigure, canViewSuggestions, welcome, trial]);

  useAdaptivePolling({
    enabled: Boolean(tenantId),
    onTick: () => void loadOverview(),
    fastIntervalMs: 90000,
    slowIntervalMs: 300000,
    runOnMount: false,
    source: "cliente-overview-growth",
  });

  useEffect(() => {
    if (!tenantId) return;
    void loadOverview();
    return () => {
      overviewRequest.current?.abort();
      overviewRequest.current = null;
    };
  }, [loadOverview, tenantId]);

  const metrics = metricsSummary.metrics || {};
  const traffic = metricsSummary.traffic || {};
  const operations = metricsSummary.operations || {};
  const aiMetrics = metricsSummary.ai || {};
  const automation = automationSummary.summary || {};
  const followUpSummary = followUps.summary || {};
  const campaigns = metricsSummary.commercialAttribution?.byCampaign || [];
  const workspaceName = tenant?.tenantName || tenant?.clientName || "Operação comercial";

  const activeOpportunities = useMemo(
    () => pipeline.ready ? leads.filter(lead => crmPipelineStageIsActive(normalizeStage(lead.pipelineStage || lead.stage), pipeline.stages) === true) : [],
    [leads, pipeline.ready, pipeline.stages]
  );
  const outsideStageCount = pipeline.ready ? leads.filter(lead => crmPipelineStageIsActive(normalizeStage(lead.pipelineStage || lead.stage), pipeline.stages) === null).length : 0;
  const activeLeads = activeOpportunities.length;
  const { totalValue: openPipelineValue, knownValueCount, unknownValueCount } = useMemo(
    () => commercialValueCoverage(activeOpportunities.map(lead => ({ potentialValue: leadValue(lead) }))),
    [activeOpportunities]
  );

  const staleOpportunities = useMemo(() => {
    const sevenDaysAgo = snapshotAt - 7 * 24 * 60 * 60 * 1000;
    return activeOpportunities
      .filter((lead) => {
        const lastActivity = lastLeadActivity(lead);
        return lastActivity && lastActivity.getTime() < sevenDaysAgo;
      });
  }, [activeOpportunities, snapshotAt]);

  const upcomingAppointments = useMemo(
    () =>
      appointments
        .filter((item) => {
          const date = toDate(item.startAt);
          return date ? date.getTime() >= snapshotAt - 2 * 60 * 60 * 1000 : true;
        })
        .sort((a, b) => num(toDate(a.startAt)?.getTime()) - num(toDate(b.startAt)?.getTime()))
        .slice(0, 6),
    [appointments, snapshotAt]
  );

  const pendingTasks = useMemo(
    () =>
      (followUps.items || [])
        .filter((item) => item.status !== "done")
        .sort((a, b) => num(toDate(a.dueAt)?.getTime()) - num(toDate(b.dueAt)?.getTime()))
        .slice(0, 6),
    [followUps.items]
  );

  const recentChats = useMemo(
    () =>
      chats
        .slice()
        .sort(
          (a, b) =>
            num(toDate(b.lastMessageTime || b.lastMessageAt || b.updatedAt)?.getTime()) -
            num(toDate(a.lastMessageTime || a.lastMessageAt || a.updatedAt)?.getTime())
        )
        .slice(0, 6),
    [chats]
  );

  const topOpportunities = useMemo(
    () =>
      activeOpportunities.slice()
        .sort((a, b) => num(leadValue(b)) - num(leadValue(a)) || num(b.score) - num(a.score))
        .slice(0, 6),
    [activeOpportunities]
  );

  const spend = num(traffic.spend);
  const paidRevenue = num(metrics.paidRevenue);
  const activeChats =
    operations.activeChats == null
      ? chats.filter(
          (chat) => !["closed", "resolved", "archived"].includes(String(chat.status || "").toLowerCase())
        ).length
      : num(operations.activeChats);
  const sample = chats.reduce((counts, chat) => {
    const { state } = inboxResponseState(chat, snapshotAt);
    if (state === "late") counts.overdue++;
    if (state === "late" || state === "waiting") counts.awaiting++;
    if (isOpenUnassignedConversation(chat)) counts.unassigned++;
    return counts;
  }, { overdue: 0, awaiting: 0, unassigned: 0 });
  const hasQueueTotals = operations.awaitingReply != null && !unavailableSections.includes("Indicadores");
  const awaitingReply = hasQueueTotals ? num(operations.awaitingReply) : sample.awaiting;
  const overdueChats = hasQueueTotals ? num(operations.overdueChats) : sample.overdue;
  const unassignedChats = hasQueueTotals ? num(operations.unassignedChats) : sample.unassigned;
  const partialQueue = showInbox && !hasQueueTotals && hasMoreChats;
  const aiResponded = num(aiMetrics.responded);
  const followUpOverdue = num(followUpSummary.overdue);
  const now = new Date(snapshotAt);
  const todayKey = agendaDateKey(now);
  const followUpToday = (followUps.items || []).filter(task => {
    const due = toDate(task.dueAt);
    return task.status !== "done" && due !== null && agendaDateKey(due) === todayKey;
  }).length;
  const readinessScore = num(readiness.summary?.readinessScore);
  const pilotReady = readiness.summary?.pilotReady === true;
  const implantationApproved = pilotReady && readiness.activation?.status === "approved";
  const setupInProgress = readiness.setup?.status === "in_progress";
  const startSetup = readiness.setup?.status === "not_started" && (welcome || (trial && readiness.summary?.pilotReady === false));
  const teamPerformance = operations.teamPerformance || [];

  const funnelStages = useMemo(() => {
    const list = crmPipelineDistribution(leads.map(lead => ({ stage: normalizeStage(lead.pipelineStage || lead.stage), value: leadValue(lead) ?? null })), pipeline.stages);
    const maxCount = Math.max(1, ...list.map((item) => item.count));
    return list.map((item) => ({ ...item, ratio: Math.round((item.count / maxCount) * 100) }));
  }, [leads, pipeline.stages]);

  const priorityActions: HomePriority[] = (() => {
    const items: HomePriority[] = [];

    for (const recommendation of (proactive.items || [])
      .filter((item) => ["suggested", "accepted"].includes(String(item.status || "")))
      .slice(0, 3)) {
      const lead = leads.find((item) => item.id === recommendation.leadId);
      const contact = lead ? leadName(lead) : "cliente";
      const copy =
        recommendation.kind === "human_takeover"
          ? {
              title: `Assumir conversa de ${contact}`,
              detail: "A IA solicitou atendimento humano nesta negociação.",
              badge: "Escalada IA",
              tone: "danger" as BadgeTone,
            }
          : recommendation.kind === "overdue_commitment"
            ? {
                title: `Cumprir retorno com ${contact}`,
                detail: "Compromisso combinado passou do horário previsto.",
                badge: "Vencido",
                tone: "danger" as BadgeTone,
              }
            : recommendation.kind === "appointment_risk"
              ? {
                  title: `Confirmar reunião com ${contact}`,
                  detail: "Horário próximo ainda sem confirmação.",
                  badge: "Agenda",
                  tone: "warning" as BadgeTone,
                }
              : recommendation.kind === "proposal_followup"
                ? {
                    title: `Cobrar posição da proposta de ${contact}`,
                    detail: "Proposta aberta sem resposta recente.",
                    badge: "Proposta",
                    tone: "ai" as BadgeTone,
                  }
                : {
                    title: `Retomar contato com ${contact}`,
                    detail: "Sinal de compra identificado sem avanço recente.",
                    badge: "Oportunidade",
                    tone: "ai" as BadgeTone,
                  };
      items.push({
        id: `proactive-${recommendation.id}`,
        ...copy,
        href: recommendation.leadId
          ? `/cliente/painel/crm?leadId=${encodeURIComponent(recommendation.leadId)}`
          : "/cliente/painel/crm",
      });
    }

    if (overdueChats > 0) {
      items.push({
        id: "sla",
        title: partialQueue ? "Conversas com resposta atrasada"
          : overdueChats === 1 ? "1 conversa com resposta atrasada" : `${overdueChats} conversas com resposta atrasada`,
        href: "/cliente/painel/inbox?queue=sla_breached&useSavedFilters=0",
        tone: "danger",
      });
    }

    if (awaitingReply > 0 && overdueChats === 0) {
      items.push({
        id: "waiting",
        title: partialQueue ? "Conversas aguardando resposta"
          : awaitingReply === 1 ? "1 conversa aguardando resposta" : `${awaitingReply} conversas aguardando resposta`,
        href: "/cliente/painel/inbox?queue=awaiting_reply&useSavedFilters=0",
        tone: "warning",
      });
    }

    if (canViewTeam && unassignedChats > 0) {
      items.push({
        id: "unassigned",
        title: partialQueue ? "Conversas sem responsável"
          : unassignedChats === 1 ? "1 conversa sem responsável" : `${unassignedChats} conversas sem responsável`,
        href: "/cliente/painel/inbox?queue=unassigned&useSavedFilters=0",
        tone: "warning",
      });
    }

    if (followUpOverdue > 0) {
      const singleOverdue = followUpOverdue === 1 ? followUps.items?.find(task => task.overdue && task.status !== "done") : undefined;
      items.push({
        id: "followups",
        title: followUpOverdue === 1 ? "1 retorno atrasado" : `${followUpOverdue} retornos atrasados`,
        detail: singleOverdue?.title,
        href: singleOverdue
          ? commercialHref("agenda", { leadId: singleOverdue.leadId, taskId: singleOverdue.id, view: "returns" })
          : commercialHref("agenda", { view: "overdue", calendar: "list" }),
        tone: "warning",
      });
    }

    if (staleOpportunities.length > 0) {
      const singleStale = staleOpportunities.length === 1 ? staleOpportunities[0] : undefined;
      items.push({
        id: "stale",
        title: staleOpportunities.length === 1 ? "1 negócio sem avanço há uma semana" : `${staleOpportunities.length} negócios sem avanço há uma semana`,
        detail: singleStale ? leadName(singleStale) : "Revise as próximas ações no funil.",
        href: singleStale ? commercialHref("crm", { tenantId, leadId: singleStale.id, view: "pipeline" }) : "/cliente/painel/crm?view=pipeline",
        tone: "info",
      });
    }

    const firstBlocker = readiness.blockers?.[0];
    const channelBlocker = readiness.blockers?.find(item => item.id === "channel_connected");
    if (canConfigure && (setupInProgress || startSetup)) {
      items.push({
        id: "setup",
        title: setupInProgress ? "Preparação da empresa em andamento" : "Prepare sua empresa para atender",
        detail: setupInProgress ? "Retome as respostas salvas para revisar o plano." : "Informe o que sua empresa vende para preparar a operação.",
        action: setupInProgress ? "Continuar preparação" : "Preparar minha empresa",
        href: "/cliente/painel/onboarding",
        tone: "info",
      });
    } else if (showInbox && canConfigureChannels && tenantId && channelBlocker) {
      const isConfigured = num(readiness.summary?.configuredMessagingChannels) > 0;
      items.push({
        id: "channel",
        title: isConfigured ? "Canal de atendimento precisa de atenção" : "Falta conectar um canal de atendimento",
        detail: channelBlocker.description,
        action: isConfigured ? "Ver o que falta" : "Ver como conectar",
        href: clientReadinessHref(tenantId, channelBlocker.id),
        tone: channelBlocker.tone,
      });
    } else if (canConfigure && tenantId && readiness.summary && !implantationApproved && (welcome || trial)) {
      items.push({
        id: "setup",
        title: pilotReady ? "Preparação pronta para verificação" : "Confira as pendências da implantação",
        action: pilotReady ? "Verificar implantação" : "Ver implantação",
        href: clientReadinessHref(tenantId, pilotReady ? undefined : firstBlocker?.id),
        tone: pilotReady ? "info" : "warning",
      });
    }

    const order = ["sla", "followups", "waiting", "unassigned", "setup", "channel", "stale"];
    const rank = (item: HomePriority) => order.includes(item.id) ? order.indexOf(item.id) : order.length;
    return items.sort((left, right) => rank(left) - rank(right));
  })();

  const opportunityCount = pipeline.ready ? `${activeLeads} ${activeLeads === 1 ? "oportunidade ativa" : "oportunidades ativas"}` : "Funil ainda não confirmado";
  const pipelineValue = !pipeline.ready ? "—" : knownValueCount > 0 || activeLeads === 0 ? brl(openPipelineValue) : "Não informado";
  const outsideStageNote = outsideStageCount ? `${outsideStageCount} com etapa para revisar` : "";
  const metricsScope = canViewTeam && metricsSummary.scope !== "own" ? "team" : "own";
  const statItems: HomeMetric[] = metricsScope === "team"
    ? [
        {
          label: "Cobranças pagas",
          value: brl(paidRevenue),
          detail: "Lançadas nos últimos 30 dias",
          href: "/cliente/painel/comercial",
        },
        {
          label: "Em negociação",
          value: pipelineValue,
          detail: [hasMoreLeads ? `${opportunityCount} na amostra` : opportunityCount, unknownValueCount > 0 ? `${unknownValueCount} sem valor` : "", outsideStageNote].filter(Boolean).join(" · "),
          href: "/cliente/painel/crm?view=pipeline",
        },
        {
          label: "Conversas ativas",
          value: String(activeChats),
          href: "/cliente/painel/inbox",
        },
      ]
    : [
        {
          label: "Minha carteira ativa",
          value: pipeline.ready ? String(activeLeads) : "—",
          detail: !pipeline.ready ? "Aguardando a consulta do funil" : [hasMoreLeads ? `${pipelineValue} nos clientes carregados` : knownValueCount > 0 ? `${pipelineValue} em aberto` : `${staleOpportunities.length} sem avanço há uma semana`, outsideStageNote].filter(Boolean).join(" · "),
          href: "/cliente/painel/crm",
        },
        {
          label: "Retornos de hoje",
          value: String(followUpToday),
          href: "/cliente/painel/agenda",
          detailsHref: `/cliente/painel/agenda?view=returns&calendar=day&date=${todayKey}`,
        },
      ];

  const visit = (href: string) => billingDashboardHref(href, tenantId);
  const visiblePriorities = priorityActions.filter(item => {
    if (["sla", "waiting", "unassigned"].includes(item.id)) return showInbox;
    if (item.id === "setup" || item.id === "channel") return true;
    if (item.id.startsWith("proactive-")) return canViewSuggestions;
    return showCrm;
  }).map(item => ({ ...item, href: visit(item.href) }));
  const sectionPending = (section: string) => !loadedSections.includes(section) && !unavailableSections.includes(section);
  const prioritySources = [
    ...(showInbox ? ["Conversas", ...(showCrm ? ["Indicadores"] : [])] : []),
    ...(showCrm ? ["Clientes", "Retornos"] : []),
    ...(canConfigure ? ["Configuração"] : []),
    ...(canViewSuggestions ? ["Sugestões da IA"] : []),
  ];
  const prioritiesPending = prioritySources.some(sectionPending);
  const prioritiesUnavailable = partialQueue || prioritySources.some(section => unavailableSections.includes(section));
  const prioritiesAvailable = prioritySources.some(section => loadedSections.includes(section) && !unavailableSections.includes(section));
  const agendaPending = showCrm && sectionPending("Agenda");
  const activityPending = (showInbox && sectionPending("Conversas")) ||
    (showCrm && ["Clientes", "Agenda", "Retornos"].some(sectionPending));
  const datedMeetings = appointments.flatMap(appointment => {
    const start = toDate(appointment.startAt);
    if (!start || ["draft", "completed", "canceled", "cancelled", "no_show"].includes(appointment.status || "")) return [];
    return [{ appointment, start }];
  });
  const upcomingMeetings = datedMeetings.filter(({ start }) => start.getTime() >= snapshotAt)
    .sort((left, right) => left.start.getTime() - right.start.getTime());
  const scheduledToday = upcomingMeetings.filter(({ start }) => agendaDateKey(start) === todayKey).length;
  const meetings = upcomingMeetings
    .slice(0, 3)
    .map(({ appointment, start }) => {
      const date = agendaDateKey(start) === todayKey ? "Hoje" : start.toLocaleDateString("pt-BR", { weekday: "short", day: "numeric", month: "short" });
      return {
        id: appointment.id,
        title: appointment.title || appointment.leadName || "Compromisso",
        detail: appointment.leadName && appointment.leadName !== appointment.title ? `${date} · ${appointment.leadName}` : date,
        time: formatClock(start.getTime()),
        href: commercialHref("agenda", { tenantId, appointmentId: appointment.id, leadId: appointment.leadId }),
      };
    });
  const visibleStats = statItems.filter(item => {
    if (item.href?.includes("/inbox")) return showInbox;
    if (item.href?.includes("/crm") || item.href?.includes("/agenda")) return showCrm;
    return showCrm && (hasCapability("manage_commercial") || hasCapability("view_metrics"));
  }).map(item => {
    const source = item.label === "Em negociação" || item.label === "Minha carteira ativa" ? "Clientes"
      : item.label === "Retornos de hoje" ? "Retornos"
        : item.label === "Conversas ativas" && operations.activeChats == null ? "Conversas" : "Indicadores";
    if (unavailableSections.includes(source)) return { ...item, detailsHref: undefined, value: "—", detail: "Atualização indisponível" };
    if (sectionPending(source) || (source === "Indicadores" && !hasMetrics)) return { ...item, detailsHref: undefined, value: "—", detail: "Buscando dados" };
    return item.detailsHref ? { ...item, detailsHref: visit(item.detailsHref) } : item;
  });

  const workTabs = [
    ...(showInbox ? [{ value: "conversas", label: `Conversas (${recentChats.length})` }] : []),
    ...(showCrm ? [{ value: "negocios", label: `Negócios (${topOpportunities.length})` },
      { value: "agenda", label: `Agenda e retornos (${upcomingAppointments.length + pendingTasks.length})` }] : []),
  ];
  const activeWorkTab = workTabs.some(tab => tab.value === workTab) ? workTab : workTabs[0]?.value;
  const manageAssistant = showAi && hasCapability("manage_ai");
  const showOperationsDetail = canViewTeam && (teamPerformance.length > 0 || showMarketing || manageAssistant || canConfigure);

  return (
    <div className={styles.home}>
      {showCrm && pipeline.error ? <TenantPipelineNotice loading={pipeline.loading} error={pipeline.error} onReload={pipeline.refresh} /> : null}
      <HomeToday
        workspaceName={workspaceName}
        canViewTeam={canViewTeam}
        metricsScope={metricsScope}
        today={now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}
        lastUpdated={lastUpdated === null ? null : formatClock(lastUpdated)}
        refreshing={refreshing}
        unavailableSections={unavailableSections}
        onRefresh={() => void loadOverview()}
        inboxHref={showInbox ? visit("/cliente/painel/inbox") : undefined}
        clientsHref={showCrm ? visit("/cliente/painel/crm") : undefined}
        agendaHref={showCrm ? visit("/cliente/painel/agenda") : undefined}
        createActivityHref={showCrm && canEditLeads ? commercialHref("agenda", { tenantId, create: "appointment" }) : undefined}
        priorities={visiblePriorities}
        prioritiesPending={prioritiesPending}
        prioritiesAvailability={prioritiesUnavailable ? (prioritiesAvailable ? "partial" : "unavailable") : "available"}
        agendaPending={agendaPending}
        meetings={meetings}
        scheduledToday={scheduledToday}
        metrics={visibleStats}
      />
      {canAskCyprian && (
        <Link href={visit("/cliente/painel/perguntar-cyprian")} className="inline-flex min-h-11 items-center gap-2 self-start justify-self-start rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 text-sm font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]">
          <Sparkles size={16} aria-hidden="true" className="text-[var(--cliente-ai)]" /> Perguntar à Cyprian
        </Link>
      )}
      {!activityPending && (activeWorkTab || showOperationsDetail) ? <details className="group min-w-0 rounded-xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-1.5 sm:px-4">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-1 text-sm font-semibold text-[var(--cliente-text)]">
          <ChevronDown className="shrink-0 group-open:rotate-180" size={15} aria-hidden="true" />
          Atividade recente e detalhes da operação
        </summary>
      {/* Main 2-Column Linear Workspace */}
      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        {/* Left Column: Action Queue + Live Workspaces + Team Table */}
        <div className="min-w-0 space-y-4">
          {activeWorkTab && <PanelCard className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2">
              <ClientTabs
                value={activeWorkTab || ""}
                onChange={setWorkTab}
                items={workTabs}
              />

              <Link
                href={visit(
                  activeWorkTab === "conversas"
                    ? "/cliente/painel/inbox"
                    : activeWorkTab === "negocios"
                      ? "/cliente/painel/crm"
                      : "/cliente/painel/agenda"
                )}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir seção <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            {activeWorkTab === "conversas" ? (
              recentChats.length ? (
                <div className="divide-y divide-[var(--cliente-border-subtle)]">
                  {recentChats.map((chat) => (
                    <Link
                      key={chat.id}
                      href={visit(`/cliente/painel/inbox?chatId=${encodeURIComponent(chat.id)}`)}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ClientContactAvatar name={chatName(chat)} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">{chatName(chat)}</p>
                          {chat.channel && <ConversationChannelBadge channel={chat.channel} />}
                        </div>
                      </div>
                      <span className="shrink-0 text-right text-[11.5px] text-[var(--cliente-text-soft)] tabular-nums">
                        {relativeTime(chat.lastMessageTime || chat.lastMessageAt || chat.updatedAt)}
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <EmptyListRow label="Nenhuma conversa recente registrada." />
              )
            ) : null}

            {activeWorkTab === "negocios" ? (
              topOpportunities.length ? (
                <div className="divide-y divide-[var(--cliente-border-subtle)]">
                  {topOpportunities.map((lead) => {
                    const stage = normalizeStage(lead.pipelineStage || lead.stage);
                    return (
                      <Link
                        key={lead.id}
                        href={commercialHref("crm", { tenantId, leadId: lead.id })}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClientContactAvatar name={leadName(lead)} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                              {leadName(lead)}
                            </p>
                            <p className="truncate text-[11.5px] text-[var(--cliente-text-soft)]">
                              {getPipelineStageLabel(stage, pipeline.stages)} · atualizado há {relativeTime(lastLeadActivity(lead))}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {leadValue(lead) != null ? (
                            <span className="text-[12.5px] font-semibold text-[var(--cliente-text)] tabular-nums">
                              {brl(num(leadValue(lead)))}
                            </span>
                          ) : null}
                          {num(lead.score) > 0 ? (
                            <StateBadge label={`${num(lead.score)} pts`} tone="info" />
                          ) : null}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              ) : (
                <EmptyListRow label="Nenhuma oportunidade ativa no momento." />
              )
            ) : null}

            {activeWorkTab === "agenda" ? (
              upcomingAppointments.length || pendingTasks.length ? (
                <div className="divide-y divide-[var(--cliente-border-subtle)]">
                  {upcomingAppointments.slice(0, 3).map((appointment) => (
                    <Link
                      key={`apt-${appointment.id}`}
                      href={commercialHref("agenda", { tenantId, appointmentId: appointment.id, leadId: appointment.leadId })}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <CalendarDays className="h-4 w-4 shrink-0 text-[var(--cliente-primary)]" />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                            {appointment.title || appointment.leadName || "Compromisso"}
                          </p>
                          <p className="truncate text-[11.5px] text-[var(--cliente-text-soft)]">
                            {formatDateTime(appointment.startAt)}
                            {appointment.ownerName ? ` · ${appointment.ownerName}` : ""}
                          </p>
                        </div>
                      </div>
                      <StateBadge label="Reunião" tone="info" />
                    </Link>
                  ))}

                  {pendingTasks.slice(0, 4).map((task) => (
                    <Link
                      key={`task-${task.id}`}
                      href={commercialHref("agenda", { tenantId, leadId: task.leadId, taskId: task.id, view: "returns" })}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Clock3
                          className={`h-4 w-4 shrink-0 ${
                            task.overdue ? "text-[var(--cliente-danger)]" : "text-[var(--cliente-warning)]"
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                            {task.title || "Retorno comercial"}
                          </p>
                          <p className="truncate text-[11.5px] text-[var(--cliente-text-soft)]">
                            {task.lead?.nome || "Contato"} · {formatDateTime(toDate(task.dueAt)?.toISOString())}
                          </p>
                        </div>
                      </div>
                      <StateBadge
                        label={task.overdue ? "Atrasado" : task.dueToday ? "Hoje" : "Pendente"}
                        tone={task.overdue ? "danger" : task.dueToday ? "warning" : "neutral"}
                      />
                    </Link>
                  ))}
                </div>
              ) : (
                <EmptyListRow label="Nenhum compromisso ou retorno pendente." />
              )
            ) : null}
          </PanelCard>}

          {/* Team Workload & Conversion Table (Managers / Admins) */}
          {canViewTeam && teamPerformance.length > 0 ? (
            <PanelCard className="overflow-hidden">
              <div className="flex items-center justify-between gap-3 border-b border-[var(--cliente-border)] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[var(--cliente-text-soft)]" />
                  <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                    Carga e conversão da equipe · 30d
                  </h2>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  {showInbox && unassignedChats > 0 ? (
                    <Link
                      href={visit("/cliente/painel/inbox?queue=unassigned")}
                      className="font-medium text-[var(--cliente-warning)] hover:underline"
                    >
                      {unassignedChats} sem dono
                    </Link>
                  ) : null}
                  <Link
                    href={visit("/cliente/painel/metricas")}
                    className="font-medium text-[var(--cliente-primary)] hover:underline"
                  >
                    Relatório →
                  </Link>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--cliente-border)] bg-[var(--cliente-surface-muted)]/60 text-[11px] font-medium text-[var(--cliente-text-soft)]">
                      <th className="px-4 py-2">Responsável</th>
                      <th className="px-3 py-2 text-right">Vendas</th>
                      <th className="px-3 py-2 text-right">Leads</th>
                      <th className="px-3 py-2 text-right">Chats ativos</th>
                      <th className="px-3 py-2 text-right">Aguardando</th>
                      <th className="px-3 py-2 text-right">Fora SLA</th>
                      <th className="px-4 py-2 text-right">1ª resposta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--cliente-border-subtle)]">
                    {[...teamPerformance]
                      .sort((a, b) => b.wonLeads - a.wonLeads || b.overdueChats - a.overdueChats)
                      .map((person) => (
                        <tr key={person.ownerId} className="hover:bg-[var(--cliente-surface-hover)]">
                          <td className="px-4 py-2.5 font-medium text-[var(--cliente-text)]">
                            {person.ownerName}
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-[var(--cliente-success)] tabular-nums">
                            {person.wonLeads}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--cliente-text-muted)] tabular-nums">
                            {person.totalLeads}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--cliente-text-muted)] tabular-nums">
                            {person.activeChats}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--cliente-text-muted)] tabular-nums">
                            {person.awaitingReplyChats}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {person.overdueChats > 0 ? (
                              <StateBadge label={String(person.overdueChats)} tone="danger" />
                            ) : (
                              <span className="text-[var(--cliente-text-soft)]">0</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right text-[var(--cliente-text-soft)] tabular-nums">
                            {person.responseSamples
                              ? `${Math.round(person.avgFirstResponseMinutes)}m`
                              : "—"}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </PanelCard>
          ) : null}
        </div>

        {/* Right Column: Funnel Distribution + Campaign Origins + AI & Readiness */}
        <div className="min-w-0 space-y-4">
          {/* Funnel Pulse */}
          {showCrm ? <PanelCard className="overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
              <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                {hasMoreLeads ? "Funil dos clientes carregados" : "Distribuição do funil"}
              </h2>
              <Link
                href={visit("/cliente/painel/crm?view=pipeline")}
                className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir Kanban →
              </Link>
            </div>

            <div className="px-4"><TenantPipelineNotice loading={pipeline.loading} error={pipeline.error} onReload={pipeline.refresh} /></div>
            {funnelStages.length ? (
              <div className="space-y-2.5 p-4">
                {funnelStages.map((stage) => (
                  <Link
                    key={stage.id}
                    href={visit("/cliente/painel/crm?view=pipeline")}
                    className="block space-y-1 rounded-[6px] p-1 -mx-1 hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--cliente-text)]">{stage.label}</span>
                      <span className="text-[var(--cliente-text-soft)] tabular-nums">
                        <strong className="font-semibold text-[var(--cliente-text)]">{stage.count}</strong>
                        {stage.value > 0 ? ` · ${brl(stage.value)}` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--cliente-surface-muted)]">
                      <div
                        className={`h-full rounded-full ${
                          stage.id === "ganho"
                            ? "bg-[var(--cliente-success)]"
                            : "bg-[var(--cliente-primary)]"
                        }`}
                        style={{ width: `${Math.max(6, stage.ratio)}%` }}
                      />
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyListRow label="Sem oportunidades distribuídas no funil." />
            )}
          </PanelCard> : null}

          {/* Campaign Attribution (Managers / Admins) */}
          {canViewTeam && showMarketing ? (
            <PanelCard className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
                <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                  Origem & campanhas · 30d
                </h2>
                <Link
                  href={visit("/cliente/painel/campanhas")}
                  className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
                >
                  Campanhas →
                </Link>
              </div>

              {spend > 0 && !unavailableSections.includes("Indicadores") ? (
                <div className="flex items-center justify-between gap-3 border-b border-[var(--cliente-border-subtle)] px-4 py-2.5 text-xs">
                  <span className="text-[var(--cliente-text-muted)]">Investimento registrado · 30 dias</span>
                  <strong className="tabular-nums">{brl(spend)}</strong>
                </div>
              ) : null}
              {campaigns.length ? (
                <div className="divide-y divide-[var(--cliente-border-subtle)]">
                  {campaigns.slice(0, 5).map((campaign) => {
                    const cLeads = num(campaign.lastTouchLeads) || num(campaign.firstTouchLeads);
                    const cWon = num(campaign.wonLeads);
                    const cSpend = num(campaign.spend);
                    return (
                      <div key={campaign.key} className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-[12.5px] font-medium text-[var(--cliente-text)]">
                            {campaign.label || campaign.key || "Campanha"}
                          </p>
                          <p className="truncate text-[11px] text-[var(--cliente-text-soft)]">
                            {campaign.source || "Tráfego atribuído"}
                            {cSpend > 0 ? ` · Investido ${brl(cSpend)}` : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
                          <span className="text-[var(--cliente-text-muted)]">{cLeads} leads</span>
                          {cWon > 0 ? (
                            <StateBadge label={`${cWon} venda(s)`} tone="success" />
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyListRow label={unavailableSections.includes("Indicadores") ? "Dados de campanhas indisponíveis." : "Sem campanhas atribuídas no período."} />
              )}
            </PanelCard>
          ) : null}

          {/* AI Status & Setup Readiness */}
          {canViewTeam && (manageAssistant || canConfigure) ? (
            <PanelCard className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-[var(--cliente-ai)]" />
                  <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                    Operação da IA & conta
                  </h2>
                </div>
                {canConfigure && readiness.summary ? (
                  <StateBadge
                    label={implantationApproved ? "Implantação concluída" : pilotReady ? "Pronta para verificar" : `${readinessScore}% pronta`}
                    tone={implantationApproved ? "success" : pilotReady ? "info" : "warning"}
                  />
                ) : null}
              </div>

              <div className="divide-y divide-[var(--cliente-border-subtle)] text-[12.5px]">
                {manageAssistant ? (
                  <>
                    <div className="flex items-center justify-between px-4 py-2">
                      <span className="text-[var(--cliente-text-muted)]">Decisões de resposta da IA · 30 dias</span>
                      <span className="font-semibold text-[var(--cliente-text)] tabular-nums">
                        {hasMetrics && !unavailableSections.includes("Indicadores") ? aiResponded : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-2">
                      <span className="text-[var(--cliente-text-muted)]">Documentos na base</span>
                      <Link
                        href={visit("/cliente/painel/conhecimento")}
                        className="font-semibold text-[var(--cliente-primary)] hover:underline tabular-nums"
                      >
                        {num(automation.kbDocs)} doc(s)
                      </Link>
                    </div>
                    <div className="flex items-center justify-between px-4 py-2">
                      <span className="text-[var(--cliente-text-muted)]">Automações ativas</span>
                      <span className="font-semibold text-[var(--cliente-text)] tabular-nums">
                        {num(automation.activeAutomations)}
                      </span>
                    </div>
                  </>
                ) : null}

                {canConfigure && tenantId && !implantationApproved && readiness.summary ? (
                  <div className="px-4 py-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--cliente-text)]">
                        Progresso de ativação
                      </span>
                      <span className="text-[var(--cliente-text-soft)] tabular-nums">
                        {readinessScore}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--cliente-surface-muted)]">
                      <div
                        className="h-full rounded-full bg-[var(--cliente-primary)]"
                        style={{ width: `${Math.min(100, Math.max(0, readinessScore))}%` }}
                      />
                    </div>
                    <Link
                      href={startSetup || setupInProgress ? visit("/cliente/painel/onboarding") : clientReadinessHref(tenantId)}
                      className="mt-2 inline-flex min-h-10 items-center gap-1 text-xs font-medium text-[var(--cliente-primary)] hover:underline"
                    >
                      {setupInProgress ? "Continuar preparação" : startSetup ? "Preparar minha empresa" : pilotReady ? "Verificar implantação" : "Ver implantação"} <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                ) : null}
              </div>
            </PanelCard>
          ) : null}
        </div>
      </div>
      </details> : null}
    </div>
  );
}

function EmptyListRow({ label }: { label: string }) {
  return (
    <div className="px-4 py-6 text-center text-xs text-[var(--cliente-text-soft)]">
      {label}
    </div>
  );
}
