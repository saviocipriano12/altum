export const CAMPAIGN_RANGES = [7, 14, 30, 90] as const;
export type CampaignRange = typeof CAMPAIGN_RANGES[number];
export type CampaignProvider = "meta-ads" | "google-ads";
type CampaignArea = CampaignProvider | "rastreamento" | "overview";

export const campaignProviders = [
  { id: "meta-ads", label: "Meta Ads" },
  { id: "google-ads", label: "Google Ads" },
] as const;

export type CampaignAccountReport = {
  rangeDays?: CampaignRange;
  channels: Array<{ id: string; accountId?: string; ready?: boolean }>;
  reports: Array<{ channelId: string; generatedAt?: string | null; report?: {
    accountId?: string; currency?: string; from?: string; to?: string; totals?: { spend?: number };
  } | null }>;
};

export function campaignRangeDates(range: number, now = new Date()) {
  return { from: new Date(now.getTime() - (range - 1) * 86_400_000).toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
}

export function sameCampaignAccount(provider: CampaignProvider, expected?: string, reported?: string) {
  const expectedId = typeof expected === "string" ? expected.trim() : "";
  const reportedId = typeof reported === "string" ? reported.trim() : "";
  if (provider === "google-ads") {
    const digits = expectedId.replaceAll("-", "");
    return /^\d+$/.test(digits) && digits === reportedId.replaceAll("-", "");
  }
  const account = expectedId.replace(/^act_/i, "");
  return Boolean(account && account === reportedId.replace(/^act_/i, ""));
}

export function campaignCoverage(payload: CampaignAccountReport, dates: { from: string; to: string }, provider: CampaignProvider) {
  const accountCount = payload.channels.length;
  const byCurrency = new Map<string, number>();
  const reportsByChannel = new Map<string, CampaignAccountReport["reports"][number]>();
  for (const report of payload.reports) {
    const previous = reportsByChannel.get(report.channelId);
    if (!previous || (report.generatedAt || "") > (previous.generatedAt || "")) reportsByChannel.set(report.channelId, report);
  }
  let covered = 0;
  for (const account of payload.channels) {
    const report = reportsByChannel.get(account.id)?.report;
    const currency = typeof report?.currency === "string" ? report.currency.toUpperCase() : "";
    const spend = report?.totals?.spend;
    if (!account.ready || !report || report.from !== dates.from || report.to !== dates.to || !sameCampaignAccount(provider, account.accountId, report.accountId)
      || !currency || !/^[A-Z]{3}$/.test(currency) || typeof spend !== "number" || !Number.isFinite(spend) || spend < 0) continue;
    covered += 1;
    byCurrency.set(currency, (byCurrency.get(currency) || 0) + spend);
  }
  return { accountCount, covered, accountsReady: payload.channels.filter(account => account.ready).length,
    investment: Array.from(byCurrency).map(([currency, amount]) => ({ currency, amount })) };
}

export function acquisitionProvider(text: string): CampaignProvider | null {
  const source = text.trim().toLowerCase();
  if (["google ads", "google_ads", "google-ads", "google"].includes(source)) return "google-ads";
  if (["meta ads", "meta_ads", "meta-ads", "facebook ads", "facebook_ads", "facebook-ads"].includes(source)) return "meta-ads";
  return null;
}

export function campaignAreaHref(area: CampaignArea, days?: CampaignRange, tenantId?: string) {
  const path = area === "overview" ? "/cliente/painel/campanhas" : `/cliente/painel/campanhas/${area}`;
  const params = new URLSearchParams();
  if (days) params.set("dias", String(days));
  if (tenantId) params.set("tenantId", tenantId);
  return params.size ? `${path}?${params}` : path;
}

export function campaignOperatorRange(value: unknown): CampaignRange {
  const days = typeof value === "string" ? Number(value) : value;
  return CAMPAIGN_RANGES.find(range => range === days) ?? 30;
}
