import assert from "node:assert/strict";
import test from "node:test";
import { dailyReportAttempt, dailyReportDate, dailyReportDays, dailyReportHistoryHref, dailyReportHref, dailyReportSendError, readDailyReportAttempt, reconcileDailyReportAttempt, todayForDailyReport } from "../lib/client-daily-report.ts";

test("the daily report preserves a date, workspace and historical report range", () => {
  assert.equal(dailyReportDate("2025-02-29"), null);
  assert.equal(dailyReportDate("2024-02-29"), "2024-02-29");
  assert.equal(todayForDailyReport(new Date("2026-12-05T00:30:00.000Z")), "2026-12-04");
  assert.equal(dailyReportHref("tenant-a", "7", "2026-12-05"), "/cliente/painel/relatorios/dia/2026-12-05?tenantId=tenant-a&rangeDays=7");
  assert.equal(dailyReportHref("tenant-a", "90"), "/cliente/painel/relatorios?tenantId=tenant-a&rangeDays=90");
  assert.equal(dailyReportHref("tenant-a", "7", "2026-12-05", true), "/cliente/painel/relatorios/dia/2026-12-05?tenantId=tenant-a&rangeDays=7&from=fechamentos");
  assert.equal(dailyReportHistoryHref("tenant-a", "7", "2026-12-05"), "/cliente/painel/relatorios/fechamentos?tenantId=tenant-a&rangeDays=7&day=2026-12-05");
  assert.deepEqual(dailyReportDays("2024-03-01", 3), ["2024-03-01", "2024-02-29", "2024-02-28"]);
});

test("a prior send or unchanged failure cannot confirm the current attempt", () => {
  const sentAt = { _seconds: 1780000000, _nanoseconds: 100_000_000 };
  const updatedAt = { _seconds: 1780000000, _nanoseconds: 200_000_000 };
  const before = dailyReportAttempt({ sentAt, updatedAt });
  assert.deepEqual(readDailyReportAttempt(JSON.stringify(before)), before);
  assert.equal(readDailyReportAttempt('{"sent":"unexpected"}'), null);
  assert.equal(reconcileDailyReportAttempt(before, { sentAt, updatedAt, sendStatus: "sent" }), "unknown");
  assert.equal(reconcileDailyReportAttempt(before, { sentAt, updatedAt, sendStatus: "failed" }), "unknown");
  assert.equal(reconcileDailyReportAttempt(before, { sentAt, updatedAt: { seconds: 1780000000, nanoseconds: 500_000_000 }, sendStatus: "failed" }), "failed");
  assert.equal(reconcileDailyReportAttempt(before, { sentAt: { seconds: 1780000000, nanoseconds: 600_000_000 }, sendStatus: "not_sent" }), "sent");
  assert.match(dailyReportSendError("owner_phone_missing"), /WhatsApp do responsável/);
});
