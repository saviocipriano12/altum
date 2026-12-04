export type MetaReviewDetails = {
  target: string;
  before: string;
  after: string;
};

type MetaReviewRow = {
  id: string;
  name: string;
  status: string;
  campaignId?: string;
};

type MetaReviewReport = {
  currency: string;
  campaigns: MetaReviewRow[];
  adSets: MetaReviewRow[];
};

const money = (value: number, currency: string) =>
  value.toLocaleString("pt-BR", { style: "currency", currency });

export function metaAccountMatches(expected: string, reported: string) {
  const normalize = (value: string) => value.trim().replace(/^act_/i, "");
  return Boolean(normalize(expected) && normalize(expected) === normalize(reported));
}

export function metaReviewDetails(tool: string, args: Record<string, unknown>, report: MetaReviewReport): MetaReviewDetails | null {
  const campaign = report.campaigns.find(row => row.id === args.campaignId);
  const adSet = report.adSets.find(row => row.id === args.adSetId);

  switch (tool) {
    case "draft_campaign_pause":
      return campaign?.status === "ACTIVE" ? { target: campaign.name, before: "Ativa", after: "Pausada" } : null;
    case "draft_meta_ad_set_status": {
      const initial = args.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
      if (!adSet || adSet.status !== initial || (args.campaignId && adSet.campaignId !== args.campaignId)
        || (args.status !== "ACTIVE" && args.status !== "PAUSED")) return null;
      return { target: adSet.name, before: initial === "ACTIVE" ? "Ativo" : "Pausado", after: args.status === "ACTIVE" ? "Ativo" : "Pausado" };
    }
    case "draft_campaign_budget_change": {
      const { currentDailyBudget, proposedDailyBudget, currency } = args;
      if (!campaign || typeof currentDailyBudget !== "number" || !Number.isFinite(currentDailyBudget) || currentDailyBudget <= 0
        || typeof proposedDailyBudget !== "number" || !Number.isFinite(proposedDailyBudget) || proposedDailyBudget <= 0
        || typeof currency !== "string" || currency !== report.currency || !/^[A-Z]{3}$/.test(currency)) return null;
      return { target: campaign.name, before: `${money(currentDailyBudget, currency)} por dia`, after: `${money(proposedDailyBudget, currency)} por dia` };
    }
    case "draft_meta_campaign_create":
    case "draft_meta_ad_set_create":
    case "draft_meta_creative_create":
    case "draft_meta_ad_create": {
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (!name || (tool === "draft_meta_ad_set_create" && !campaign) || (tool === "draft_meta_ad_create" && !adSet)) return null;
      const budget = args.dailyBudget;
      const needsBudget = tool === "draft_meta_campaign_create" || tool === "draft_meta_ad_set_create";
      if (needsBudget && (typeof budget !== "number" || !Number.isFinite(budget) || budget < 1 || budget > 100000 || !/^[A-Z]{3}$/.test(report.currency))) return null;
      const parent = tool === "draft_meta_ad_set_create" ? campaign : tool === "draft_meta_ad_create" ? adSet : null;
      const target = parent ? `${name} · ${parent.name}` : name;
      const after = tool === "draft_meta_creative_create" ? "Criativo cadastrado"
        : typeof budget === "number" && needsBudget ? `Pausado · ${money(budget, report.currency)} por dia` : "Pausado";
      return { target, before: "Novo item", after };
    }
    default:
      return null;
  }
}
