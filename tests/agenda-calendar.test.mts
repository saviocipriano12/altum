import assert from "node:assert/strict";
import test from "node:test";
import { addAgendaDays, agendaCalendarMode, agendaDateKey, agendaEventsByDay, agendaWeekDays, parseAgendaDate } from "../lib/agenda-calendar.ts";

process.env.TZ = "America/New_York";

test("calendar dates are validated and interpreted as local dates", () => {
  assert.equal(agendaCalendarMode("week"), "week");
  assert.equal(agendaCalendarMode("appointments"), null);
  assert.equal(agendaDateKey(new Date("2026-12-04T02:30:00Z")), "2026-12-03");
  assert.equal(parseAgendaDate("2028-02-29")?.getHours(), 12);
  for (const invalid of [null, "2026-02-29", "2026-2-01", "2026-12-01T12:00", "0000-01-01", "2026-04-31", "2026-13-01"]) {
    assert.equal(parseAgendaDate(invalid), null);
  }
});

test("a week runs Monday to Sunday and day steps keep local time through changes of offset", () => {
  const sunday = parseAgendaDate("2026-01-04")!;
  assert.deepEqual(agendaWeekDays(sunday).map(agendaDateKey), [
    "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
  ]);
  const beforeChange = parseAgendaDate("2026-03-07")!;
  const afterChange = addAgendaDays(beforeChange, 1);
  assert.equal(agendaDateKey(afterChange), "2026-03-08");
  assert.equal(afterChange.getHours(), 12);
  assert.equal(afterChange.getTime() - beforeChange.getTime(), 23 * 60 * 60 * 1000);
});

test("overnight meetings appear on both days only when the second day has time in the meeting", () => {
  const beforeChange = parseAgendaDate("2026-03-07")!;
  const days = [beforeChange, addAgendaDays(beforeChange, 1), addAgendaDays(beforeChange, 2)];
  const time = (day: number, hours: number, minutes = 0) => new Date(2026, 2, day, hours, minutes).getTime();
  const items = [
    { title: "overlap", start: time(7, 23), end: time(8, 0, 30) },
    { title: "midnight end", start: time(7, 23), end: time(8, 0) },
    { title: "midnight return", start: time(8, 0) },
    { title: "late on shortened day", start: time(8, 23, 59) },
    { title: "undated", start: null },
  ];
  const byDay = agendaEventsByDay(days, items, ({ start, end }) => start === null ? null : { start, end });
  assert.deepEqual(byDay.get("2026-03-07")?.map(({ title }) => title), ["overlap", "midnight end"]);
  assert.deepEqual(byDay.get("2026-03-08")?.map(({ title }) => title), ["overlap", "midnight return", "late on shortened day"]);
  assert.deepEqual(byDay.get("2026-03-09"), []);
});
