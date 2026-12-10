import { agendaDateKey } from "./agenda-calendar";
import { commercialReportRange } from "./client-report-summary";
import { activityDateIso } from "./crm-activity";
import { companyDateKeyFormatter, DEFAULT_COMPANY_TIME_ZONE } from "./company-time-zone";

const reportsPath = "/cliente/painel/relatorios";

export type DailyReportHistoryEntry = {
  dateKey: string;
  wonDeals?: number;
};

export type DailyReportHistory = {
  today: string;
  entries: DailyReportHistoryEntry[];
};

export function dailyReportDate(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export function todayForDailyReport(now: Date, timezone = DEFAULT_COMPANY_TIME_ZONE) {
  try {
    const date = companyDateKeyFormatter(timezone)(now);
    return dailyReportDate(date) || agendaDateKey(now);
  } catch {
    return agendaDateKey(now);
  }
}

function dailyReportQuery(tenantId?: string, range?: string | null) {
  const query = new URLSearchParams();
  if (tenantId) query.set("tenantId", tenantId);
  const reportRange = commercialReportRange(range ?? null);
  if (reportRange !== 30) query.set("rangeDays", String(reportRange));
  return query;
}

export function dailyReportHref(tenantId?: string, range?: string | null, date?: string | null, fromHistory = false) {
  const query = dailyReportQuery(tenantId, range);
  const reportDate = dailyReportDate(date);
  if (reportDate && fromHistory) query.set("from", "fechamentos");
  return `${reportsPath}${reportDate ? `/dia/${reportDate}` : ""}${query.size ? `?${query}` : ""}`;
}

export function dailyReportHistoryHref(tenantId?: string, range?: string | null, selected?: string | null) {
  const query = dailyReportQuery(tenantId, range);
  const selectedDate = dailyReportDate(selected);
  if (selectedDate) query.set("day", selectedDate);
  return `${reportsPath}/fechamentos${query.size ? `?${query}` : ""}`;
}

export function dailyReportDays(today: string, length: number) {
  if (!dailyReportDate(today)) return [];
  const anchor = new Date(`${today}T00:00:00Z`);
  return Array.from({ length }, (_, index) => {
    const day = new Date(anchor);
    day.setUTCDate(day.getUTCDate() - index);
    return day.toISOString().slice(0, 10);
  });
}

type DeliveryState = { sendStatus?: string; sentAt?: unknown; updatedAt?: unknown; dataUpdatedAt?: unknown; deliveryUpdatedAt?: unknown };
export type DailyReportAttempt = { sent: string | null; revision: string | null; id?: string };

export function dailyReportTimestamp(value: unknown) {
  if (value && typeof value === "object") {
    const fields = value as { _seconds?: number; seconds?: number; _nanoseconds?: number; nanoseconds?: number };
    const seconds = fields._seconds ?? fields.seconds;
    const nanos = fields._nanoseconds ?? fields.nanoseconds ?? 0;
    if (typeof seconds === "number") {
      const date = new Date(seconds * 1000 + nanos / 1e6);
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
  }
  return activityDateIso(value);
}

export function dailyReportAttempt(report: DeliveryState): DailyReportAttempt {
  return { sent: dailyReportTimestamp(report.sentAt), revision: dailyReportTimestamp(report.deliveryUpdatedAt ?? (report.dataUpdatedAt ? null : report.updatedAt)) };
}

export function readDailyReportAttempt(value: string | null) {
  if (!value) return null;
  try {
    const data = JSON.parse(value) as DailyReportAttempt | null;
    if (data && [data.sent, data.revision].every(field => field === null || typeof field === "string")
      && (data.id === undefined || typeof data.id === "string")) return data;
  } catch { /* A malformed marker cannot confirm an attempt. */ }
  return null;
}

export function reconcileDailyReportAttempt(before: DailyReportAttempt, report: DeliveryState) {
  const current = dailyReportAttempt(report);
  if (current.sent && (!before.sent || current.sent > before.sent)) return "sent";
  if (report.sendStatus === "failed" && current.revision && (!before.revision || current.revision > before.revision)) return "failed";
  return "unknown";
}

export function dailyReportSendError(value?: string) {
  if (value === "daily_report_disabled") return "Ative o envio do resumo diário nos dados da empresa.";
  if (value === "owner_phone_missing") return "Cadastre o WhatsApp do responsável nos dados da empresa.";
  if (value === "daily_report_destination_changed") return "O destinatário ou o modelo mudou. Atualize os dados e confira a prévia antes de enviar.";
  if (value === "daily_report_review_required") return "O fechamento mudou. Confira a versão atual antes de enviar.";
  if (value === "daily_report_in_progress") return "Outra tentativa está em andamento. Confira o resultado antes de enviar novamente.";
  if (value === "daily_report_channel_unavailable" || value?.toLowerCase().includes("canal whatsapp ativo")) return "Conecte um canal de WhatsApp para enviar o resumo.";
  return "Não foi possível enviar o resumo. Confira o canal de WhatsApp e tente novamente.";
}
