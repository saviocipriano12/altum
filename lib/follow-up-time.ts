import { activityDateIso } from "./crm-activity";

export function followUpLocalTime(date: Date) {
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function readFollowUpLocalTime(input: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return null;
  const date = new Date(input);
  return followUpLocalTime(date) === input ? date : null;
}

export function formatFollowUpTime(value: unknown, fallback = "Sem prazo") {
  const iso = activityDateIso(value);
  if (!iso) return fallback;
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  }).format(new Date(iso));
}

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
  return followUpLocalTime(date);
}

export function postponedFollowUpDate(input: string, priorDue: unknown, now = new Date()) {
  const date = readFollowUpLocalTime(input);
  const iso = activityDateIso(priorDue);
  if (!date) return null;
  const minimum = Math.max(now.getTime(), iso ? Date.parse(iso) : 0);
  return date.getTime() > minimum ? date : null;
}
