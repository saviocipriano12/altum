import { DEFAULT_COMPANY_TIME_ZONE } from "./company-time-zone";

export function appointmentTimeZone(configured: unknown): string | null {
  const zone = typeof configured === "string" ? configured.trim() : "";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone || DEFAULT_COMPANY_TIME_ZONE }).resolvedOptions().timeZone;
  } catch { return null; }
}

function appointmentClockFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone, calendar: "gregory", numberingSystem: "latn",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hourCycle: "h23" });
  return (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return parts.year.padStart(4, "0") + "-" + parts.month + "-" + parts.day
      + "T" + parts.hour + ":" + parts.minute + ":" + parts.second;
  };
}

export function appointmentDateTimeInput(date: Date, timeZone: string) {
  return Number.isFinite(date.getTime()) ? appointmentClockFormatter(timeZone)(date.getTime()).slice(0, 16) : "";
}

export function parseAppointmentDateTime(value: string, timeZone: string) {
  try {
    return new Date(appointmentWallTimeToIso(value, timeZone));
  } catch {
    return null;
  }
}

/** Resolves a company-local time only when it denotes exactly one instant. */
export function appointmentWallTimeToIso(value: unknown, timeZone: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new Error("invalid_appointment_wall_time");
  }
  const clock = new Date(value + ":00Z");
  if (!Number.isFinite(clock.getTime()) || clock.toISOString().slice(0, 16) !== value) {
    throw new Error("invalid_appointment_wall_time");
  }
  const localTime = appointmentClockFormatter(timeZone);
  const naive = clock.getTime();
  const day = 24 * 60 * 60_000;
  // Read offsets on both sides of a clock change so overlaps and skipped times are explicit.
  const offsets = new Set([naive - day, naive, naive + day].map((instant) =>
    Date.parse(localTime(instant) + "Z") - instant));
  const matches = [...offsets].map((offset) => naive - offset)
    .filter((instant) => localTime(instant) === value + ":00");
  if (matches.length !== 1) throw new Error(matches.length ? "ambiguous_appointment_wall_time" : "nonexistent_appointment_wall_time");
  return new Date(matches[0]).toISOString();
}

export function appointmentDateIso(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const day = value.slice(0, 10), calendar = new Date(`${day}T12:00:00Z`), date = new Date(value);
  return Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 10) === day && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
