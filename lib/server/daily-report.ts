import { FieldValue } from "firebase-admin/firestore";
import { financePaymentDate, financeReceivedValue } from "@/lib/asaas-payment-amounts";
import { createHash, randomUUID } from "node:crypto";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { normalizePhoneBR } from "@/app/lib/server/phone";
import {
  getWhatsAppChannelForTenant,
} from "@/app/lib/server/whatsapp-channel";
import { getTenantSettings, type TenantSettings } from "@/lib/server/tenant";
import { getWhatsAppMessagingProvider } from "@/lib/server/messaging/registry";
import { companyDateKeyFormatter, resolveCompanyTimeZone } from "@/lib/company-time-zone";
import { commercialHref } from "@/lib/client-commercial-navigation";
import { isActiveCommercialOpportunity, isHotCommercialOpportunity } from "@/lib/crm-commercial-record";
import { isOpenUnassignedConversation } from "@/lib/commercial-record-access";
import { dailyReportDate, dailyReportTimestamp, todayForDailyReport, type DailyReportHistory } from "@/lib/client-daily-report";

export type DailyReportTone = "success" | "warning" | "danger" | "info" | "neutral" | "ai";

export type DailyReportMetric = {
  id: string;
  label: string;
  value: number;
  detail?: string;
  tone: DailyReportTone;
};

export type DailyReportAction = {
  id: string;
  title: string;
  description: string;
  href: string;
  tone: DailyReportTone;
};

export type DailyReportDoc = {
  id: string;
  tenantId: string;
  dateKey: string;
  timezone: string;
  title: string;
  summaryText: string;
  whatsappText: string;
  ownerPhone: string;
  ownerName: string;
  reportUrl: string;
  metrics: DailyReportMetric[];
  highlights: string[];
  alerts: DailyReportAction[];
  tomorrowPlan: DailyReportAction[];
  createdAt?: unknown;
  updatedAt?: unknown;
  sentAt?: unknown;
  dataUpdatedAt?: unknown;
  deliveryUpdatedAt?: unknown;
  sentReportDataAt?: unknown;
  sentRecipientName?: string;
  sentRecipientLastFour?: string;
  sendStatus?: "not_sent" | "sent" | "failed";
  sendError?: string;
  templateName?: string;
  templateLanguage?: string;
};

type Row = { id: string } & Record<string, unknown>;

const DEFAULT_TEMPLATE_NAME = "fechamento_dia_altum";
const DEFAULT_TEMPLATE_LANGUAGE = "pt_BR";
const DELIVERY_LOCK_MS = 2 * 60_000;

function dailyReportPlanText(plan: DailyReportAction[]) {
  return plan.slice(0, 3).map(item => item.title).join(" · ") || "Sem ações previstas para o próximo dia.";
}

function dailyReportReview(report: DailyReportDoc) {
  return createHash("sha256").update(JSON.stringify([
    report.tenantId, report.dateKey, report.timezone, report.whatsappText, report.summaryText,
    report.ownerName, report.ownerPhone, report.templateName, report.templateLanguage,
    dailyReportTimestamp(report.dataUpdatedAt), dailyReportTimestamp(report.sentAt), dailyReportTimestamp(report.deliveryUpdatedAt),
  ])).digest("hex");
}

export function dailyReportView(report: DailyReportDoc, canSend: boolean) {
  const { tenantId, dateKey, timezone, summaryText, whatsappText, metrics, highlights, alerts, tomorrowPlan, sendStatus,
    sentAt, sendError, updatedAt, dataUpdatedAt, deliveryUpdatedAt, sentReportDataAt } = report;
  const ownerLastFour = report.ownerPhone?.replace(/\D/g, "").slice(-4);
  return { tenantId, dateKey, timezone, summaryText, whatsappText, metrics, highlights, alerts, tomorrowPlan, sendStatus,
    sentAt, sendError: dailyReportPublicError(sendError), updatedAt, dataUpdatedAt, deliveryUpdatedAt, sentReportDataAt,
    ...(canSend ? { ownerName: report.ownerName, ownerLastFour, sendReview: dailyReportReview(report),
      sentRecipientName: report.sentRecipientName, sentRecipientLastFour: report.sentRecipientLastFour } : {}),
  };
}

export function dailyReportPublicError(error?: string) {
  if (!error || error === "owner_phone_missing" || error === "daily_report_channel_unavailable") return error;
  return error.toLowerCase().includes("canal whatsapp ativo") ? "daily_report_channel_unavailable" : "daily_report_send_failed";
}

function clean(value: unknown, max = 240) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function toNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toDate(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: () => Date }).toDate === "function"
  ) {
    const date = (value as { toDate: () => Date }).toDate();
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (
    typeof value === "object" &&
    value &&
    "_seconds" in value &&
    typeof (value as { _seconds?: number })._seconds === "number"
  ) {
    return new Date((value as { _seconds: number })._seconds * 1000);
  }
  if (typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function isOpenStatus(value: unknown) {
  const status = clean(value, 40).toLowerCase();
  return status !== "resolved" && status !== "archived" && status !== "done" && status !== "cancelled" && status !== "canceled";
}

function formatMoney(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDatePt(dateKey: string) {
  const [year, month, day] = dateKey.split("-");
  if (!year || !month || !day) return dateKey;
  return `${day}/${month}/${year}`;
}

function reportDocId(tenantId: string, dateKey: string) {
  return `${tenantId}_${dateKey}`;
}

async function readRows(collectionName: string, tenantId: string, limit = 800): Promise<Row[]> {
  const snap = await adminDb.collection(collectionName).where("tenantId", "==", tenantId).limit(limit).get();
  return snap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Record<string, unknown>) }));
}

function resolveDailyReportSettings(settings: TenantSettings | null) {
  const dailyReport =
    settings?.dailyReport && typeof settings.dailyReport === "object"
      ? (settings.dailyReport as Record<string, unknown>)
      : {};
  const ai = settings?.ai && typeof settings.ai === "object" ? settings.ai : {};

  return {
    enabled: dailyReport.enabled !== false,
    ownerName:
      clean(dailyReport.ownerName, 140) ||
      clean(settings?.responsibleName, 140) ||
      clean(settings?.ownerName, 140) ||
      clean(settings?.contactName, 140) ||
      "Dono da operacao",
    ownerPhone: normalizePhoneBR(
      clean(dailyReport.ownerPhone, 40) ||
        clean(settings?.responsiblePhone, 40) ||
        clean(settings?.phone, 40) ||
        clean(ai.responsiblePhone, 40)
    ),
    sendHour: clean(dailyReport.sendHour, 5) || "18:30",
    templateName: clean(dailyReport.templateName, 120) || DEFAULT_TEMPLATE_NAME,
    templateLanguage: clean(dailyReport.templateLanguage, 24) || DEFAULT_TEMPLATE_LANGUAGE,
  };
}

function parseHourMinute(value: unknown) {
  const raw = clean(value, 5);
  const match = raw.match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function localMinutesFor(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value || 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value || 0);
  return (hour % 24) * 60 + minute;
}

export function shouldRunDailyReportNow(input: {
  settings: TenantSettings | null;
  now?: Date;
  windowMinutes?: number;
}) {
  const settings = input.settings;
  const dailySettings = resolveDailyReportSettings(settings);
  if (!dailySettings.enabled) return false;

  const timezone = resolveCompanyTimeZone(settings?.timezone);
  const targetMinutes = parseHourMinute(dailySettings.sendHour) ?? parseHourMinute("18:30");
  if (targetMinutes === null) return false;

  const currentMinutes = localMinutesFor(input.now || new Date(), timezone);
  const elapsedMinutes = currentMinutes - targetMinutes;
  const windowMinutes = Math.max(1, Math.min(120, Math.round(input.windowMinutes || 35)));
  return elapsedMinutes >= 0 && elapsedMinutes < windowMinutes;
}

function buildReportUrl(tenantId: string, dateKey: string) {
  const baseUrl = clean(process.env.NEXT_PUBLIC_SITE_URL, 240).replace(/\/+$/, "");
  const path = `/cliente/painel/relatorios/dia/${dateKey}?${new URLSearchParams({ tenantId })}`;
  return baseUrl ? `${baseUrl}${path}` : path;
}

export async function listTenantsForDailyReports(limit = 100) {
  const snap = await adminDb.collection("tenant_settings").limit(Math.max(1, Math.min(300, limit))).get();
  return snap.docs
    .map((doc) => ({
      tenantId: doc.id,
      settings: { tenantId: doc.id, ...(doc.data() as Record<string, unknown>) } as TenantSettings,
    }))
    .filter((item) => resolveDailyReportSettings(item.settings).enabled);
}

export async function getDailyReport(tenantId: string, dateKey: string) {
  const snap = await adminDb.collection("tenant_daily_reports").doc(reportDocId(tenantId, dateKey)).get();
  const row = snap.data();
  if (!row || row.tenantId !== tenantId || row.dateKey !== dateKey) return null;
  return { ...row, id: snap.id } as DailyReportDoc;
}

export async function getDailyReportHistory(tenantId: string, limit: number): Promise<DailyReportHistory> {
  const settings = await getTenantSettings(tenantId);
  const today = todayForDailyReport(new Date(), resolveCompanyTimeZone(settings?.timezone));
  const saved = await adminDb.collection("tenant_daily_reports").where("tenantId", "==", tenantId)
    .where("dateKey", "<=", today).orderBy("dateKey", "desc").limit(limit)
    .select("dateKey", "metrics").get();
  const entries = saved.docs.flatMap(doc => {
    const report = doc.data() as DailyReportDoc;
    if (!dailyReportDate(report.dateKey) || doc.id !== reportDocId(tenantId, report.dateKey)) return [];
    const wonDeals = report.metrics?.find(metric => metric.id === "won_deals")?.value;
    return [{ dateKey: report.dateKey,
      ...(typeof wonDeals === "number" && Number.isFinite(wonDeals) && wonDeals >= 0 ? { wonDeals } : {}) }];
  });
  return { today, entries };
}

export async function generateDailyReport(input: {
  tenantId: string;
  dateKey?: string;
  persist?: boolean;
  onlyIfMissing?: boolean;
}) {
  const tenantId = clean(input.tenantId, 160);
  if (!tenantId) throw new Error("tenantId obrigatorio.");

  const settings = await getTenantSettings(tenantId);
  const timezone = resolveCompanyTimeZone(settings?.timezone);
  const companyDateKey = companyDateKeyFormatter(timezone);
  const dateKey = clean(input.dateKey, 10) || companyDateKey(new Date());
  const tomorrow = new Date(`${dateKey}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowKey = Number.isFinite(tomorrow.getTime()) ? tomorrow.toISOString().slice(0, 10) : "";
  const isOnDay = (value: unknown, day = dateKey) => {
    // Calendar-only values already identify a day; treating them as midnight
    // UTC shifts the bank's payment day backwards in western time zones.
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value === day;
    const date = toDate(value);
    return date !== null && Number.isFinite(date.getTime()) && companyDateKey(date) === day;
  };
  const dailySettings = resolveDailyReportSettings(settings);

  const [chats, messages, leads, tasks, appointments, budgets, finance, aiLogs, jobs, submissions] = await Promise.all([
    readRows("chats", tenantId, 900),
    readRows("messages", tenantId, 1600),
    readRows("leads", tenantId, 900),
    readRows("lead_tasks", tenantId, 900),
    readRows("appointments", tenantId, 500),
    readRows("orcamentos", tenantId, 500),
    readRows("financeiro", tenantId, 700),
    readRows("ai_logs", tenantId, 1000),
    readRows("jobs", tenantId, 900),
    readRows("capture_submissions", tenantId, 500),
  ]);

  const messagesToday = messages.filter((item) => isOnDay(item.createdAt));
  const agentMessages = messagesToday.filter((item) => clean(item.sender, 40) === "agent").length;
  const clientMessages = messagesToday.filter((item) => clean(item.sender, 40) === "client").length;
  const botMessages = messagesToday.filter((item) => ["bot", "ai"].includes(clean(item.sender, 40))).length;
  const chatsTouched = chats.filter((item) => isOnDay(item.updatedAt || item.lastMessageTime));
  const openChats = chats.filter((item) => isOpenStatus(item.status));
  const waitingChats = openChats.filter((item) => {
    const clientAt = toDate(item.lastClientMessageAt);
    const agentAt = toDate(item.lastAgentMessageAt);
    return item.isGroup !== true && Boolean(clientAt && (!agentAt || agentAt.getTime() < clientAt.getTime()));
  });
  const slaBreached = waitingChats.filter((item) => {
    const dueAt = toDate(item.slaDueAt);
    return Boolean(dueAt && dueAt.getTime() <= Date.now());
  });
  const unassigned = openChats.filter(isOpenUnassignedConversation);
  const assignedWaiting = waitingChats.filter(item => item.queueStatus === "assigned_waiting");

  const newLeads = leads.filter((item) => isOnDay(item.createdAt));
  const activeLeads = leads.filter(isActiveCommercialOpportunity);
  const hotLeads = leads.filter(isHotCommercialOpportunity);
  const stageEvents = leads.flatMap((lead) => {
    const timeline = Array.isArray(lead.timeline) ? lead.timeline : [];
    return timeline.filter((event) => event && typeof event === "object") as Row[];
  }).filter((event) => {
    const text = `${clean(event.title, 120)} ${clean(event.type, 80)} ${clean(event.detail, 180)}`.toLowerCase();
    return isOnDay(event.createdAt) && /(etapa|stage|pipeline|kanban|mov)/.test(text);
  });

  const tasksToday = tasks.filter((item) => isOnDay(item.createdAt || item.updatedAt));
  const doneTasksToday = tasks.filter((item) => clean(item.status, 40) === "done" && isOnDay(item.updatedAt || item.completedAt));
  const overdueTasks = tasks.filter((item) => {
    if (clean(item.status, 40) === "done") return false;
    const dueAt = toDate(item.dueAt);
    return Boolean(dueAt && dueAt.getTime() < Date.now());
  });
  const tomorrowTasks = tasks.filter((item) => clean(item.status, 40) !== "done" && isOnDay(item.dueAt, tomorrowKey));
  const tomorrowAppointments = appointments.filter((item) =>
    ["scheduled", "confirmed"].includes(clean(item.status, 40) || "scheduled") && isOnDay(item.startAt, tomorrowKey));

  const budgetsToday = budgets.filter((item) => isOnDay(item.createdAt || item.updatedAt));
  const openBudgets = budgets.filter((item) => {
    const status = clean(item.status, 40).toLowerCase();
    return status !== "aprovado" && status !== "approved" && status !== "recusado" && status !== "rejected" && status !== "cancelado";
  });
  const openBudgetValue = openBudgets.reduce((sum, item) => sum + toNumber(item.valorTotal || item.total || item.value), 0);
  const paidRevenueToday = finance
    .filter((item) => ["paid", "pago", "recebido"].includes(clean(item.status, 40).toLowerCase()) && clean(item.tipo, 40).toLowerCase() !== "despesa" && item.contractAutoBilling !== true && item.paymentPurpose !== "platform_billing" &&
      isOnDay(financePaymentDate(item)))
    .reduce((sum, item) => sum + financeReceivedValue({ ...item, valor: item.valor ?? item.value }), 0);
  const pendingRevenue = finance
    .filter((item) => ["pending", "pendente", "aberto"].includes(clean(item.status, 40).toLowerCase()) && clean(item.tipo, 40).toLowerCase() !== "despesa" && item.contractAutoBilling !== true && item.paymentPurpose !== "platform_billing")
    .reduce((sum, item) => sum + toNumber(item.valor || item.value), 0);

  const aiLogsToday = aiLogs.filter((item) => isOnDay(item.createdAt || item.updatedAt));
  const aiResponses = aiLogsToday.filter((item) => clean(item.decision, 40) === "respond").length;
  const aiHandoffs = aiLogsToday.filter((item) => clean(item.decision, 40) === "handoff").length;
  const aiJobsToday = jobs.filter((item) => String(item.type || "").includes("ai") && isOnDay(item.updatedAt || item.createdAt));
  const failedAiJobs = aiJobsToday.filter((item) => ["failed", "dead_letter"].includes(clean(item.status, 40))).length;
  const submissionsToday = submissions.filter((item) => isOnDay(item.createdAt || item.submittedAt));

  const metrics: DailyReportMetric[] = [
    { id: "conversations", label: "Conversas movimentadas", value: chatsTouched.length, detail: `${agentMessages} respostas do time`, tone: "success" },
    { id: "new_leads", label: "Novos leads", value: newLeads.length + submissionsToday.length, detail: `${activeLeads.length} oportunidades ativas`, tone: "info" },
    { id: "stage_moves", label: "Avanços no funil", value: stageEvents.length, detail: "Mudanças de etapa registradas", tone: "info" },
    { id: "tasks_done", label: "Tarefas concluidas", value: doneTasksToday.length, detail: `${overdueTasks.length} vencidas`, tone: overdueTasks.length ? "warning" : "success" },
    { id: "proposals", label: "Propostas criadas", value: budgetsToday.length, detail: `${formatMoney(openBudgetValue)} em aberto`, tone: "ai" },
    { id: "ai_activity", label: "Acoes da IA", value: aiResponses + botMessages, detail: `${aiHandoffs} escaladas humanas`, tone: "ai" },
  ];
  if (leads.length < 900) {
    metrics.push({ id: "won_deals", label: "Oportunidades ganhas", value: leads.filter(item => isOnDay(item.wonAt)).length, tone: "success" });
  }

  const highlights = [
    `${chatsTouched.length} conversa(s) movimentadas e ${clientMessages} mensagem(ns) de cliente no dia.`,
    `${newLeads.length + submissionsToday.length} novo(s) lead(s) e ${hotLeads.length} oportunidade(s) quente(s) ativas.`,
    `${budgetsToday.length} proposta(s) criada(s), com ${formatMoney(openBudgetValue)} em propostas abertas.`,
    `${tasksToday.length} tarefa(s) criada(s), ${doneTasksToday.length} concluida(s) e ${formatMoney(paidRevenueToday)} recebido no dia.`,
    `${formatMoney(pendingRevenue)} seguem pendentes no financeiro comercial.`,
    `A IA apoiou ${aiResponses + botMessages} resposta(s) e escalou ${aiHandoffs} caso(s) para humano.`,
  ];

  const alerts: DailyReportAction[] = [];
  if (slaBreached.length > 0) {
    alerts.push({
      id: "sla",
      title: "Conversas com prazo de resposta vencido",
      description: `${slaBreached.length} ${slaBreached.length === 1 ? "conversa passou" : "conversas passaram"} do prazo de resposta.`,
      href: commercialHref("inbox", { tenantId, inboxQueue: "sla_breached" }),
      tone: "danger",
    });
  }
  if (unassigned.length > 0) {
    alerts.push({
      id: "unassigned",
      title: "Conversas sem responsável",
      description: `${unassigned.length} ${unassigned.length === 1 ? "conversa precisa" : "conversas precisam"} de um responsável.`,
      href: commercialHref("inbox", { tenantId, inboxQueue: "unassigned" }),
      tone: "warning",
    });
  }
  if (overdueTasks.length > 0) {
    alerts.push({
      id: "overdue_tasks",
      title: "Retornos vencidos",
      description: `${overdueTasks.length} ${overdueTasks.length === 1 ? "tarefa passou" : "tarefas passaram"} do prazo.`,
      href: commercialHref("agenda", { tenantId, view: "overdue", calendar: "list" }),
      tone: "warning",
    });
  }
  if (failedAiJobs > 0) {
    alerts.push({
      id: "ai_failures",
      title: "IA com falhas para revisar",
      description: `${failedAiJobs} execucao(oes) da IA falharam ou foram para dead-letter.`,
      href: "/cliente/painel/logs",
      tone: "danger",
    });
  }
  if (openBudgets.length > 0) {
    alerts.push({
      id: "open_budgets",
      title: "Propostas para acompanhar",
      description: `${openBudgets.length} proposta(s) abertas somam ${formatMoney(openBudgetValue)}.`,
      href: "/cliente/painel/comercial",
      tone: "info",
    });
  }

  const tomorrowPlan: DailyReportAction[] = [];
  if (assignedWaiting.length) {
    tomorrowPlan.push({
      id: "reply_waiting",
      title: "Responder clientes na fila",
      description: `${assignedWaiting.length} ${assignedWaiting.length === 1 ? "conversa aguarda" : "conversas aguardam"} a resposta da equipe.`,
      href: commercialHref("inbox", { tenantId, inboxQueue: "assigned_waiting" }),
      tone: "warning",
    });
  }
  if (hotLeads.length) {
    tomorrowPlan.push({
      id: "hot_leads",
      title: "Priorizar oportunidades quentes",
      description: `${hotLeads.length} ${hotLeads.length === 1 ? "oportunidade quente está ativa" : "oportunidades quentes estão ativas"} na carteira.`,
      href: commercialHref("crm", { tenantId, view: "list", crmFocus: "hot" }),
      tone: "info",
    });
  }
  if (tomorrowTasks.length || tomorrowAppointments.length) {
    const [onlyTask] = tomorrowTasks;
    const [onlyAppointment] = tomorrowAppointments;
    const target = tomorrowTasks.length + tomorrowAppointments.length === 1
      ? onlyTask ? { taskId: onlyTask.id } : { appointmentId: onlyAppointment.id }
      : { calendar: "list" as const };
    tomorrowPlan.push({
      id: "tomorrow_tasks",
      title: "Organizar agenda de amanhã",
      description: `${tomorrowTasks.length} ${tomorrowTasks.length === 1 ? "tarefa" : "tarefas"} e ${tomorrowAppointments.length} ${tomorrowAppointments.length === 1 ? "compromisso" : "compromissos"} previstos para amanhã.`,
      href: commercialHref("agenda", { tenantId, ...target }),
      tone: "warning",
    });
  }

  const reportUrl = buildReportUrl(tenantId, dateKey);
  const alertText = alerts.length
    ? alerts.slice(0, 3).map((item) => item.title).join("; ")
    : "Sem alerta critico no fechamento.";
  const planText = dailyReportPlanText(tomorrowPlan);
  const summaryText =
    `Em ${formatDatePt(dateKey)}, a operação registrou ${chatsTouched.length} conversas, ${newLeads.length + submissionsToday.length} leads, ` +
    `${budgetsToday.length} propostas, ${doneTasksToday.length} tarefas feitas e ${aiResponses + botMessages} ações da IA.`;

  const whatsappText = [
    `Fechamento do dia Cyprian - ${formatDatePt(dateKey)}`,
    "",
    summaryText,
    "",
    `Pontos de atenção · ${alertText}`,
    `Plano para amanhã · ${planText}`,
    "",
    `Relatório completo · ${reportUrl}`,
  ].join("\n");

  const doc: DailyReportDoc = {
    id: reportDocId(tenantId, dateKey),
    tenantId,
    dateKey,
    timezone,
    title: `Fechamento do dia - ${formatDatePt(dateKey)}`,
    summaryText,
    whatsappText,
    ownerPhone: dailySettings.ownerPhone,
    ownerName: dailySettings.ownerName,
    reportUrl,
    metrics,
    highlights,
    alerts: alerts.slice(0, 8),
    tomorrowPlan: tomorrowPlan.slice(0, 8),
    sendStatus: "not_sent",
    dataUpdatedAt: new Date().toISOString(),
    templateName: dailySettings.templateName,
    templateLanguage: dailySettings.templateLanguage,
  };

  if (input.persist === false) return doc;
  const ref = adminDb.collection("tenant_daily_reports").doc(doc.id);
  return adminDb.runTransaction(async transaction => {
    const saved = await transaction.get(ref);
    const row = saved.data();
    const existing = row?.tenantId === tenantId && row.dateKey === dateKey ? { ...row, id: doc.id } as DailyReportDoc : undefined;
    if (existing && input.onlyIfMissing) return existing;

    const sendStatus = existing?.sendStatus === "failed" ? "failed"
      : existing?.sentAt || existing?.sendStatus === "sent" ? "sent" : "not_sent";
    const deliveryUpdatedAt = existing?.deliveryUpdatedAt ?? (sendStatus !== "not_sent" ? existing?.updatedAt : undefined);
    const current: DailyReportDoc = {
      ...doc, sendStatus,
      ...(existing?.sentAt ? { sentAt: existing.sentAt } : {}),
      ...(existing?.sentReportDataAt ? { sentReportDataAt: existing.sentReportDataAt } : {}),
      ...(existing?.sentRecipientName ? { sentRecipientName: existing.sentRecipientName } : {}),
      ...(existing?.sentRecipientLastFour ? { sentRecipientLastFour: existing.sentRecipientLastFour } : {}),
      ...(deliveryUpdatedAt ? { deliveryUpdatedAt } : {}),
      ...(existing?.sendError ? { sendError: existing.sendError } : {}),
    };
    transaction.set(ref, {
      ...current,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing?.createdAt ? {} : { createdAt: FieldValue.serverTimestamp() }),
    }, { merge: true });
    return current;
  });
}

export async function sendDailyReportWhatsApp(input: {
  tenantId: string;
  dateKey?: string;
  forceSend?: boolean;
  expectedReview?: string;
  dryRun?: boolean;
}) {
  const tenantId = clean(input.tenantId, 160);
  const settings = await getTenantSettings(tenantId);
  const timezone = resolveCompanyTimeZone(settings?.timezone);
  const dateKey = clean(input.dateKey, 10) || companyDateKeyFormatter(timezone)(new Date());
  const existing = await getDailyReport(tenantId, dateKey);
  if ((existing?.sendStatus === "sent" || existing?.sentAt) && !input.forceSend) {
    return { ok: true, skipped: true, reason: "already_sent", report: existing };
  }

  const report = existing || await generateDailyReport({ tenantId, dateKey, onlyIfMissing: true });
  const dailySettings = resolveDailyReportSettings(settings);
  if (input.expectedReview && (!existing || input.expectedReview !== dailyReportReview(report))) {
    return { ok: false, skipped: true, reason: "daily_report_review_required", report };
  }

  if (input.expectedReview && (dailySettings.ownerPhone !== report.ownerPhone || dailySettings.ownerName !== report.ownerName
    || dailySettings.templateName !== report.templateName || dailySettings.templateLanguage !== report.templateLanguage)) {
    return { ok: false, skipped: true, reason: "daily_report_destination_changed", report };
  }

  if (!dailySettings.enabled) {
    return { ok: true, skipped: true, reason: "daily_report_disabled", report };
  }
  if (input.dryRun) {
    return dailySettings.ownerPhone ? { ok: true, dryRun: true, report }
      : { ok: false, skipped: true, reason: "owner_phone_missing", report };
  }

  const ref = adminDb.collection("tenant_daily_reports").doc(report.id);
  const attemptId = randomUUID();
  const claim = await adminDb.runTransaction(async transaction => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.data() as DailyReportDoc | undefined;
    if (!current || dailyReportReview(current) !== dailyReportReview(report)) {
      return { reason: "daily_report_review_required", report: current || report };
    }
    if (Number(snapshot.get("deliveryLock.expiresAt") || 0) > Date.now()) {
      return { reason: "daily_report_in_progress", report: current };
    }
    transaction.update(ref, { deliveryLock: { id: attemptId, expiresAt: Date.now() + DELIVERY_LOCK_MS } });
    return { reason: null, report: current };
  });
  if (claim.reason) return { ok: false, skipped: true, ...claim };

  async function finish(fields: Record<string, unknown>) {
    const committed = await adminDb.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (snapshot.get("deliveryLock.id") !== attemptId) return false;
      transaction.update(ref, {
        ...fields, deliveryLock: FieldValue.delete(), deliveryUpdatedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    });
    if (!committed) throw new Error("daily_report_confirmation_missing");
    return await getDailyReport(tenantId, dateKey) || report;
  }

  if (!dailySettings.ownerPhone) {
    const current = await finish({ sendStatus: "failed", sendError: "owner_phone_missing" });
    return { ok: false, skipped: true, reason: "owner_phone_missing", report: current };
  }

  let payload: unknown;
  try {
    const channel = await getWhatsAppChannelForTenant(tenantId, { allowAgencyFallback: false });
    if (!channel) {
      throw new Error("Canal WhatsApp ativo nao configurado para este tenant.");
    }

    const provider = getWhatsAppMessagingProvider(channel);
    const bodyParams = [
        dailySettings.ownerName,
        formatDatePt(dateKey),
        report.summaryText,
        report.alerts.length ? report.alerts.slice(0, 3).map((item) => item.title).join("; ") : "Sem alerta critico.",
        dailyReportPlanText(report.tomorrowPlan),
        report.reportUrl,
      ];
    payload = provider.supportsTemplates
      ? await provider.sendTemplate({
          to: dailySettings.ownerPhone,
          templateName: dailySettings.templateName,
          languageCode: dailySettings.templateLanguage,
          bodyParams,
        })
      : await provider.sendText({ to: dailySettings.ownerPhone, text: report.whatsappText });

  } catch (error) {
    const message = error instanceof Error ? error.message : "daily_report_send_failed";
    const current = await finish({ sendStatus: "failed", sendError: message });
    return { ok: false, sent: false, error: message, report: current };
  }

  const current = await finish({ sendStatus: "sent", sendError: "", sentAt: FieldValue.serverTimestamp(),
    sentReportDataAt: report.dataUpdatedAt ?? null, sentRecipientName: dailySettings.ownerName,
    sentRecipientLastFour: dailySettings.ownerPhone.slice(-4), whatsappPayload: payload ?? null });
  return { ok: true, sent: true, report: current };
}

export function getDefaultDailyReportConfig(settings: TenantSettings | null) {
  return resolveDailyReportSettings(settings);
}
