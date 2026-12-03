export function appointmentTimeZone(configured: unknown): string | null {
  const zone = typeof configured === "string" ? configured.trim() : "";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone || "America/Sao_Paulo" }).resolvedOptions().timeZone;
  } catch { return null; }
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
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone, calendar: "gregory", numberingSystem: "latn",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hourCycle: "h23" });
  const localTime = (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  };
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
