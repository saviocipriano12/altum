"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Bot,
  CalendarDays,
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
  type StatStripItem,
} from "@/app/cliente/painel/components/ui";
import { getPipelineStageLabel, normalizePipelineStageId } from "@/lib/pipeline";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { agendaDateKey } from "@/lib/agenda-calendar";
import HomeToday, { type HomePriority } from "./home-today";
import styles from "./home.module.css";

type LeadItem = {
  id: string;
  nome?: string;
  name?: string;
  stage?: string;
  pipelineStage?: string;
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
  aiState?: {
    aiEnabled?: boolean;
    pausedUntil?: unknown;
  } | null;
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
    pendingChats?: number;
    queueBreakdown?: {
      unassigned?: number;
      assignedWaiting?: number;
      slaBreached?: number;
    };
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
    waitingReplyBacklog?: number;
    slaBreached?: number;
    finance?: {
      dueSoonCount?: number;
      dueSoonTotal?: number;
    };
  };
};

type ReadinessPayload = {
  summary?: {
    pilotReady?: boolean;
    readinessScore?: number;
  };
  onboarding?: {
    progressPct?: number;
  };
  blockers?: Array<{
    id: string;
    href: string;
    title: string;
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

const ACTIVE_STAGES = new Set(["captado", "contato", "qualificacao", "proposta", "fechamento"]);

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

async function readJson<T>(url: string, signal: AbortSignal) {
  const response = await authedFetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  const payload = (await response.json()) as T;
  return { ok: response.ok, payload };
}

export default function ClientePainelOverviewPage() {
  const { tenant } = useClienteTenant();
  const scope = JSON.stringify([tenant?.tenantId, tenant?.userId, tenant?.tenantRole]);
  return <CommercialOverview key={scope} />;
}

function CommercialOverview() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canViewTeam =
    hasCapability("view_team_records") ||
    hasCapability("manage_users") ||
    hasCapability("manage_settings");
  const canConfigure = hasCapability("manage_settings");
  const canEditLeads = hasCapability("edit_leads");
  const canAskAltum = hasModule("ai") && hasCapability("manage_ai");
  const tenantId = tenant?.tenantId;
  const showInbox = hasModule("inbox");
  const showCrm = hasModule("crm");
  const showMarketing = hasModule("marketing");
  const showAi = hasModule("ai");

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [unavailableSections, setUnavailableSections] = useState<string[]>([]);
  const [workTab, setWorkTab] = useState<string>("conversas");

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [chats, setChats] = useState<ChatItem[]>([]);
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

  const loadOverview = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    if (!tenantId || overviewRequest.current) return;
    const request = new AbortController();
    overviewRequest.current = request;
    const { signal } = request;
    const base = `/api/tenant/${encodeURIComponent(tenantId)}`;
    if (silent) setRefreshing(true);
    else setLoading(true);

    async function loadSection<T>(name: string, path: string, apply: (payload: T) => void, required = true) {
      let available = false;
      try {
        const result = await readJson<T>(`${base}/${path}`, signal);
        if (signal.aborted) return;
        if (result.ok) {
          apply(result.payload);
          const receivedAt = Date.now();
          if (required) setLastUpdated(receivedAt);
          available = true;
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
    if (showInbox) primary.push(loadSection<{ items?: ChatItem[] }>("Conversas", "chats", payload => setChats(payload.items || [])));
    if (showCrm) {
      primary.push(loadSection<FollowUpsResponse>("Retornos", "follow-ups", setFollowUps));
      primary.push(loadSection<{ items?: AppointmentItem[] }>("Agenda", "appointments", payload => setAppointments(payload.items || [])));
      primary.push(loadSection<{ items?: LeadItem[] }>("Clientes", "leads", payload => setLeads(payload.items || [])));
    }

    const secondary = [loadSection<MetricsSummaryPayload>("Indicadores", "metrics-summary", payload => {
      setMetricsSummary(payload);
      setHasMetrics(true);
    })];
    if (showCrm && canEditLeads) secondary.push(loadSection<ProactiveResponse>("Sugestões", "ai-proactive", setProactive, false));
    if (canConfigure) {
      secondary.push(loadSection<AutomationSummaryPayload>("Automações", "automation-summary", setAutomationSummary, false));
      secondary.push(loadSection<ReadinessPayload>("Configuração", "readiness", setReadiness, false));
    }

    try {
      await Promise.all(primary);
      if (!signal.aborted) {
        setSnapshotAt(Date.now());
        setLoading(false);
      }
      await Promise.all(secondary);
    } finally {
      if (overviewRequest.current === request) overviewRequest.current = null;
      if (!signal.aborted) setRefreshing(false);
    }
  }, [tenantId, showInbox, showCrm, canConfigure, canEditLeads]);

  useAdaptivePolling({
    enabled: Boolean(tenantId),
    onTick: () => void loadOverview({ silent: true }),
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
  const queueBreakdown = operations.queueBreakdown || {};
  const aiMetrics = metricsSummary.ai || {};
  const automation = automationSummary.summary || {};
  const followUpSummary = followUps.summary || {};
  const campaigns = metricsSummary.commercialAttribution?.byCampaign || [];
  const workspaceName = tenant?.tenantName || tenant?.clientName || "Operação comercial";

  const activeLeads = useMemo(
    () => leads.filter((lead) => ACTIVE_STAGES.has(normalizeStage(lead.pipelineStage || lead.stage))).length,
    [leads]
  );

  const openPipelineValue = useMemo(
    () =>
      leads
        .filter((lead) => ACTIVE_STAGES.has(normalizeStage(lead.pipelineStage || lead.stage)))
        .reduce((sum, lead) => sum + num(lead.value), 0),
    [leads]
  );

  const staleOpportunities = useMemo(() => {
    const sevenDaysAgo = snapshotAt - 7 * 24 * 60 * 60 * 1000;
    return leads
      .filter((lead) => ACTIVE_STAGES.has(normalizeStage(lead.pipelineStage || lead.stage)))
      .filter((lead) => {
        const lastActivity = lastLeadActivity(lead);
        return !lastActivity || lastActivity.getTime() < sevenDaysAgo;
      });
  }, [leads, snapshotAt]);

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
            num(toDate(b.updatedAt || b.lastMessageAt)?.getTime()) -
            num(toDate(a.updatedAt || a.lastMessageAt)?.getTime())
        )
        .slice(0, 6),
    [chats]
  );

  const topOpportunities = useMemo(
    () =>
      leads
        .filter((lead) => ACTIVE_STAGES.has(normalizeStage(lead.pipelineStage || lead.stage)))
        .sort((a, b) => num(b.value) - num(a.value) || num(b.score) - num(a.score))
        .slice(0, 6),
    [leads]
  );

  const spend = num(traffic.spend);
  const totalLeads = num(metrics.totalLeads);
  const paidRevenue = num(metrics.paidRevenue);
  const wonLeads = num(metrics.wonLeads);
  const cpl = num(traffic.cpl) || num(metrics.cpl);
  const activeChats =
    operations.activeChats == null
      ? chats.filter(
          (chat) => !["closed", "resolved", "archived"].includes(String(chat.status || "").toLowerCase())
        ).length
      : num(operations.activeChats);
  const pendingChats = num(operations.pendingChats ?? queueBreakdown.assignedWaiting ?? automation.waitingReplyBacklog);
  const overdueChats = num(operations.overdueChats ?? queueBreakdown.slaBreached ?? automation.slaBreached);
  const unassignedChats = num(operations.unassignedChats ?? queueBreakdown.unassigned);
  const aiResponded = num(aiMetrics.responded);
  const handoffs = num(aiMetrics.handoff) || num(metrics.handoffChats);
  const followUpOverdue = num(followUpSummary.overdue);
  const followUpToday = num(followUpSummary.dueToday);
  const readinessScore = num(readiness.summary?.readinessScore);
  const pilotReady = readiness.summary?.pilotReady === true;
  const teamPerformance = operations.teamPerformance || [];

  const funnelStages = useMemo(() => {
    const order = ["captado", "contato", "qualificacao", "proposta", "fechamento", "ganho"];
    const map = new Map<string, { id: string; label: string; count: number; value: number }>();

    for (const id of order) {
      map.set(id, { id, label: getPipelineStageLabel(id), count: 0, value: 0 });
    }
    for (const lead of leads) {
      const stageId = normalizeStage(lead.pipelineStage || lead.stage);
      const entry = map.get(stageId) || {
        id: stageId,
        label: getPipelineStageLabel(stageId),
        count: 0,
        value: 0,
      };
      entry.count += 1;
      entry.value += num(lead.value);
      map.set(stageId, entry);
    }
    const list = Array.from(map.values()).filter((item) => item.count > 0);
    const maxCount = Math.max(1, ...list.map((item) => item.count));
    return list.map((item) => ({ ...item, ratio: Math.round((item.count / maxCount) * 100) }));
  }, [leads]);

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
        title: overdueChats === 1 ? "1 conversa com resposta atrasada" : `${overdueChats} conversas com resposta atrasada`,
        detail: "Clientes aguardando além do tempo limite configurado.",
        href: "/cliente/painel/inbox?queue=sla_breached",
        badge: "Atrasado",
        tone: "danger",
      });
    }

    if (pendingChats > 0) {
      items.push({
        id: "waiting",
        title: pendingChats === 1 ? "1 conversa aguardando resposta" : `${pendingChats} conversas aguardando resposta`,
        detail: "Fila ativa esperando retorno da equipe ou supervisão.",
        href: "/cliente/painel/inbox?queue=assigned_waiting",
        badge: "Responder",
        tone: "warning",
      });
    }

    if (canViewTeam && unassignedChats > 0) {
      items.push({
        id: "unassigned",
        title: unassignedChats === 1 ? "1 conversa sem responsável" : `${unassignedChats} conversas sem responsável`,
        detail: "Distribua para evitar fila parada na triagem.",
        href: "/cliente/painel/inbox?queue=unassigned",
        badge: "Triagem",
        tone: "warning",
      });
    }

    if (followUpOverdue > 0) {
      items.push({
        id: "followups",
        title: followUpOverdue === 1 ? "1 retorno atrasado" : `${followUpOverdue} retornos atrasados`,
        detail: "Reagende ou conclua os acompanhamentos pendentes.",
        href: "/cliente/painel/follow-ups",
        badge: "Retorno",
        tone: "warning",
      });
    }

    if (staleOpportunities.length > 0) {
      items.push({
        id: "stale",
        title: staleOpportunities.length === 1 ? "1 negócio sem avanço há uma semana" : `${staleOpportunities.length} negócios sem avanço há uma semana`,
        detail: "Defina próxima ação ou atualize a etapa no funil.",
        href: "/cliente/painel/crm?view=pipeline",
        badge: "Funil",
        tone: "info",
      });
    }

    const blocker = (readiness.blockers || [])[0];
    if (canConfigure && blocker) {
      items.push({
        id: `blocker-${blocker.id}`,
        title: blocker.title,
        detail: blocker.description,
        href: blocker.href,
        badge: "Implantação",
        tone: blocker.tone,
      });
    }

    const order = ["sla", "followups", "waiting", "unassigned", "stale"];
    const rank = (item: HomePriority) => item.tone === "danger" ? -1 : order.includes(item.id) ? order.indexOf(item.id) : order.length;
    return items.sort((left, right) => rank(left) - rank(right));
  })();

  const statItems: StatStripItem[] = canViewTeam
    ? [
        {
          label: "Receita recebida · 30d",
          value: brl(paidRevenue),
          detail: wonLeads === 1 ? "1 venda concluída" : `${wonLeads} vendas concluídas`,
          href: "/cliente/painel/comercial",
          badge: wonLeads > 0 ? `${wonLeads} ganhas` : undefined,
          tone: "success",
        },
        {
          label: "Em negociação",
          value: openPipelineValue > 0 ? brl(openPipelineValue) : String(activeLeads),
          detail: activeLeads === 1 ? "1 oportunidade ativa" : `${activeLeads} oportunidades ativas`,
          href: "/cliente/painel/crm?view=pipeline",
        },
        {
          label: "Fila de conversas",
          value: String(activeChats),
          detail: pendingChats ? `${pendingChats} aguardando resposta` : "Sem espera crítica",
          href: "/cliente/painel/inbox",
          badge: overdueChats > 0 ? `${overdueChats} SLA` : undefined,
          tone: overdueChats > 0 ? "danger" : "neutral",
        },
        {
          label: "Investimento Ads · 30d",
          value: brl(spend),
          detail: cpl ? `${brl(cpl)} por contato · ${totalLeads} contatos` : `${totalLeads} contatos captados`,
          href: "/cliente/painel/campanhas",
        },
        {
          label: "Assistente Cyprian",
          value: String(aiResponded),
          detail: handoffs === 1 ? "1 atendimento passado à equipe" : `${handoffs} atendimentos passados à equipe`,
          href: "/cliente/painel/ia",
          badge: "IA",
          tone: "ai",
        },
      ]
    : [
        {
          label: "Para responder agora",
          value: String(pendingChats),
          detail: overdueChats ? `${overdueChats} fora do prazo` : "Fila dentro do prazo",
          href: "/cliente/painel/inbox?queue=assigned_waiting",
          badge: overdueChats > 0 ? "Urgente" : undefined,
          tone: overdueChats > 0 ? "danger" : "neutral",
        },
        {
          label: "Minha carteira ativa",
          value: String(activeLeads),
          detail: openPipelineValue > 0 ? `${brl(openPipelineValue)} em aberto` : `${staleOpportunities.length} parados 7d+`,
          href: "/cliente/painel/crm",
        },
        {
          label: "Retornos de hoje",
          value: String(followUpToday),
          detail: followUpOverdue ? `${followUpOverdue} atrasado(s)` : "Agenda em dia",
          href: "/cliente/painel/agenda",
          badge: followUpOverdue > 0 ? `${followUpOverdue} atrasos` : undefined,
          tone: followUpOverdue > 0 ? "warning" : "neutral",
        },
        {
          label: "Vendas · 30d",
          value: String(wonLeads),
          detail: "Negócios ganhos na carteira",
          href: "/cliente/painel/crm",
          tone: "success",
        },
      ];

  const visit = (href: string) => {
    const [path, query] = href.split("?", 2);
    const params = new URLSearchParams(query);
    if (tenantId) params.set("tenantId", tenantId);
    return params.size ? `${path}?${params}` : path;
  };
  const visiblePriorities = priorityActions.filter(item => {
    if (["sla", "waiting", "unassigned"].includes(item.id)) return showInbox;
    if (item.id.startsWith("blocker-")) return canConfigure;
    return showCrm;
  }).map(item => ({ ...item, href: visit(item.href) }));
  const now = new Date(snapshotAt);
  const todayKey = agendaDateKey(now);
  const datedMeetings = appointments.flatMap(appointment => {
    const start = toDate(appointment.startAt);
    if (!start || ["draft", "completed", "canceled", "cancelled", "no_show"].includes(appointment.status || "")) return [];
    return [{ appointment, start }];
  });
  const scheduledToday = datedMeetings.filter(({ start }) => agendaDateKey(start) === todayKey).length;
  const meetings = datedMeetings.filter(({ start }) => start.getTime() >= snapshotAt)
    .sort((left, right) => left.start.getTime() - right.start.getTime())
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
    if (item.href?.includes("/campanhas")) return showMarketing;
    if (item.href?.endsWith("/ia")) return showAi;
    if (item.href?.includes("/crm") || item.href?.includes("/agenda")) return showCrm;
    return hasCapability("manage_commercial") || hasCapability("view_metrics");
  }).map(item => {
    const source = item.label === "Em negociação" || item.label === "Minha carteira ativa" ? "Clientes"
      : item.label === "Retornos de hoje" ? "Retornos" : "Indicadores";
    if (unavailableSections.includes(source)) return { ...item, value: "—", detail: "Atualização indisponível" };
    if (source === "Indicadores" && !hasMetrics) return { ...item, value: "—", detail: "Buscando dados" };
    return item;
  });

  const workTabs = [
    ...(showInbox ? [{ value: "conversas", label: `Conversas (${recentChats.length})` }] : []),
    ...(showCrm ? [{ value: "negocios", label: `Negócios (${topOpportunities.length})` },
      { value: "agenda", label: `Agenda e retornos (${upcomingAppointments.length + pendingTasks.length})` }] : []),
  ];
  const activeWorkTab = workTabs.some(tab => tab.value === workTab) ? workTab : workTabs[0]?.value;

  if (loading) {
    return (
      <div className="space-y-4" data-v4-clean>
        <p role="status" className="text-sm text-[var(--cliente-text-muted)]">Carregando sua rotina comercial…</p>
        <div className="h-12 animate-pulse rounded-[10px] bg-[var(--cliente-surface-muted)]" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)]" />
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
          <div className="h-80 animate-pulse rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)]" />
          <div className="h-80 animate-pulse rounded-[10px] border border-[var(--cliente-border)] bg-[var(--cliente-card)]" />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.home}>
      <HomeToday
        workspaceName={workspaceName}
        canViewTeam={canViewTeam}
        today={now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}
        lastUpdated={lastUpdated === null ? null : formatClock(lastUpdated)}
        refreshing={refreshing}
        unavailableSections={unavailableSections}
        onRefresh={() => void loadOverview({ silent: true })}
        inboxHref={showInbox ? visit("/cliente/painel/inbox") : undefined}
        clientsHref={showCrm ? visit("/cliente/painel/crm") : undefined}
        agendaHref={showCrm ? visit("/cliente/painel/agenda") : undefined}
        createActivityHref={showCrm && canEditLeads ? commercialHref("agenda", { tenantId, create: "appointment" }) : undefined}
        priorities={visiblePriorities}
        meetings={meetings}
        scheduledToday={scheduledToday}
        metrics={visibleStats}
      />
      {canAskAltum && (
        <Link href={visit("/cliente/painel/perguntar-altum")} className="inline-flex min-h-11 items-center gap-2 self-start justify-self-start rounded-lg border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3.5 text-sm font-medium text-[var(--cliente-text)] hover:bg-[var(--cliente-surface-hover)]">
          <Sparkles size={16} aria-hidden="true" className="text-[var(--cliente-ai)]" /> Perguntar à Cyprian
        </Link>
      )}
      <details className="min-w-0 rounded-2xl border border-[var(--cliente-border)] bg-[var(--cliente-card)] p-3 sm:p-4">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-1 text-sm font-semibold text-[var(--cliente-text)]">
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
                href={
                  activeWorkTab === "conversas"
                    ? "/cliente/painel/inbox"
                    : activeWorkTab === "negocios"
                      ? "/cliente/painel/crm"
                      : "/cliente/painel/agenda"
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir seção <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            {activeWorkTab === "conversas" ? (
              recentChats.length ? (
                <div className="divide-y divide-[var(--cliente-border-subtle)]">
                  {recentChats.map((chat) => {
                    const aiActive = chat.aiState?.aiEnabled !== false;
                    return (
                      <Link
                        key={chat.id}
                        href={`/cliente/painel/inbox?chatId=${encodeURIComponent(chat.id)}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClientContactAvatar name={chatName(chat)} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                              {chatName(chat)}
                            </p>
                            <p className="truncate text-[11.5px] text-[var(--cliente-text-soft)]">
                              {chat.channel || "WhatsApp"}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <StateBadge
                            label={aiActive ? "IA ativa" : "Humano"}
                            tone={aiActive ? "ai" : "neutral"}
                          />
                          <span className="w-8 text-right text-[11.5px] text-[var(--cliente-text-soft)] tabular-nums">
                            {relativeTime(chat.updatedAt || chat.lastMessageAt)}
                          </span>
                        </div>
                      </Link>
                    );
                  })}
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
                        href={`/cliente/painel/crm?leadId=${encodeURIComponent(lead.id)}`}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClientContactAvatar name={leadName(lead)} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                              {leadName(lead)}
                            </p>
                            <p className="truncate text-[11.5px] text-[var(--cliente-text-soft)]">
                              {getPipelineStageLabel(stage)} · atualizado há {relativeTime(lastLeadActivity(lead))}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {num(lead.value) > 0 ? (
                            <span className="text-[12.5px] font-semibold text-[var(--cliente-text)] tabular-nums">
                              {brl(num(lead.value))}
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
                      href="/cliente/painel/agenda"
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
                      href={
                        task.leadId
                          ? `/cliente/painel/crm?leadId=${encodeURIComponent(task.leadId)}`
                          : "/cliente/painel/follow-ups"
                      }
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
                  {unassignedChats > 0 ? (
                    <Link
                      href="/cliente/painel/inbox?queue=unassigned"
                      className="font-medium text-[var(--cliente-warning)] hover:underline"
                    >
                      {unassignedChats} sem dono
                    </Link>
                  ) : null}
                  <Link
                    href="/cliente/painel/metricas"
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
          <PanelCard className="overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
              <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                Distribuição do funil
              </h2>
              <Link
                href="/cliente/painel/crm?view=pipeline"
                className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir Kanban →
              </Link>
            </div>

            {funnelStages.length ? (
              <div className="space-y-2.5 p-4">
                {funnelStages.map((stage) => (
                  <Link
                    key={stage.id}
                    href="/cliente/painel/crm?view=pipeline"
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
          </PanelCard>

          {/* Campaign Attribution (Managers / Admins) */}
          {canViewTeam ? (
            <PanelCard className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
                <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                  Origem & campanhas · 30d
                </h2>
                <Link
                  href="/cliente/painel/campanhas"
                  className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
                >
                  Campanhas →
                </Link>
              </div>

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
                <EmptyListRow label="Conecte Meta Ads, Google Ads ou UTMs para ler atribuição." />
              )}
            </PanelCard>
          ) : null}

          {/* AI Status & Setup Readiness */}
          {canViewTeam && (hasCapability("manage_ai") || canConfigure) ? (
            <PanelCard className="overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-[var(--cliente-ai)]" />
                  <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                    Operação da IA & conta
                  </h2>
                </div>
                {canConfigure ? (
                  <StateBadge
                    label={pilotReady ? "Implantação concluída" : `${readinessScore}% pronta`}
                    tone={pilotReady ? "success" : "warning"}
                  />
                ) : null}
              </div>

              <div className="divide-y divide-[var(--cliente-border-subtle)] text-[12.5px]">
                {hasCapability("manage_ai") ? (
                  <>
                    <div className="flex items-center justify-between px-4 py-2">
                      <span className="text-[var(--cliente-text-muted)]">Respostas automáticas</span>
                      <span className="font-semibold text-[var(--cliente-text)] tabular-nums">
                        {aiResponded}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-2">
                      <span className="text-[var(--cliente-text-muted)]">Documentos na base</span>
                      <Link
                        href="/cliente/painel/conhecimento"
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

                {canConfigure && !pilotReady ? (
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
                        style={{ width: `${Math.min(100, Math.max(4, readinessScore))}%` }}
                      />
                    </div>
                    <Link
                      href="/cliente/painel/onboarding"
                      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--cliente-primary)] hover:underline"
                    >
                      Concluir implantação guiada <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                ) : null}
              </div>
            </PanelCard>
          ) : null}
        </div>
      </div>
      </details>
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
