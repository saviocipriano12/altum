import { activityDateIso } from "./crm-activity";

export function localDateTimeInput(date: Date) {
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function parseLocalDateTime(input: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return null;
  const date = new Date(input);
  if (localDateTimeInput(date) !== input) return null;
  const oneDay = 24 * 60 * 60_000;
  const instant = date.getTime();
  const offset = date.getTimezoneOffset();
  for (const neighbor of [instant - oneDay, instant + oneDay]) {
    const shift = new Date(neighbor).getTimezoneOffset() - offset;
    if (shift && localDateTimeInput(new Date(instant + shift * 60_000)) === input) return null;
  }
  return date;
}

export function differentCompanyTimeZone(companyTimeZone?: string) {
  return companyTimeZone === Intl.DateTimeFormat().resolvedOptions().timeZone ? undefined : companyTimeZone;
}

export function formatLocalCalendarTime(value: unknown, fallback = "Sem prazo", timeZone?: string) {
  const iso = activityDateIso(value);
  if (!iso) return fallback;
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZone, timeZoneName: "short",
  }).format(new Date(iso));
}
