import test from "node:test";
import assert from "node:assert/strict";
import { metaAccountMatches, metaReviewDetails } from "../lib/client-meta-review.ts";

const report = {
  currency: "USD",
  campaigns: [{ id: "campaign-a", name: "Captação", status: "ACTIVE" }],
  adSets: [{ id: "set-a", campaignId: "campaign-a", name: "Público A", status: "PAUSED" }],
};

test("the review requires the active account and current entity status", () => {
  assert.equal(metaAccountMatches("act_123", "123"), true);
  assert.equal(metaAccountMatches("", ""), false);
  assert.equal(metaAccountMatches("act_123", "124"), false);
  assert.deepEqual(metaReviewDetails("draft_campaign_pause", { campaignId: "campaign-a" }, report),
    { target: "Captação", before: "Ativa", after: "Pausada" });
  assert.equal(metaReviewDetails("draft_campaign_pause", { campaignId: "missing" }, report), null);
  assert.equal(metaReviewDetails("draft_meta_ad_set_status", { adSetId: "set-a", status: "PAUSED" }, report), null);
  assert.equal(metaReviewDetails("draft_meta_ad_set_status", { adSetId: "set-a", campaignId: "other", status: "ACTIVE" }, report), null);
  assert.deepEqual(metaReviewDetails("draft_meta_ad_set_status", { adSetId: "set-a", campaignId: "campaign-a", status: "ACTIVE" }, report),
    { target: "Público A", before: "Pausado", after: "Ativo" });
});

test("a budget review separates daily values and keeps the selected account currency", () => {
  const args = { campaignId: "campaign-a", currentDailyBudget: 12.5, proposedDailyBudget: 17, currency: "USD" };
  const details = metaReviewDetails("draft_campaign_budget_change", args, report);
  assert.match(details?.before || "", /12,50 por dia$/);
  assert.match(details?.after || "", /17,00 por dia$/);
  assert.equal(metaReviewDetails("draft_campaign_budget_change", { ...args, currency: "BRL" }, report), null);
  assert.equal(metaReviewDetails("draft_meta_ad_set_create", { name: "Férias", campaignId: "campaign-a", dailyBudget: 0 }, report), null);
  assert.match(metaReviewDetails("draft_meta_ad_set_create", { name: "Férias", campaignId: "campaign-a", dailyBudget: 20 }, report)?.after || "", /^Pausado/);
});
