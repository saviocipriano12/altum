import { addAgendaDays, agendaDateKey, parseAgendaDate } from "./agenda-calendar";

export type SalesFinanceRecord = {
  id: string;
  tipo?: string;
  status?: string;
  valor?: number;
  vencimento?: string;
  contractDueDate?: unknown;
  dueDate?: unknown;
  asaasSubscriptionId?: string | null;
  contractAutoBilling?: boolean;
  asaasChargeId?: string | null;
  commercialAgentActionId?: string | null;
  orcamentoId?: string | null;
  sourceMutationId?: string;
};

export function isPlatformSubscriptionFinance(
  item: { id: string; asaasSubscriptionId?: unknown; contractAutoBilling?: unknown },
  subscriptionId?: string | null,
) {
  return (item.contractAutoBilling === true && item.id.startsWith("asaas_subscription_")) ||
    Boolean(subscriptionId && item.asaasSubscriptionId === subscriptionId);
}

export function isProviderSalesFinance(item: SalesFinanceRecord) {
  return Boolean(item.asaasChargeId || item.commercialAgentActionId);
}

export function isProjectedProposalRevenue(item: SalesFinanceRecord) {
  return Boolean(item.orcamentoId && !item.asaasChargeId &&
    (item.sourceMutationId || item.id.startsWith("budget_revenue_")));
}

function financeDueDay(item: SalesFinanceRecord) {
  const raw = item.vencimento || item.contractDueDate || item.dueDate;
  if (typeof raw === "string") {
    const date = raw.trim().slice(0, 10);
    return parseAgendaDate(date) ? date : null;
  }
  if (raw && typeof raw === "object") {
    const stamp = raw as { seconds?: number; _seconds?: number };
    const seconds = stamp.seconds ?? stamp._seconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      const date = new Date(seconds * 1000);
      if (Number.isFinite(date.getTime())) return date.toISOString().slice(0, 10);
    }
  }
  return null;
}

export function upcomingSalesCharges<T extends SalesFinanceRecord>(items: T[], today: string, subscriptionId?: string | null) {
  const date = parseAgendaDate(today);
  if (!date) return [];
  const lastDay = agendaDateKey(addAgendaDays(date, 5));
  const upcoming: Array<{ item: T; dueDay: string }> = [];
  for (const item of items) {
    if (item.tipo?.toLowerCase() === "despesa" || item.status?.toLowerCase() !== "pendente" ||
        isPlatformSubscriptionFinance(item, subscriptionId) || isProjectedProposalRevenue(item)) continue;
    const dueDay = financeDueDay(item);
    if (dueDay && dueDay >= today && dueDay <= lastDay) upcoming.push({ item, dueDay });
  }
  return upcoming;
}
