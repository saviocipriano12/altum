import assert from "node:assert/strict";
import { test } from "node:test";
import { appointmentTimeZone, appointmentWallTimeToIso } from "../lib/server/commercial-os/appointment-wall-time.ts";

test("appointment time is interpreted in the company's timezone", () => {
  assert.equal(appointmentTimeZone(undefined), "America/Sao_Paulo");
  assert.equal(appointmentTimeZone("bad/timezone"), null);
  assert.equal(appointmentWallTimeToIso("2026-12-04T11:00", "America/Sao_Paulo"), "2026-12-04T14:00:00.000Z");
  assert.equal(appointmentWallTimeToIso("2026-12-04T11:00", "America/Manaus"), "2026-12-04T15:00:00.000Z");
  assert.equal(appointmentWallTimeToIso("2026-12-04T00:00", "Asia/Kolkata"), "2026-12-03T18:30:00.000Z");
  assert.throws(() => appointmentWallTimeToIso("2026-02-30T11:00", "America/Sao_Paulo"), /invalid_appointment_wall_time/);
});

test("skipped and repeated local hours require the operator to choose another hour", () => {
  assert.throws(() => appointmentWallTimeToIso("2026-03-08T02:30", "America/New_York"), /nonexistent_appointment_wall_time/);
  assert.throws(() => appointmentWallTimeToIso("2026-11-01T01:30", "America/New_York"), /ambiguous_appointment_wall_time/);
  assert.equal(appointmentWallTimeToIso("2026-11-01T02:30", "America/New_York"), "2026-11-01T07:30:00.000Z");
});
