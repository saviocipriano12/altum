export type CommercialReportRange = 7 | 30 | 90;

export function commercialReportRange(value: string | null): CommercialReportRange {
  if (value === "7") return 7;
  if (value === "90") return 90;
  return 30;
}

export function reportNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function reportPercent(value: number | undefined) {
  return value === undefined ? "—" : new Intl.NumberFormat("pt-BR", {
    style: "percent", maximumFractionDigits: 2,
  }).format(value / 100);
}

export function commercialReportSummary(payload?: {
  metrics?: { totalLeads?: number; wonLeads?: number; qualifiedLeads?: number; paidRevenue?: number; conversionRate?: number };
  operations?: { activeChats?: number; awaitingReply?: number; overdueChats?: number; unassignedChats?: number };
}) {
  const metrics = payload?.metrics;
  const operations = payload?.operations;
  const totalLeads = reportNumber(metrics?.totalLeads);
  return {
    paidRevenue: reportNumber(metrics?.paidRevenue),
    totalLeads,
    wonLeads: reportNumber(metrics?.wonLeads),
    qualifiedLeads: reportNumber(metrics?.qualifiedLeads),
    conversion: totalLeads !== undefined && totalLeads > 0 ? reportNumber(metrics?.conversionRate) : undefined,
    activeChats: reportNumber(operations?.activeChats),
    awaitingReply: reportNumber(operations?.awaitingReply),
    overdueChats: reportNumber(operations?.overdueChats),
    unassignedChats: reportNumber(operations?.unassignedChats),
  };
}
