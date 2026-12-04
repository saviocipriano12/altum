import assert from "node:assert/strict";
import test from "node:test";
import { googleActionDetails, googleAdDestination } from "../lib/client-google-review.ts";
import { analyzeGoogleAdsOperator } from "../lib/server/growth/google-ads-operator.ts";

const report = analyzeGoogleAdsOperator({
  accountId: "1234567890", channelId: "google-qa", currency: "BRL", from: "2026-11-30", to: "2026-12-06",
  campaigns: [{ id: "a", name: "Pesquisa", status: "ENABLED", channelType: "SEARCH", biddingStrategy: "MANUAL_CPC",
    dailyBudget: 80, impressions: 30, clicks: 5, spend: 20, conversions: 2, conversionValue: 120, ctr: 16.7, cpc: 4, cpa: 10, roas: 6 }],
  keywords: [{ campaignId: "a", campaignName: "Pesquisa", adGroupId: "b", adGroupName: "Grupo",
    criterionId: "c", text: "exemplo", matchType: "EXACT", status: "ENABLED", qualityScore: 7,
    impressions: 30, clicks: 5, spend: 20, conversions: 2, conversionValue: 120 }],
  searchTerms: [{ campaignId: "a", campaignName: "Pesquisa", adGroupId: "b", adGroupName: "Grupo",
    term: "exemplo de consulta", impressions: 30, clicks: 1, spend: 3, conversions: 0, conversionValue: 0 }],
  ads: [],
});

test("the review uses the current daily budget, campaign and account currency", () => {
  const args = { campaignId: "a", currentDailyBudget: 80, proposedDailyBudget: 90, currency: "BRL" };
  const review = googleActionDetails("draft_campaign_budget_change", args, report);
  assert.match(review?.before || "", /80,00 por dia$/);
  assert.match(review?.after || "", /90,00 por dia$/);
  assert.equal(googleActionDetails("draft_campaign_budget_change", { ...args, currentDailyBudget: 70 }, report), null);
  assert.equal(googleActionDetails("draft_campaign_budget_change", { ...args, currency: "USD" }, report), null);
});

test("the review ties the observed term or keyword to its actual group", () => {
  assert.equal(googleActionDetails("draft_google_keyword_pause", { campaignId: "a", adGroupId: "b", criterionId: "c" }, report)?.after, "Palavra-chave pausada");
  assert.equal(googleActionDetails("draft_google_keyword_pause", { campaignId: "a", adGroupId: "other", criterionId: "c" }, report), null);
  assert.match(googleActionDetails("draft_google_negative_keyword", { campaignId: "a", adGroupId: "b",
    text: "exemplo de consulta", matchType: "EXACT" }, report)?.after || "", /correspondência exata/);
  assert.equal(googleActionDetails("draft_google_negative_keyword", { campaignId: "a", adGroupId: "b", text: "termo inexistente" }, report), null);
});

test("responsive ad review describes its real destination and filters unsuitable links", () => {
  assert.equal(googleAdDestination("javascript:void(0)"), undefined);
  assert.equal(googleAdDestination("https://user@example.com/"), undefined);
  const review = googleActionDetails("draft_google_responsive_search_ad", { campaignId: "a", adGroupId: "b",
    headlines: ["Escolha sua oferta", "Conheça o serviço", "Fale com a equipe"],
    descriptions: ["Veja o que está incluído.", "Encontre a oferta certa."], finalUrls: ["https://example.com/oferta"] }, report);
  assert.match(review?.after || "", /Pausado.*https:\/\/example.com\/oferta$/);
});
