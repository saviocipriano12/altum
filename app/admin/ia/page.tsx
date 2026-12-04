"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/context/AuthContext";
import { authedFetch } from "@/app/lib/authed-fetch";
import { humanizeAiNextAction } from "@/lib/ai-next-actions";
import { getBusinessProfile, normalizeBusinessProfileId } from "@/lib/business-profiles";
import {
  Bot,
  BrainCircuit,
  Lightbulb,
  Loader2,
  Send,
  Sparkles,
  User,
  Activity,
  CalendarClock,
  HandCoins,
  Handshake,
} from "lucide-react";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

type ProposedAction = {
  type: "create_activity";
  requiresConfirmation: boolean;
  payload: {
    descricao?: string;
    data?: string;
    clientId?: string;
    ownerId?: string;
    clienteNome?: string;
  };
  preview?: {
    title?: string;
    description?: string;
  };
};

type AskResponse = {
  mode: "client" | "global";
  answer: string;
  actionProposal?: ProposedAction | null;
};

type AdminAiSignalsResponse = {
  summary?: {
    totalSignals?: number;
    handoffs?: number;
    proposalSignals?: number;
    scheduleSignals?: number;
    qualificationSignals?: number;
    recommendationSignals?: number;
    objectionSignals?: number;
    activeTenants?: number;
  };
  tenants?: Array<{
    tenantId: string;
    tenantName: string;
    legacyClientId: string;
    businessProfileId: string;
    totalSignals: number;
    handoffs: number;
    proposalSignals: number;
    scheduleSignals: number;
    qualificationSignals: number;
    recommendationSignals?: number;
    objectionSignals?: number;
    lastSignalAt?: unknown;
  }>;
  topActions?: Array<{
    key: string;
    count: number;
  }>;
  recent?: Array<{
    id: string;
    tenantId: string;
    tenantName: string;
    legacyClientId: string;
    businessProfileId: string;
    chatId: string;
    leadId: string;
    decision: "respond" | "ask_more" | "handoff" | "skip";
    nextAction: string;
    provider: string;
    model: string;
    confidence: number | null;
    plannerIntent?: string;
    responseGoal?: string;
    stateAfter?: string;
    recommendedOffer?: string;
    objectionType?: string;
    commercialTemperature?: string;
    createdAt?: unknown;
  }>;
};

type AdminAiJobsSummaryResponse = {
  counts?: {
    pending?: number;
    processing?: number;
    retrying?: number;
    done?: number;
    deadLetter?: number;
  };
  total?: number;
  worker?: {
    status?: "healthy" | "degraded" | "down";
    stale?: boolean;
    lastHeartbeatAt?: unknown;
    lastSuccessAt?: unknown;
    lastFailureAt?: unknown;
    lastProcessedAt?: unknown;
    lastDurationMs?: number;
    lastErrorCode?: string;
    lastErrorMessage?: string;
    lastResult?: {
      processed?: number;
      claimed?: number;
      failed?: number;
      retried?: number;
      deadLetter?: number;
      backlog?: number;
    };
  };
  overview?: {
    totalTenants?: number;
    riskyTenants?: number;
    highRiskTenants?: number;
    staleTenants?: number;
    backlog?: number;
    throughputToday?: number;
    retryRateToday?: number;
    deadLetterRateToday?: number;
  };
  tenants?: Array<{
    tenantId: string;
    tenantName: string;
    backlog: number;
    throughputToday: number;
    retryRateToday: number;
    deadLetterRateToday: number;
    staleQueue: boolean;
    oldestReadyAgeMs: number;
    lastOccurrenceAt?: unknown;
    lastProcessedAt?: unknown;
    lastFailedAt?: unknown;
    lastActivityAt?: unknown;
    lastErrorCode?: string;
    dominantErrorCode?: string;
    recurringAuthFailures?: number;
    recurringQuotaFailures?: number;
    riskLevel: "stable" | "warning" | "high";
    riskReasons: string[];
    counts?: {
      pending?: number;
      processing?: number;
      retrying?: number;
      done?: number;
      deadLetter?: number;
    };
  }>;
};

type AdminAiUsageSummaryResponse = {
  currentMonth?: {
    runs?: number;
    estimatedCostUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    avgLatencyMs?: number;
    failures?: number;
    fallbacks?: number;
  };
  last7Days?: {
    runs?: number;
    estimatedCostUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    avgLatencyMs?: number;
    failures?: number;
    fallbacks?: number;
  };
  last30Days?: {
    runs?: number;
    estimatedCostUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    avgLatencyMs?: number;
    failures?: number;
    fallbacks?: number;
  };
  providers?: Array<{
    provider: string;
    runs: number;
    estimatedCostUsd: number;
  }>;
  topTenants?: Array<{
    tenantId: string;
    tenantName: string;
    runs: number;
    estimatedCostUsd: number;
  }>;
  expensiveRuns?: Array<{
    id: string;
    tenantName: string;
    provider: string;
    model: string;
    scope: string;
    estimatedCostUsd: number;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    createdAt?: unknown;
  }>;
};

type AdminAiLearningSummaryResponse = {
  summary?: {
    totalRuns?: number;
    avgConfidence?: number;
    lowConfidenceRuns?: number;
    avgQualityScore?: number;
    lowQualityRuns?: number;
  };
  topIntents?: Array<{ key: string; count: number }>;
  topGoals?: Array<{ key: string; count: number }>;
  topOffers?: Array<{ key: string; count: number }>;
  topObjections?: Array<{ key: string; count: number }>;
  topActions?: Array<{ key: string; count: number }>;
  temperatures?: Array<{ key: string; count: number }>;
};

type AdminAiInternalNotificationsResponse = {
  items?: Array<{
    id: string;
    tenantId: string;
    chatId: string;
    leadId: string;
    type: string;
    severity: string;
    title: string;
    detail: string;
    status: string;
    occurrences?: number;
    errorCode?: string;
    reasonCode?: string;
    createdAt?: unknown;
    updatedAt?: unknown;
    lastOccurredAt?: unknown;
  }>;
  riskCards?: Array<{
    id: string;
    tenantId: string;
    type: string;
    severity: string;
    title: string;
    detail: string;
    occurrences?: number;
    errorCode?: string;
    reasonCode?: string;
    lastOccurredAt?: unknown;
  }>;
};

const SUGGESTIONS = [
  "Como esta o cliente Vitta Prime?",
  "Me de um resumo geral da empresa hoje.",
  "Quais atividades estao pendentes na minha carteira?",
  "Crie atividade de follow-up para o cliente Pedraum.",
];

export default function AdminIAPage() {
  const { profile } = useAuth();
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [signalsLoading, setSignalsLoading] = useState(true);
  const [signalsError, setSignalsError] = useState<string | null>(null);
  const [signals, setSignals] = useState<AdminAiSignalsResponse>({});
  const [usage, setUsage] = useState<AdminAiUsageSummaryResponse>({});
  const [jobs, setJobs] = useState<AdminAiJobsSummaryResponse>({});
  const [learning, setLearning] = useState<AdminAiLearningSummaryResponse>({});
  const [internalNotifications, setInternalNotifications] = useState<AdminAiInternalNotificationsResponse>({});
  const [selectedTenantId, setSelectedTenantId] = useState("all");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "boot",
      role: "assistant",
      content:
        "Assistente CYPRIAN online. Eu respondo com dados internos e posso sugerir acoes operacionais com confirmacao.",
    },
  ]);
  const [pendingAction, setPendingAction] = useState<ProposedAction | null>(null);

  const canSend = input.trim().length > 0 && !loading;

  const capabilities = useMemo(
    () => [
      "Resumo por cliente: status, projetos, financeiro, atividades e leads.",
      "Resumo geral da operacao conforme seu escopo de permissao.",
      "Sugestao de acao com confirmacao antes de escrever dados.",
    ],
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    async function loadSignals() {
      try {
        setSignalsLoading(true);
        setSignalsError(null);

        const read = async (url: string) => {
          const response = await authedFetch(url, { signal: controller.signal });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || `Fonte indisponí ${url}`);
          return payload;
        };
        const outcomes = await Promise.allSettled([
          read("/api/admin/ai/signals").then(payload => { if (!controller.signal.aborted) setSignals(payload as AdminAiSignalsResponse); }),
          read("/api/admin/ai/usage-summary").then(payload => { if (!controller.signal.aborted) setUsage(payload as AdminAiUsageSummaryResponse); }),
          read("/api/admin/ai/jobs/summary").then(payload => { if (!controller.signal.aborted) setJobs(payload as AdminAiJobsSummaryResponse); }),
          read("/api/admin/ai/learning-summary").then(payload => { if (!controller.signal.aborted) setLearning(payload as AdminAiLearningSummaryResponse); }),
          read("/api/admin/ai/internal-notifications").then(payload => { if (!controller.signal.aborted) setInternalNotifications(payload as AdminAiInternalNotificationsResponse); }),
        ]);
        const failures = outcomes.filter((result): result is PromiseRejectedResult => result.status === "rejected");
        if (!controller.signal.aborted && failures.length) setSignalsError(`Cobertura  ${failures.map(result => result.reason instanceof Error ? result.reason.message : "Fonte indisponível").join(" · ")}`);
      } catch (error) {
        if (!controller.signal.aborted) setSignalsError(error instanceof Error ? error.message : "Falha ao carregar sinais da IA.");
      } finally {
        if (!controller.signal.aborted) setSignalsLoading(false);
      }
    }

    void loadSignals();
    return () => controller.abort();
  }, []);

  const signalSummary = useMemo(() => signals.summary || {}, [signals.summary]);
  const usageCurrentMonth = useMemo(() => usage.currentMonth || {}, [usage.currentMonth]);
  const usageLast7Days = useMemo(() => usage.last7Days || {}, [usage.last7Days]);
  const jobOverview = useMemo(() => jobs.overview || {}, [jobs.overview]);
  const workerHealth = useMemo(() => jobs.worker || {}, [jobs.worker]);
  const tenantJobHealth = useMemo(() => jobs.tenants || [], [jobs.tenants]);
  const learningSummary = useMemo(() => learning.summary || {}, [learning.summary]);
  const topLearnedObjections = useMemo(() => learning.topObjections || [], [learning.topObjections]);
  const topLearnedOffers = useMemo(() => learning.topOffers || [], [learning.topOffers]);
  const tenantSignals = useMemo(() => signals.tenants || [], [signals.tenants]);
  const recentSignals = useMemo(() => signals.recent || [], [signals.recent]);
  const recentInternalNotifications = useMemo(() => internalNotifications.items || [], [internalNotifications.items]);
  const riskCards = useMemo(() => internalNotifications.riskCards || [], [internalNotifications.riskCards]);
  const filteredRecentSignals = useMemo(
    () =>
      selectedTenantId === "all"
        ? recentSignals
        : recentSignals.filter((item) => item.tenantId === selectedTenantId),
    [recentSignals, selectedTenantId]
  );
  const selectedTenant = useMemo(
    () => tenantSignals.find((tenant) => tenant.tenantId === selectedTenantId) || null,
    [selectedTenantId, tenantSignals]
  );
  const filteredInternalNotifications = useMemo(
    () =>
      selectedTenantId === "all"
        ? recentInternalNotifications
        : recentInternalNotifications.filter((item) => item.tenantId === selectedTenantId),
    [recentInternalNotifications, selectedTenantId]
  );
  const filteredRiskCards = useMemo(
    () =>
      selectedTenantId === "all"
        ? riskCards
        : riskCards.filter((item) => item.tenantId === selectedTenantId),
    [riskCards, selectedTenantId]
  );
  const filteredRiskTenants = useMemo(
    () =>
      (selectedTenantId === "all"
        ? tenantJobHealth
        : tenantJobHealth.filter((item) => item.tenantId === selectedTenantId)
      ).filter((item) => item.riskLevel !== "stable"),
    [selectedTenantId, tenantJobHealth]
  );
  const tenantOptions = useMemo(() => {
    const map = new Map<string, { tenantId: string; tenantName: string }>();
    for (const tenant of tenantSignals) {
      map.set(tenant.tenantId, { tenantId: tenant.tenantId, tenantName: tenant.tenantName });
    }
    for (const tenant of tenantJobHealth) {
      if (!map.has(tenant.tenantId)) {
        map.set(tenant.tenantId, { tenantId: tenant.tenantId, tenantName: tenant.tenantName });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.tenantName.localeCompare(b.tenantName, "pt-BR"));
  }, [tenantJobHealth, tenantSignals]);
  const topActions = useMemo(() => {
    const source = selectedTenantId === "all" ? recentSignals : filteredRecentSignals;
    return Array.from(
      source.reduce((acc, item) => {
        const key = item.nextAction || "sem_acao";
        acc.set(key, (acc.get(key) || 0) + 1);
        return acc;
      }, new Map<string, number>())
    )
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  }, [filteredRecentSignals, recentSignals, selectedTenantId]);

  async function ask(question: string) {
    const cleaned = question.trim();
    if (!cleaned) return;

    setMessages((prev) => [
      ...prev,
      {
        id: `user-${Date.now()}`,
        role: "user",
        content: cleaned,
      },
    ]);
    setInput("");
    setLoading(true);

    try {
      const response = await authedFetch("/api/ai/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: cleaned }),
      });

      const data = (await response.json()) as AskResponse | { error?: string };
      if (!response.ok || !("answer" in data)) {
        throw new Error((data as { error?: string }).error || "Falha na IA");
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: data.answer,
        },
      ]);

      setPendingAction(data.actionProposal || null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido";
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-error-${Date.now()}`,
          role: "assistant",
          content: `Nao consegui responder agora: ${message}`,
        },
      ]);
      setPendingAction(null);
    } finally {
      setLoading(false);
    }
  }

  async function confirmAction() {
    if (!pendingAction) return;
    setConfirming(true);

    try {
      const response = await authedFetch("/api/ai/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: {
            type: pendingAction.type,
            confirm: true,
            payload: pendingAction.payload,
          },
        }),
      });

      const data = (await response.json()) as
        | { ok: boolean; activity?: { id: string; descricao?: string } }
        | { error?: string };

      if (!response.ok || !("ok" in data)) {
        throw new Error((data as { error?: string }).error || "Falha ao executar acao");
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-action-${Date.now()}`,
          role: "assistant",
          content: `Acao executada com sucesso. Atividade criada: ${data.activity?.id || "-"}.`,
        },
      ]);
      setPendingAction(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Erro desconhecido";
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-action-error-${Date.now()}`,
          role: "assistant",
          content: `Nao consegui executar a acao: ${message}`,
        },
      ]);
    } finally {
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white    p-5 md:p-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1">
            <p className="text-[11px] uppercase tracking-widest text-blue-700">
              Assistente Operacional
            </p>
            <h1 className="text-2xl md:text-3xl font-semibold flex items-center gap-2">
              <BrainCircuit className="h-7 w-7 text-blue-700" />
              IA da CYPRIAN
            </h1>
            <p className="text-sm text-slate-500 max-w-3xl">
              Responde com dados da plataforma e pode executar acoes com confirmacao.
            </p>
          </div>
          <div className="text-xs text-slate-500 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            Usuario: <span className="text-slate-900">{profile?.name || "Operador"}</span>
          </div>
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
        <SignalMetric label="Sinais recentes" value={String(signalSummary.totalSignals || 0)} icon={Activity} />
        <SignalMetric label="Handoffs" value={String(signalSummary.handoffs || 0)} icon={Handshake} />
        <SignalMetric label="Propostas" value={String(signalSummary.proposalSignals || 0)} icon={HandCoins} />
        <SignalMetric label="Agendamentos" value={String(signalSummary.scheduleSignals || 0)} icon={CalendarClock} />
        <SignalMetric label="Recomendacoes" value={String(signalSummary.recommendationSignals || 0)} icon={Lightbulb} />
        <SignalMetric label="Tenants ativos" value={String(signalSummary.activeTenants || 0)} icon={Sparkles} />
      </section>

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
        <SignalMetric label="Custo estimado no mes" value={`US$ ${Number(usageCurrentMonth.estimatedCostUsd || 0).toFixed(2)}`} icon={HandCoins} />
        <SignalMetric label="Execucoes no mes" value={String(usageCurrentMonth.runs || 0)} icon={Bot} />
        <SignalMetric label="Custo ultimos 7 dias" value={`US$ ${Number(usageLast7Days.estimatedCostUsd || 0).toFixed(2)}`} icon={Activity} />
        <SignalMetric label="Tokens ultimos 7 dias" value={String((Number(usageLast7Days.inputTokens || 0) + Number(usageLast7Days.outputTokens || 0)).toLocaleString("pt-BR"))} icon={BrainCircuit} />
        <SignalMetric label="Backlog IA" value={String(jobOverview.backlog || 0)} icon={Send} />
        <SignalMetric label="Tenants em risco" value={String(jobOverview.highRiskTenants || 0)} icon={Loader2} />
      </section>

      <section className="grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Worker health</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">Saude do worker de IA</h2>
            </div>
            <span className={`rounded-full border px-2.5 py-1 text-[11px] ${
              workerHealth.status === "healthy"
                ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-700"
                : workerHealth.status === "degraded"
                  ? "border-amber-400/25 bg-amber-500/10 text-amber-700"
                  : "border-rose-400/25 bg-rose-500/10 text-rose-700"
            }`}>
              {humanizeWorkerStatus(workerHealth.status)}
            </span>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <MiniPill label="backlog" value={jobOverview.backlog || 0} tone="blue" />
            <MiniPill label="throughput hoje" value={jobOverview.throughputToday || 0} tone="emerald" />
            <MiniPill label="retry hoje" value={toPercentNumber(jobOverview.retryRateToday)} tone="amber" />
            <MiniPill label="dead letter" value={toPercentNumber(jobOverview.deadLetterRateToday)} tone="violet" />
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <p>Ultimo heartbeat: <span className="text-slate-900">{formatDateTime(workerHealth.lastHeartbeatAt)}</span></p>
              <p className="mt-2">Ultimo sucesso: <span className="text-slate-900">{formatDateTime(workerHealth.lastSuccessAt)}</span></p>
              <p className="mt-2">Ultima falha: <span className="text-slate-900">{formatDateTime(workerHealth.lastFailureAt)}</span></p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <p>Ultima duracao: <span className="text-slate-900">{formatDurationMs(workerHealth.lastDurationMs)}</span></p>
              <p className="mt-2">Tenants stale: <span className="text-slate-900">{jobOverview.staleTenants || 0}</span></p>
              <p className="mt-2">Ultimo codigo: <span className="text-slate-900">{workerHealth.lastErrorCode || "-"}</span></p>
            </div>
          </div>

          {workerHealth.lastErrorMessage ? (
            <div className="mt-4 rounded-xl border border-rose-400/20 bg-rose-500/10 p-3 text-sm text-rose-700">
              {workerHealth.lastErrorMessage}
            </div>
          ) : null}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Risk cards</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">Alertas operacionais acionaveis</h2>
            </div>
            <div className="text-xs text-slate-500">{filteredRiskCards.length} alerta(s)</div>
          </div>

          <div className="mt-4 space-y-3">
            {filteredRiskCards.length ? filteredRiskCards.map((item) => (
              <div key={item.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      tenant {item.tenantId} · ultima ocorrencia {formatDateTime(item.lastOccurredAt)}
                    </p>
                  </div>
                  <span className={`rounded-full px-2 py-1 text-[11px] ${severityBadgeClass(item.severity)}`}>
                    {item.severity}
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-700">{item.detail}</p>
                <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-500">
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">
                    ocorrencias: {item.occurrences || 1}
                  </span>
                  {item.errorCode ? (
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">
                      error: {item.errorCode}
                    </span>
                  ) : null}
                  {item.reasonCode ? (
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">
                      reason: {item.reasonCode}
                    </span>
                  ) : null}
                </div>
              </div>
            )) : (
              <p className="text-sm text-slate-500">Nenhum alerta aberto no recorte atual.</p>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Tenants em risco</p>
            <h2 className="mt-1 text-lg font-semibold text-slate-900">Backlog, throughput e falhas por tenant</h2>
          </div>
          <div className="text-xs text-slate-500">{filteredRiskTenants.length} tenant(s) critico(s)</div>
        </div>

        <div className="mt-4 space-y-3">
          {filteredRiskTenants.length ? filteredRiskTenants.slice(0, 8).map((tenant) => (
            <div key={tenant.tenantId} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900">{tenant.tenantName}</p>
                    <span className={`rounded-full px-2 py-1 text-[11px] ${
                      tenant.riskLevel === "high"
                        ? "border border-rose-400/25 bg-rose-500/10 text-rose-700"
                        : "border border-amber-400/25 bg-amber-500/10 text-amber-700"
                    }`}>
                      {tenant.riskLevel}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    tenant {tenant.tenantId} · ultima ocorrencia {formatDateTime(tenant.lastOccurrenceAt)}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  <MiniPill label="backlog" value={tenant.backlog} tone="blue" />
                  <MiniPill label="throughput" value={tenant.throughputToday} tone="emerald" />
                  <MiniPill label="retry" value={toPercentNumber(tenant.retryRateToday)} tone="amber" />
                  <MiniPill label="dead letter" value={toPercentNumber(tenant.deadLetterRateToday)} tone="violet" />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-700">
                {tenant.riskReasons.map((reason) => (
                  <span key={`${tenant.tenantId}-${reason}`} className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">
                    {humanizeRiskReason(reason)}
                  </span>
                ))}
                {tenant.lastErrorCode ? (
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">
                    erro dominante: {tenant.lastErrorCode}
                  </span>
                ) : null}
              </div>
            </div>
          )) : (
            <p className="text-sm text-slate-500">Nenhum tenant com risco operacional elevado agora.</p>
          )}
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Learning loop</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">O que a IA esta aprendendo</h2>
            </div>
            <div className="text-xs text-slate-500">
              ultimos 14 dias
            </div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <MiniPill label="runs" value={learningSummary.totalRuns || 0} tone="blue" />
            <MiniPill label="conf media" value={learningSummary.avgConfidence || 0} tone="emerald" />
            <MiniPill label="baixa conf" value={learningSummary.lowConfidenceRuns || 0} tone="amber" />
            <MiniPill label="qualidade" value={learningSummary.avgQualityScore || 0} tone="violet" />
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs uppercase tracking-[0.14em] text-slate-500">Objecoes dominantes</p>
              <div className="mt-3 space-y-2">
                {topLearnedObjections.length ? topLearnedObjections.map((item) => (
                  <div key={`obj-${item.key}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                    <span>{item.key}</span>
                    <span className="text-slate-500">{item.count}</span>
                  </div>
                )) : <p className="text-sm text-slate-500">Sem objecoes dominantes ainda.</p>}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs uppercase tracking-[0.14em] text-slate-500">Ofertas mais sugeridas</p>
              <div className="mt-3 space-y-2">
                {topLearnedOffers.length ? topLearnedOffers.map((item) => (
                  <div key={`offer-${item.key}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                    <span>{item.key}</span>
                    <span className="text-slate-500">{item.count}</span>
                  </div>
                )) : <p className="text-sm text-slate-500">Sem ofertas dominantes ainda.</p>}
              </div>
            </div>
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Sinais internos</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">O que a IA pediu para o time</h2>
            </div>
            <div className="text-xs text-slate-500">tempo real operacional</div>
          </div>
          <div className="mt-4 space-y-3">
            {filteredInternalNotifications.length ? filteredInternalNotifications.slice(0, 8).map((item) => (
              <div key={item.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{item.title}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      tenant {item.tenantId} · lead {item.leadId || "-"} · chat {item.chatId || "-"}
                    </p>
                  </div>
                  <span className={`rounded-full px-2 py-1 text-[11px] ${
                    item.severity === "high"
                      ? "border border-rose-400/25 bg-rose-500/10 text-rose-700"
                      : item.severity === "warning"
                        ? "border border-amber-400/25 bg-amber-500/10 text-amber-700"
                        : "border border-blue-400/25 bg-blue-500/10 text-blue-700"
                  }`}>
                    {item.severity}
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-700">{item.detail}</p>
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span>{formatDateTime(item.lastOccurredAt || item.createdAt)}</span>
                  {item.errorCode ? <span>error {item.errorCode}</span> : null}
                  {item.reasonCode ? <span>reason {item.reasonCode}</span> : null}
                </div>
              </div>
            )) : <p className="text-sm text-slate-500">Sem notificacoes internas recentes.</p>}
          </div>
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Supervisao da CYPRIAN</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">Tenants com mais sinais da IA</h2>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={selectedTenantId}
                onChange={(event) => setSelectedTenantId(event.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 outline-none"
              >
                <option value="all">Todos os tenants</option>
                {tenantOptions.map((tenant) => (
                  <option key={tenant.tenantId} value={tenant.tenantId}>
                    {tenant.tenantName}
                  </option>
                ))}
              </select>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700">
                {signalsLoading ? "Atualizando..." : `${tenantOptions.length} tenant(s) no radar`}
              </div>
            </div>
          </div>

          {signalsError ? (
            <p className="mt-4 text-sm text-rose-700">{signalsError}</p>
          ) : signalsLoading ? (
            <div className="mt-6 inline-flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Carregando sinais operacionais...
            </div>
          ) : tenantSignals.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">Nenhum sinal recente da IA no recorte atual.</p>
          ) : (
            <div className="mt-4 space-y-3">
              {(selectedTenant ? [selectedTenant] : tenantSignals).map((tenant) => {
                const businessProfile = getBusinessProfile(normalizeBusinessProfileId(tenant.businessProfileId));
                return (
                <div key={tenant.tenantId} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{tenant.tenantName}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Tenant {tenant.tenantId} Â· modo {businessProfile.label}
                      </p>
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      <p>{tenant.totalSignals} sinais</p>
                      <p>{formatDateTime(tenant.lastSignalAt)}</p>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-6">
                    <MiniPill label="handoff" value={tenant.handoffs} tone="amber" />
                    <MiniPill label="proposta" value={tenant.proposalSignals} tone="blue" />
                    <MiniPill label="agenda" value={tenant.scheduleSignals} tone="emerald" />
                    <MiniPill label="qualificacao" value={tenant.qualificationSignals} tone="violet" />
                    <MiniPill label="recomendacao" value={tenant.recommendationSignals || 0} tone="emerald" />
                    <MiniPill label="objecoes" value={tenant.objectionSignals || 0} tone="amber" />
                  </div>
                  {tenant.legacyClientId ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link
                        href={`/admin/clientes/${tenant.legacyClientId}`}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 transition hover:bg-slate-50"
                      >
                        Abrir cliente
                      </Link>
                      <Link
                        href={`/admin/clientes/${tenant.legacyClientId}/portal`}
                        className="rounded-lg border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs text-blue-700 transition hover:bg-blue-500/15"
                      >
                        Abrir portal
                      </Link>
                    </div>
                  ) : null}
                </div>
              )})}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Pulso da inteligencia</p>
            <h2 className="mt-1 text-lg font-semibold text-slate-900">Ultimos sinais</h2>
          </div>

          <div className="mt-4 space-y-3">
            {filteredRecentSignals.length === 0 ? (
              <p className="text-sm text-slate-500">Sem sinais recentes para mostrar.</p>
            ) : (
              filteredRecentSignals.slice(0, 10).map((item) => {
                const businessProfile = getBusinessProfile(normalizeBusinessProfileId(item.businessProfileId));
                return (
                <div key={item.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{item.tenantName}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {humanizeAiNextAction(item.nextAction)} Â· {humanizeDecision(item.decision)} Â· {businessProfile.label}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500">{formatDateTime(item.createdAt)}</span>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    lead {item.leadId || "-"} Â· chat {item.chatId || "-"} Â· {item.provider || "provider"} / {item.model || "model"}
                  </p>
                  {item.plannerIntent || item.responseGoal || item.stateAfter || item.recommendedOffer || item.objectionType || item.commercialTemperature ? (
                    <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-700">
                      {item.plannerIntent ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">intencao: {item.plannerIntent}</span>
                      ) : null}
                      {item.responseGoal ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">objetivo: {item.responseGoal}</span>
                      ) : null}
                      {item.stateAfter ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">estado: {item.stateAfter}</span>
                      ) : null}
                      {item.recommendedOffer ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">oferta: {item.recommendedOffer}</span>
                      ) : null}
                      {item.objectionType ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">objecao: {item.objectionType}</span>
                      ) : null}
                      {item.commercialTemperature ? (
                        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1">temperatura: {item.commercialTemperature}</span>
                      ) : null}
                    </div>
                  ) : null}
                  {item.legacyClientId ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link
                        href={`/admin/clientes/${item.legacyClientId}`}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-700 transition hover:bg-slate-50"
                      >
                        Cliente
                      </Link>
                      <Link
                        href={`/admin/clientes/${item.legacyClientId}/portal`}
                        className="rounded-lg border border-blue-400/20 bg-blue-500/10 px-3 py-1.5 text-[11px] text-blue-700 transition hover:bg-blue-500/15"
                      >
                        Portal
                      </Link>
                    </div>
                  ) : null}
                </div>
              )})
            )}
          </div>

          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs uppercase tracking-wide text-slate-500">Acoes mais frequentes</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {topActions.length === 0 ? (
                <span className="text-xs text-slate-500">Sem recorrencia suficiente ainda.</span>
              ) : (
                topActions.map((action) => (
                  <span
                    key={action.key}
                    className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-700"
                  >
                    {humanizeAiNextAction(action.key)} Â· {action.count}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Custos e provedores</p>
            <h2 className="mt-1 text-lg font-semibold text-slate-900">O que esta gerando uso de IA</h2>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {(usage.providers || []).slice(0, 6).map((item) => (
              <div key={item.provider} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm font-semibold text-slate-900">{item.provider}</p>
                <p className="mt-1 text-xs text-slate-500">{item.runs} execucao(oes)</p>
                <p className="mt-2 text-sm text-emerald-700">US$ {Number(item.estimatedCostUsd || 0).toFixed(4)}</p>
              </div>
            ))}
            {!(usage.providers || []).length ? (
              <p className="text-sm text-slate-500">Sem dados de custo suficientes ainda. As novas execucoes vao alimentar este painel.</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-slate-500">Tenants com maior consumo</p>
            <h2 className="mt-1 text-lg font-semibold text-slate-900">Onde a IA esta pesando mais</h2>
          </div>
          <div className="mt-4 space-y-3">
            {(usage.topTenants || []).slice(0, 8).map((item) => (
              <div key={item.tenantId} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm font-semibold text-slate-900">{item.tenantName}</p>
                <p className="mt-1 text-xs text-slate-500">{item.runs} execucao(oes)</p>
                <p className="mt-2 text-sm text-amber-700">US$ {Number(item.estimatedCostUsd || 0).toFixed(4)}</p>
              </div>
            ))}
            {!(usage.topTenants || []).length ? (
              <p className="text-sm text-slate-500">Ainda nao ha volume suficiente para ranquear tenants por custo.</p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                onClick={() => ask(suggestion)}
                disabled={loading}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-900 hover:bg-slate-50 transition disabled:opacity-60"
              >
                {suggestion}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 h-[430px] overflow-y-auto space-y-3">
            {messages.map((message) => (
              <div
                key={message.id}
                className={`flex gap-2 ${
                  message.role === "assistant" ? "items-start" : "items-start justify-end"
                }`}
              >
                {message.role === "assistant" && (
                  <div className="h-7 w-7 rounded-full bg-blue-500/20 border border-blue-400/30 flex items-center justify-center shrink-0">
                    <Bot className="h-4 w-4 text-blue-700" />
                  </div>
                )}
                <div
                  className={`max-w-[85%] whitespace-pre-line rounded-xl px-3 py-2 text-sm ${
                    message.role === "assistant"
                      ? "bg-slate-50 border border-slate-200 text-slate-900"
                      : "bg-blue-600/20 border border-blue-500/40 text-blue-700"
                  }`}
                >
                  {message.content}
                </div>
                {message.role === "user" && (
                  <div className="h-7 w-7 rounded-full bg-slate-50 border border-slate-200 flex items-center justify-center shrink-0">
                    <User className="h-4 w-4 text-slate-700" />
                  </div>
                )}
              </div>
            ))}
            {loading && (
              <div className="inline-flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                IA consultando dados...
              </div>
            )}
          </div>

          {pendingAction && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 p-3 space-y-2">
              <p className="text-xs uppercase tracking-wide text-emerald-700">
                Acao sugerida (requer confirmacao)
              </p>
              <p className="text-sm text-emerald-700">
                {pendingAction.preview?.title || "Criar atividade"}
              </p>
              <p className="text-xs text-emerald-700">
                {pendingAction.preview?.description || pendingAction.payload?.descricao || "-"}
              </p>
              <div className="flex gap-2">
                <button
                  onClick={confirmAction}
                  disabled={confirming}
                  className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold hover:bg-emerald-500 transition disabled:opacity-50"
                >
                  {confirming ? "Executando..." : "Confirmar acao"}
                </button>
                <button
                  onClick={() => setPendingAction(null)}
                  disabled={confirming}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 hover:bg-slate-50 transition"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) void ask(input);
            }}
            className="rounded-xl border border-slate-200 bg-slate-50 p-2 flex items-center gap-2"
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Pergunte sobre clientes, financeiro, projetos ou peca para criar follow-up..."
              className="flex-1 bg-transparent px-3 py-2 text-sm outline-none placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={!canSend}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold hover:bg-blue-500 transition disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              Enviar
            </button>
          </form>
        </div>

        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-700" />
              O que esta IA ja faz
            </h2>
            <ul className="mt-3 space-y-2 text-xs text-slate-700">
              {capabilities.map((item) => (
                <li key={item} className="leading-relaxed">
                  - {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-50 p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-emerald-700 flex items-center gap-2">
              <Lightbulb className="h-4 w-4" />
              Proximos upgrades
            </h2>
            <ul className="mt-3 space-y-2 text-xs text-emerald-700">
              <li>- Disparo de follow-up no WhatsApp com aprovacao.</li>
              <li>- Resumo diario automatico do CEO.</li>
              <li>- Alertas de risco de churn por cliente.</li>
              <li>- Recomendacao de prioridade por chance de fechamento.</li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}

function formatDateTime(value?: unknown) {
  if (!value) return "Sem data";
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (typeof value === "number") {
    return new Date(value).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return "Sem data";
}

function humanizeDecision(value: "respond" | "ask_more" | "handoff" | "skip") {
  if (value === "respond") return "respondeu";
  if (value === "ask_more") return "qualificou";
  if (value === "handoff") return "escalou";
  return "ignorou";
}

function humanizeWorkerStatus(value?: "healthy" | "degraded" | "down") {
  if (value === "healthy") return "operacional";
  if (value === "degraded") return "degradado";
  return "fora do ideal";
}

function humanizeRiskReason(value: string) {
  if (value === "stale_queue") return "fila parada";
  if (value === "dead_letter_threshold") return "dead-letter acima do limiar";
  if (value === "recurring_auth_failures") return "falha recorrente de auth";
  if (value === "recurring_quota_failures") return "falha recorrente de quota";
  if (value === "retry_rate_elevated") return "retry rate elevado";
  if (value === "dead_letter_rate_elevated") return "dead-letter rate elevado";
  return value || "risco operacional";
}

function severityBadgeClass(value?: string) {
  if (value === "high") return "border border-rose-400/25 bg-rose-500/10 text-rose-700";
  if (value === "warning") return "border border-amber-400/25 bg-amber-500/10 text-amber-700";
  return "border border-blue-400/25 bg-blue-500/10 text-blue-700";
}

function toPercentNumber(value?: number) {
  return Math.round(Number(value || 0) * 100);
}

function formatDurationMs(value?: number) {
  const durationMs = Number(value || 0);
  if (!durationMs) return "-";
  if (durationMs < 1000) return `${durationMs} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function SignalMetric({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Activity;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>
        </div>
        <div className="rounded-xl border border-blue-400/20 bg-blue-500/10 p-2 text-blue-700">
          <Icon className="h-4 w-4" />
        </div>
      </div>
    </div>
  );
}

function MiniPill({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "amber" | "blue" | "emerald" | "violet";
}) {
  const tones: Record<typeof tone, string> = {
    amber: "border-amber-400/20 bg-amber-500/10 text-amber-700",
    blue: "border-blue-400/20 bg-blue-500/10 text-blue-700",
    emerald: "border-emerald-400/20 bg-emerald-500/10 text-emerald-700",
    violet: "border-violet-400/20 bg-violet-500/10 text-violet-700",
  };

  return (
    <div className={`rounded-xl border px-3 py-2 text-xs ${tones[tone]}`}>
      <span className="block uppercase tracking-wide opacity-70">{label}</span>
      <span className="mt-1 block text-sm font-semibold">{value}</span>
    </div>
  );
}


