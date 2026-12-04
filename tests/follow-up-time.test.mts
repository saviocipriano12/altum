import assert from "node:assert/strict";
import test from "node:test";
import { nextFollowUpTime, postponedFollowUpDate } from "../lib/follow-up-time.ts";
import { localDateTimeInput, parseLocalDateTime } from "../lib/local-calendar-time.ts";

process.env.TZ = "America/New_York";

test("the next workday skips both weekend days and uses a morning suggestion for overdue and undated tasks", () => {
  const friday = new Date(2026, 11, 4, 16, 45);
  const saturday = new Date(2026, 11, 5, 13, 50);
  assert.equal(nextFollowUpTime(null, "workday", friday), "2026-12-07T10:00");
  assert.equal(nextFollowUpTime(new Date(2026, 11, 2, 9).toISOString(), "workday", saturday), "2026-12-07T10:00");
  assert.equal(nextFollowUpTime(null, "week", friday), "2026-12-11T10:00");
});

test("future tasks keep their existing local time and receive suggestions after the existing deadline", () => {
  const now = new Date(2026, 11, 3, 9);
  const deadline = new Date(2026, 11, 4, 18, 20).toISOString();
  assert.equal(nextFollowUpTime(deadline, "workday", now), "2026-12-07T18:20");
  assert.equal(nextFollowUpTime(deadline, "week", now), "2026-12-11T18:20");
  assert.equal(postponedFollowUpDate("2026-12-04T18:20", deadline, now), null);
  assert.equal(postponedFollowUpDate("2026-12-04T18:19", deadline, now), null);
  assert.equal(postponedFollowUpDate("2026-12-04T18:21", deadline, now)?.toISOString(), "2026-12-04T23:21:00.000Z");
});

test("invalid dates and ambiguous or nonexistent local times do not get silently normalized", () => {
  for (const invalid of ["", "2026-02-31T10:05", "2026-12-11T24:00", "2026-03-08T02:30", "2026-11-01T01:30", "2026-12-01T10:00Z"]) {
    assert.equal(parseLocalDateTime(invalid), null, invalid);
  }
  assert.equal(localDateTimeInput(new Date("2026-03-08T07:30:00Z")), "2026-03-08T03:30");
  assert.equal(postponedFollowUpDate("2026-03-08T03:30", null, new Date("2026-03-08T07:31:00Z")), null);
});
