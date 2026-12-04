import assert from "node:assert/strict";
import test from "node:test";
import { chooseCrmAppointment } from "../lib/crm-appointment-summary.ts";

const now = Date.parse("2026-12-04T14:00:00.000Z");

test("the CRM highlights the nearest upcoming meeting ahead of past, undated or canceled records", () => {
  const earliest = { id: "first", status: "confirmed", startAt: "2026-12-05T10:00:00.000Z" };
  assert.deepEqual(chooseCrmAppointment([
    { id: "past", status: "completed", startAt: "2026-12-01T14:00:00.000Z" },
    { id: "cancel", status: "canceled", startAt: "2026-12-04T15:00:00.000Z" },
    { id: "second", status: "scheduled", startAt: "2026-12-06T10:00:00.000Z" },
    { id: "draft", status: "draft" },
    earliest,
  ], now), { item: earliest, label: "Próxima reunião" });
});

test("ongoing, overdue, and undefined meeting times have distinct labels", () => {
  const open = { id: "open", status: "scheduled", startAt: "2026-12-04T13:00:00.000Z", endAt: "2026-12-04T15:00:00.000Z" };
  const pending = { id: "pending", status: "draft" };
  assert.equal(chooseCrmAppointment([pending, open], now)?.label, "Reunião em andamento");
  assert.equal(chooseCrmAppointment([pending, open], now + 3_600_000)?.label, "Reunião a revisar");
  assert.equal(chooseCrmAppointment([pending], now)?.label, "Sugestão de reunião");
  assert.equal(chooseCrmAppointment([{ id: "legacy" }], now)?.label, "Reunião sem horário");
});

test("final statuses remain intelligible and invalid links are excluded", () => {
  assert.equal(chooseCrmAppointment([
    { id: "older", status: "completed", startAt: "2026-12-03T11:00:00.000Z" },
    { id: "canceled", status: "canceled", startAt: "2026-12-04T15:00:00.000Z" },
  ], now)?.label, "Reunião cancelada");
  assert.equal(chooseCrmAppointment([{ id: "wrong/id", status: "draft" }], now), null);
});
