import {appointmentDateTimeInput, appointmentTimeZone} from "./appointment-clock";

function minutes(time: string) {
  const [hours, mins] = time.split(":").map(Number);
  return hours * 60 + mins;
}

/** Automatic booking uses a policy with explicit working days and one exact daily range. */
export function matchesAiAppointmentHours(slot: {startAt: string; endAt: string; timeZone: string}, settings: {
  timezone?: unknown; businessHours?: unknown;
}) {
  if (typeof settings.timezone !== "string" || !settings.timezone.trim() ||
      appointmentTimeZone(settings.timezone) !== slot.timeZone || typeof settings.businessHours !== "string") return false;
  const schedule = /^seg\s*[-–]\s*(sex|dom)\s+((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(settings.businessHours.trim());
  if (!schedule) return false;
  const start = appointmentDateTimeInput(new Date(slot.startAt), slot.timeZone);
  const end = appointmentDateTimeInput(new Date(slot.endAt), slot.timeZone);
  if (!start || !end || start >= end || start.slice(0, 10) !== end.slice(0, 10)) return false;
  const day = new Date(start.slice(0, 10) + "T12:00:00Z").getUTCDay();
  if (schedule[1].toLowerCase() === "sex" && (day === 0 || day === 6)) return false;
  return minutes(start.slice(11)) >= minutes(schedule[2]) && minutes(end.slice(11)) <= minutes(schedule[3]);
}
