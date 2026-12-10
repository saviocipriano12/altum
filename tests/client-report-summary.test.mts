import assert from "node:assert/strict";
import test from "node:test";
import { commercialReportRange, commercialReportSummary, reportPercent } from "../lib/client-report-summary.ts";

test("reports preserve authoritative zero values and distinguish unavailable metrics", () => {
  const summary = commercialReportSummary({ metrics: { paidRevenue: 0, totalLeads: 0, wonLeads: 0, conversionRate: 0 }, operations: { activeChats: 0 } });
  assert.equal(summary.paidRevenue, 0);
  assert.equal(summary.totalLeads, 0);
  assert.equal(summary.activeChats, 0);
  assert.equal(summary.pendingChats, undefined);
  assert.equal(summary.qualifiedLeads, undefined);
  assert.equal(summary.conversion, undefined);
  assert.equal(commercialReportSummary({ metrics: { totalLeads: 2, conversionRate: 0 } }).conversion, 0);
  assert.equal(commercialReportSummary().paidRevenue, undefined);
});

test("report percentages use the server's 0–100 scale and ranges match the endpoint", () => {
  assert.equal(reportPercent(1), "1%");
  assert.equal(reportPercent(0.5), "0,5%");
  assert.equal(reportPercent(0), "0%");
  assert.equal(reportPercent(undefined), "—");
  assert.equal(commercialReportRange("7"), 7);
  assert.equal(commercialReportRange("90"), 90);
  assert.equal(commercialReportRange("45"), 30);
});
