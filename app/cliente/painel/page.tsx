"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CalendarDays,
  CheckCircle2,
  Clock3,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Users,
} from "lucide-react";
import { authedFetch } from "@/app/lib/authed-fetch";
import { useClienteTenant } from "@/app/cliente/ClientePanelGuard";
import { useAdaptivePolling } from "@/app/cliente/painel/hooks/use-adaptive-polling";
import {
  ClientActionButton,
  ClientContactAvatar,
  ClientTabs,
  PageHeader,
  PanelCard,
  StatStrip,
  StateBadge,
  type BadgeTone,
  type StatStripItem,
} from "@/app/cliente/painel/components/ui";
import { getPipelineStageLabel, normalizePipelineStageId } from "@/lib/pipeline";

type DashboardData = {
  error?: string;
};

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

type PriorityItem = {
  id: string;
  title: string;
  detail: string;
  href: string;
  badge: string;
  tone: BadgeTone;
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

async function readJson<T>(url: string) {
  const response = await authedFetch(url);
  const payload = (await response.json()) as T;
  return { ok: response.ok, payload };
}

export default function ClientePainelOverviewPage() {
  const { tenant, hasCapability, hasModule } = useClienteTenant();
  const canViewTeam =
    hasCapability("view_team_records") ||
    hasCapability("manage_users") ||
    hasCapability("manage_settings");
  const canConfigure = hasCapability("manage_settings");
  const canEditLeads = hasCapability("edit_leads");
  const canAskAltum = hasModule("ai") && hasCapability("manage_ai");
  const tenantId = tenant?.tenantId;

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const loadOverview = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (!tenantId) return;

      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setError(null);
      }

      const results = await Promise.allSettled([
        canViewTeam
          ? readJson<DashboardData>(
              `/api/client-portal/dashboard?tenantId=${encodeURIComponent(tenantId)}`
            )
          : Promise.resolve({ ok: true, payload: {} as DashboardData }),
        readJson<{ items?: ChatItem[] }>(`/api/tenant/${tenantId}/chats`),
        readJson<FollowUpsResponse>(`/api/tenant/${tenantId}/follow-ups`),
        readJson<{ items?: AppointmentItem[] }>(`/api/tenant/${tenantId}/appointments`),
        readJson<{ items?: LeadItem[]; error?: string }>(`/api/tenant/${tenantId}/leads`),
        readJson<MetricsSummaryPayload>(`/api/tenant/${tenantId}/metrics-summary`),
        canEditLeads
          ? readJson<ProactiveResponse>(`/api/tenant/${tenantId}/ai-proactive`)
          : Promise.resolve({ ok: true, payload: {} as ProactiveResponse }),
      ]);

      const [
        dashboardResult,
        chatsResult,
        followUpsResult,
        appointmentsResult,
        leadsResult,
        metricsResult,
        proactiveResult,
      ] = results;

      setUnavailableSections(
        [
          ["Conversas", chatsResult],
          ["Retornos", followUpsResult],
          ["Agenda", appointmentsResult],
          ["Clientes", leadsResult],
          ["Indicadores", metricsResult],
          ["Prioridades da IA", proactiveResult],
        ]
          .filter(([, result]) => {
            const item = result as PromiseSettledResult<{ ok: boolean }>;
            return item.status !== "fulfilled" || !item.value.ok;
          })
          .map(([label]) => String(label))
      );

      if ((dashboardResult.status !== "fulfilled" || !dashboardResult.value.ok) && !silent) {
        setError(
          dashboardResult.status === "fulfilled" && "error" in dashboardResult.value.payload
            ? dashboardResult.value.payload.error || "Falha ao carregar o início."
            : "Falha ao carregar o início."
        );
      }

      if (chatsResult.status === "fulfilled" && chatsResult.value.ok) {
        setChats(chatsResult.value.payload.items || []);
      }
      if (followUpsResult.status === "fulfilled" && followUpsResult.value.ok) {
        setFollowUps(followUpsResult.value.payload || {});
      }
      if (appointmentsResult.status === "fulfilled" && appointmentsResult.value.ok) {
        setAppointments(appointmentsResult.value.payload.items || []);
      }
      if (leadsResult.status === "fulfilled" && leadsResult.value.ok) {
        setLeads(leadsResult.value.payload.items || []);
      }
      if (metricsResult.status === "fulfilled" && metricsResult.value.ok) {
        setMetricsSummary(metricsResult.value.payload || {});
      }
      if (proactiveResult.status === "fulfilled" && proactiveResult.value.ok) {
        setProactive(proactiveResult.value.payload || {});
      }

      setSnapshotAt(Date.now());
      setLoading(false);
      setRefreshing(false);

      if (canConfigure) {
        void Promise.allSettled([
          readJson<AutomationSummaryPayload>(`/api/tenant/${tenantId}/automation-summary`),
          readJson<ReadinessPayload>(`/api/tenant/${tenantId}/readiness`),
        ]).then(([automationResult, readinessResult]) => {
          if (automationResult.status === "fulfilled" && automationResult.value.ok) {
            setAutomationSummary(automationResult.value.payload || {});
          }
          if (readinessResult.status === "fulfilled" && readinessResult.value.ok) {
            setReadiness(readinessResult.value.payload || {});
          }
        });
      }
    },
    [tenantId, canViewTeam, canConfigure, canEditLeads]
  );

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
  const pendingChats =
    num(operations.pendingChats) ||
    num(queueBreakdown.assignedWaiting) ||
    num(automation.waitingReplyBacklog);
  const overdueChats =
    num(operations.overdueChats) ||
    num(queueBreakdown.slaBreached) ||
    num(automation.slaBreached);
  const unassignedChats = num(operations.unassignedChats) || num(queueBreakdown.unassigned);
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

  const priorityActions: PriorityItem[] = (() => {
    const items: PriorityItem[] = [];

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
        title: `${overdueChats} conversa(s) fora do SLA de resposta`,
        detail: "Clientes aguardando além do tempo limite configurado.",
        href: "/cliente/painel/inbox?queue=sla_breached",
        badge: "SLA crítico",
        tone: "danger",
      });
    }

    if (pendingChats > 0) {
      items.push({
        id: "waiting",
        title: `${pendingChats} conversa(s) aguardando resposta`,
        detail: "Fila ativa esperando retorno da equipe ou supervisão.",
        href: "/cliente/painel/inbox?queue=assigned_waiting",
        badge: "Responder",
        tone: "warning",
      });
    }

    if (canViewTeam && unassignedChats > 0) {
      items.push({
        id: "unassigned",
        title: `${unassignedChats} conversa(s) sem responsável`,
        detail: "Distribua para evitar fila parada na triagem.",
        href: "/cliente/painel/inbox?queue=unassigned",
        badge: "Triagem",
        tone: "warning",
      });
    }

    if (followUpOverdue > 0) {
      items.push({
        id: "followups",
        title: `${followUpOverdue} retorno(s) comercial(is) atrasado(s)`,
        detail: "Reagende ou conclua os acompanhamentos pendentes.",
        href: "/cliente/painel/follow-ups",
        badge: "Retorno",
        tone: "warning",
      });
    }

    if (staleOpportunities.length > 0) {
      items.push({
        id: "stale",
        title: `${staleOpportunities.length} negócio(s) sem avanço há 7+ dias`,
        detail: "Defina próxima ação ou atualize a etapa no funil.",
        href: "/cliente/painel/pipeline",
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

    return items.slice(0, 6);
  })();

  const statItems: StatStripItem[] = canViewTeam
    ? [
        {
          label: "Receita recebida · 30d",
          value: brl(paidRevenue),
          detail: `${wonLeads} venda(s) concluída(s)`,
          href: "/cliente/painel/comercial",
          badge: wonLeads > 0 ? `${wonLeads} ganhas` : undefined,
          tone: "success",
        },
        {
          label: "Em negociação",
          value: openPipelineValue > 0 ? brl(openPipelineValue) : String(activeLeads),
          detail: `${activeLeads} oportunidade(s) ativa(s)`,
          href: "/cliente/painel/pipeline",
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
          detail: cpl ? `CPL médio ${brl(cpl)} · ${totalLeads} leads` : `${totalLeads} contatos captados`,
          href: "/cliente/painel/campanhas",
        },
        {
          label: "Assistente Cyprian",
          value: String(aiResponded),
          detail: `${handoffs} escalada(s) para humano`,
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

  const criticalCount = overdueChats + followUpOverdue + (canViewTeam ? unassignedChats : 0);

  if (loading) {
    return (
      <div className="space-y-4" data-v4-clean>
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

  if (error) {
    return (
      <PanelCard tone="danger" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-[var(--cliente-card-text)]">Não foi possível carregar a visão inicial</p>
            <p className="mt-0.5 text-xs text-[var(--cliente-card-text-soft)]">{error}</p>
          </div>
          <ClientActionButton tone="danger" onClick={() => void loadOverview()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Tentar novamente
          </ClientActionButton>
        </div>
      </PanelCard>
    );
  }

  return (
    <div data-v4-clean className="space-y-4 pb-8">
      <PageHeader
        title={canViewTeam ? workspaceName : "Minha mesa comercial"}
        subtitle={`Sincronizado às ${formatClock(snapshotAt)} · ${
          canViewTeam ? "Visão consolidada da operação" : "Fila atribuída à sua carteira"
        }`}
        badge={
          <StateBadge
            label={criticalCount > 0 ? `${criticalCount} atenção` : "Operação em dia"}
            tone={criticalCount > 0 ? "warning" : "success"}
          />
        }
        actions={
          <>
            <ClientActionButton
              tone="secondary"
              onClick={() => void loadOverview({ silent: true })}
              disabled={refreshing}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Atualizar
            </ClientActionButton>
            {canAskAltum ? (
              <Link
                href="/cliente/painel/perguntar-altum"
                className="inline-flex min-h-9 max-sm:min-h-11 items-center gap-1.5 rounded-[8px] border border-[var(--cliente-border)] bg-[var(--cliente-card)] px-3 py-1.5 text-[13px] font-medium text-[var(--cliente-text)] hover:border-[var(--cliente-border-strong)] hover:bg-[var(--cliente-surface-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--cliente-ai)]" />
                Perguntar à Cyprian
              </Link>
            ) : null}
            <Link
              href="/cliente/painel/inbox"
              data-v4-solid
              className="inline-flex min-h-9 max-sm:min-h-11 items-center gap-1.5 rounded-[8px] bg-[var(--cliente-primary)] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--cliente-primary-hover)]"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Abrir conversas
            </Link>
          </>
        }
      />

      {unavailableSections.length ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[color:color-mix(in_srgb,var(--cliente-warning)_28%,transparent)] bg-[var(--cliente-warning-soft)] px-3.5 py-2 text-xs text-[var(--cliente-warning)]"
        >
          <span>Leitura parcial: não foi possível atualizar {unavailableSections.join(", ")}.</span>
          <button
            type="button"
            onClick={() => void loadOverview({ silent: true })}
            disabled={refreshing}
            className="font-semibold underline"
          >
            Recarregar
          </button>
        </div>
      ) : null}

      {/* Unified KPI Strip */}
      <StatStrip items={statItems} />

      {/* Main 2-Column Linear Workspace */}
      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        {/* Left Column: Action Queue + Live Workspaces + Team Table */}
        <div className="min-w-0 space-y-4">
          {/* Priority Queue */}
          <PanelCard className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--cliente-border)] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <h2 className="text-[13.5px] font-semibold text-[var(--cliente-text)]">
                  Fila prioritária
                </h2>
                <StateBadge
                  label={String(priorityActions.length)}
                  tone={priorityActions.length ? "warning" : "success"}
                />
              </div>
              <Link
                href="/cliente/painel/inbox"
                className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Ver fila completa
              </Link>
            </div>

            {priorityActions.length ? (
              <div className="divide-y divide-[var(--cliente-border-subtle)]">
                {priorityActions.map((item) => (
                  <Link
                    key={item.id}
                    href={item.href}
                    className="group flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--cliente-surface-hover)]"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <AlertCircle
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          item.tone === "danger"
                            ? "text-[var(--cliente-danger)]"
                            : item.tone === "warning"
                              ? "text-[var(--cliente-warning)]"
                              : item.tone === "ai"
                                ? "text-[var(--cliente-ai)]"
                                : "text-[var(--cliente-primary)]"
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-[var(--cliente-text)]">
                          {item.title}
                        </p>
                        <p className="truncate text-xs text-[var(--cliente-text-soft)]">
                          {item.detail}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StateBadge label={item.badge} tone={item.tone} />
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--cliente-text-soft)] transition group-hover:translate-x-0.5 group-hover:text-[var(--cliente-text)]" />
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 px-4 py-5">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[var(--cliente-success)]" />
                  <div>
                    <p className="text-[13px] font-medium text-[var(--cliente-text)]">
                      Nenhuma pendência crítica agora
                    </p>
                    <p className="text-xs text-[var(--cliente-text-soft)]">
                      SLAs de conversa, retornos e funil estão sob controle.
                    </p>
                  </div>
                </div>
                {canAskAltum ? (
                  <Link
                    href="/cliente/painel/perguntar-altum"
                    className="text-xs font-medium text-[var(--cliente-primary)] hover:underline"
                  >
                    Explorar oportunidades →
                  </Link>
                ) : null}
              </div>
            )}
          </PanelCard>

          {/* Tabbed Live Operational Lists (Conversations / Active Deals / Agenda & Follow-ups) */}
          <PanelCard className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cliente-border)] px-4 py-2">
              <ClientTabs
                value={workTab}
                onChange={setWorkTab}
                items={[
                  { value: "conversas", label: `Conversas (${recentChats.length})` },
                  { value: "negocios", label: `Negócios (${topOpportunities.length})` },
                  { value: "agenda", label: `Agenda & Retornos (${upcomingAppointments.length + pendingTasks.length})` },
                ]}
              />

              <Link
                href={
                  workTab === "conversas"
                    ? "/cliente/painel/inbox"
                    : workTab === "negocios"
                      ? "/cliente/painel/crm"
                      : "/cliente/painel/agenda"
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--cliente-primary)] hover:underline"
              >
                Abrir seção <ArrowRight className="h-3 w-3" />
              </Link>
            </div>

            {workTab === "conversas" ? (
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

            {workTab === "negocios" ? (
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

            {workTab === "agenda" ? (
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
          </PanelCard>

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
                href="/cliente/painel/pipeline"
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
                    href="/cliente/painel/pipeline"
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
