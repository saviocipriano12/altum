import type { GoogleAdsOperatorReport } from "./server/growth/google-ads-operator";

const matchLabel: Record<string, string> = { EXACT: "exata", PHRASE: "de frase", BROAD: "ampla" };
const biddingLabel: Record<string, string> = {
  MANUAL_CPC: "CPC manual",
  MAXIMIZE_CLICKS: "Maximizar cliques",
  MAXIMIZE_CONVERSIONS: "Maximizar conversões",
  MAXIMIZE_CONVERSION_VALUE: "Maximizar o valor das conversões",
};

export function googleAdDestination(value: unknown) {
  if (typeof value !== "string" || value.length > 500) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

export function googleActionDetails(tool: string, args: Record<string, unknown>, report: GoogleAdsOperatorReport) {
  const campaign = report.campaigns.find(item => item.id === args.campaignId);
  const name = typeof args.name === "string" ? args.name.trim() : "";
  const price = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: report.currency });

  switch (tool) {
    case "draft_campaign_pause":
      return campaign?.status === "ENABLED" ? { target: campaign.name, before: "Ativa", after: "Pausada" } : null;
    case "draft_campaign_budget_change": {
      const next = args.proposedDailyBudget;
      if (!campaign || campaign.dailyBudget <= 0 || args.currentDailyBudget !== campaign.dailyBudget || args.currency !== report.currency
        || typeof next !== "number" || !Number.isFinite(next) || next <= 0) return null;
      return { target: campaign.name, before: `${price(campaign.dailyBudget)} por dia`, after: `${price(next)} por dia` };
    }
    case "draft_google_keyword_pause": {
      const keyword = report.keywords.find(item => item.campaignId === args.campaignId
        && item.adGroupId === args.adGroupId && item.criterionId === args.criterionId && item.status === "ENABLED");
      return keyword ? { target: `${keyword.text} · ${keyword.campaignName} · ${keyword.adGroupName}`, before: "Palavra-chave ativa", after: "Palavra-chave pausada" } : null;
    }
    case "draft_google_negative_keyword": {
      const term = report.searchTerms.find(item => item.campaignId === args.campaignId && item.adGroupId === args.adGroupId && item.term === args.text);
      const match = matchLabel[typeof args.matchType === "string" ? args.matchType.toUpperCase() : "EXACT"];
      if (!term || !match || term.term.length > 80) return null;
      return { target: `${term.term} · ${term.campaignName} · ${term.adGroupName}`, before: "Termo observado no relatório", after: `Palavra-chave negativa de correspondência ${match} neste grupo` };
    }
    case "draft_google_ad_group_create":
      return campaign && name && name.length <= 120 ? { target: `${name} · ${campaign.name}`, before: "Novo grupo de anúncios", after: "Grupo ativo, sujeito ao estado da campanha" } : null;
    case "draft_google_campaign_create": {
      const budget = args.dailyBudget;
      if (!name || name.length > 120 || typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0 || budget > 100_000) return null;
      return { target: name, before: "Nova campanha de pesquisa", after: `Pausada · ${price(budget)} por dia` };
    }
    case "draft_google_bidding_strategy": {
      const next = typeof args.strategy === "string" ? biddingLabel[args.strategy] : null;
      return campaign && next ? { target: campaign.name, before: biddingLabel[campaign.biddingStrategy] || "Estratégia atual a conferir", after: next } : null;
    }
    case "draft_google_responsive_search_ad": {
      const group = [...report.keywords, ...report.searchTerms, ...report.ads].find(item => item.campaignId === args.campaignId && item.adGroupId === args.adGroupId);
      const url = Array.isArray(args.finalUrls) ? googleAdDestination(args.finalUrls[0]) : undefined;
      const headlines = Array.isArray(args.headlines) ? args.headlines : [];
      const descriptions = Array.isArray(args.descriptions) ? args.descriptions : [];
      if (!group || !url || headlines.length < 3 || headlines.length > 15 || descriptions.length < 2 || descriptions.length > 4
        || !headlines.every(value => typeof value === "string" && value.length <= 30)
        || !descriptions.every(value => typeof value === "string" && value.length <= 90)) return null;
      return { target: `${group.campaignName} · ${group.adGroupName}`, before: "Novo anúncio responsivo",
        after: `Pausado · ${headlines.length} títulos · ${descriptions.length} descrições · Destino ${url}` };
    }
    default:
      return null;
  }
}
