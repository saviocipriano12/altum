export type AgendaCalendarMode = "day" | "week" | "list";

export function agendaCalendarMode(value: string | null): AgendaCalendarMode | null {
  return value === "day" || value === "week" || value === "list" ? value : null;
}

export function agendaDateKey(date: Date) {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseAgendaDate(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T12:00:00`);
  return agendaDateKey(date) === value ? date : null;
}

export function addAgendaDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function agendaWeekDays(date: Date) {
  const mondayOffset = (date.getDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => addAgendaDays(date, index - mondayOffset));
}

export function agendaEventsByDay<T>(
  days: Date[],
  items: T[],
  range: (item: T) => { start: number; end?: number } | null,
) {
  const periods = days.map((date) => {
    const start = new Date(date);
    const end = addAgendaDays(date, 1);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    return { key: agendaDateKey(date), start: start.getTime(), end: end.getTime(), items: [] as T[] };
  });

  for (const item of items) {
    const time = range(item);
    if (!time) continue;
    const end = Math.max(time.start, time.end ?? time.start);
    for (const period of periods) {
      if (time.start < period.end && (time.start >= period.start || end > period.start)) {
        period.items.push(item);
      }
    }
  }
  return new Map(periods.map(({ key, items }) => [key, items]));
}
