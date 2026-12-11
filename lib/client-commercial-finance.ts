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
  asaasEvent?: string | null;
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

type SalesChargeReview = { leadId?: string; type?: string; status?: string; slaState?: string; payload?: { budgetId?: string | null } };

export const ACTIVE_SALES_CHARGE_REVIEW_STATUSES = ["pending_approval", "approved", "executing", "execution_failed"];

export function activeSalesChargeReview(action: SalesChargeReview) {
  return action.type === "review_charge" && action.slaState !== "expired" && ACTIVE_SALES_CHARGE_REVIEW_STATUSES.includes(action.status || "");
}

export function proposalChargeReviews<T extends SalesChargeReview>(actions: T[], proposal?: { id: string; leadId?: string }): T[] {
  if (!proposal?.leadId) return [];
  return actions.filter(action =>
    action.leadId === proposal.leadId && action.payload?.budgetId === proposal.id && activeSalesChargeReview(action));
}

export function commercialFinanceStatus(item: Pick<SalesFinanceRecord, "status" | "asaasChargeId" | "asaasEvent">) {
  const status = item.status?.trim().toLowerCase();
  if (status === "atrasado") return "vencido";
  if (status === "cancelado" && item.asaasChargeId) {
    if (item.asaasEvent === "PAYMENT_REFUNDED") return "estornado";
    if (item.asaasEvent === "PAYMENT_REFUND_IN_PROGRESS") return "estorno_em_andamento";
  }
  return status;
}

export type PostSaleFinanceReview = {
  recordId: string;
  status: "estornado" | "estorno_em_andamento";
  blocksScheduling: boolean;
};

export function postSaleFinanceReviewMessage(review: PostSaleFinanceReview) {
  if (review.status === "estorno_em_andamento") return "O pagamento está com estorno em andamento. Confira a cobrança antes de agendar o pós-venda.";
  return review.blocksScheduling
    ? "O pagamento foi estornado. Confira a cobrança antes de agendar o pós-venda."
    : "Há uma cobrança estornada e outro recebimento confirmado. Confira os lançamentos desta oportunidade.";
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
