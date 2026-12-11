import test from "node:test";
import assert from "node:assert/strict";
import { acquisitionProvider, campaignAreaHref, campaignCoverage, campaignOperatorRange, campaignRangeDates } from "../lib/client-campaign-coverage.ts";

const dates = campaignRangeDates(7, new Date("2026-12-04T10:30:00Z"));

test("the paid period links to the correct provider and keeps the workspace", () => {
  assert.deepEqual(dates, { from: "2026-11-28", to: "2026-12-04" });
  assert.equal(campaignAreaHref("google-ads", 7, "tenant-a"), "/cliente/painel/campanhas/google-ads?dias=7&tenantId=tenant-a");
  assert.equal(campaignAreaHref("overview", 90, "tenant-a"), "/cliente/painel/campanhas?dias=90&tenantId=tenant-a");
  assert.equal(campaignAreaHref("rastreamento", 90, "tenant-a"), "/cliente/painel/campanhas/rastreamento?dias=90&tenantId=tenant-a");
  assert.equal(campaignAreaHref("meta-ads", 14, "tenant-a"), "/cliente/painel/campanhas/meta-ads?dias=14&tenantId=tenant-a");
  assert.equal(campaignOperatorRange("14"), 14);
  assert.equal(campaignOperatorRange("90"), 90);
  assert.equal(campaignOperatorRange(90), 90);
  assert.equal(campaignOperatorRange("91"), 30);
  assert.equal(campaignOperatorRange([90]), 30);
  assert.deepEqual(campaignRangeDates(90, new Date("2026-12-04T10:30:00Z")), { from: "2026-09-06", to: "2026-12-04" });
  assert.equal(acquisitionProvider("Meta Ads"), "meta-ads");
  assert.equal(acquisitionProvider("WhatsApp"), null);
});

test("coverage requires the same account, dates and a stated currency", () => {
  const result = campaignCoverage({
    channels: [{ id: "a", accountId: "act_1", ready: true }, { id: "b", accountId: "2", ready: true },
      { id: "c", accountId: "3", ready: true }, { id: "d", accountId: "4", ready: false }, { id: "e", accountId: "5", ready: true }],
    reports: [
      { channelId: "a", report: { accountId: "1", currency: "BRL", ...dates, totals: { spend: 250 } } },
      { channelId: "b", report: { accountId: "2", currency: "USD", ...dates, totals: { spend: 16.25 } } },
      { channelId: "c", report: { accountId: "foreign", currency: "BRL", ...dates, totals: { spend: 500 } } },
      { channelId: "d", report: { accountId: "4", currency: "BRL", ...dates, totals: { spend: 100 } } },
      { channelId: "e", report: { accountId: "5", ...dates, totals: { spend: 90 } } },
    ],
  }, dates, "meta-ads");
  assert.deepEqual(result, { accountCount: 5, accountsReady: 4, covered: 2, investment: [{ currency: "BRL", amount: 250 }, { currency: "USD", amount: 16.25 }] });
});

test("zero with evidence is available and a saved report from a different period is not reused", () => {
  const input = { channels: [{ id: "a", accountId: "1", ready: true }], reports: [
    { channelId: "a", report: { accountId: "1", currency: "BRL", ...dates, totals: { spend: 0 } } },
  ] };
  assert.equal(campaignCoverage(input, dates, "meta-ads").investment[0]?.amount, 0);
  assert.equal(campaignCoverage(input, { ...dates, to: "2026-12-05" }, "meta-ads").covered, 0);
});

test("Google reports use the numeric account even when the connection shows dashes", () => {
  const input = { channels: [{ id: "a", accountId: "123-456-7890", ready: true }], reports: [
    { channelId: "a", report: { accountId: "1234567890", currency: "BRL", ...dates, totals: { spend: 70 } } },
  ] };
  assert.deepEqual(campaignCoverage(input, dates, "google-ads").investment, [{ currency: "BRL", amount: 70 }]);
  input.reports[0].report.accountId = "5234567890";
  assert.equal(campaignCoverage(input, dates, "google-ads").covered, 0);
});
