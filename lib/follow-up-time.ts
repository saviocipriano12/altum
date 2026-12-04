import { activityDateIso } from "./crm-activity";
import { localDateTimeInput, parseLocalDateTime } from "./local-calendar-time";

export function nextFollowUpTime(dueAt: unknown, choice: "workday" | "week", now = new Date()) {
  const iso = activityDateIso(dueAt);
  const currentDue = iso ? new Date(iso) : null;
  const upcoming = currentDue && currentDue > now;
  const base = upcoming ? currentDue : now;
  const date = new Date(base);
  date.setDate(date.getDate() + (choice === "week" ? 7 : 1));
  if (choice === "workday") {
    if (date.getDay() === 6) date.setDate(date.getDate() + 2);
    if (date.getDay() === 0) date.setDate(date.getDate() + 1);
  }
  date.setHours(upcoming ? base.getHours() : 10, upcoming ? base.getMinutes() : 0, 0, 0);
  return localDateTimeInput(date);
}

export function postponedFollowUpDate(input: string, priorDue: unknown, now = new Date()) {
  const date = parseLocalDateTime(input);
  const iso = activityDateIso(priorDue);
  if (!date) return null;
  const minimum = Math.max(now.getTime(), iso ? Date.parse(iso) : 0);
  return date.getTime() > minimum ? date : null;
}
