import {appointmentWallTimeToIso, appointmentTimeZone} from "./appointment-clock";
import {companyDateKeyFormatter} from "./company-time-zone";

export type CustomerAppointmentPreference = {
  startAt: string;
  endAt: string;
  timeZone: string;
  sourceMessageId: string;
  checkedAt: string;
  conflict: boolean;
};
export type CustomerAppointmentDay = { date: string; timeZone: string };

export function formatCustomerAppointmentDay(day: CustomerAppointmentDay | undefined) {
  if (!day || typeof day.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) return null;
  // This date describes a day on the company's calendar, with no time attached.
  const date = new Date(day.date + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day.date) return null;
  return new Intl.DateTimeFormat("pt-BR", {weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC"}).format(date);
}

const dayMs = 86_400_000;
const weekdays = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
const datePattern = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?|hoje|amanha|domingo|segunda(?:-feira)?|terca(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|sabado)\b/gu;
const clockPattern = /\b(?:as\s+(\d{1,2})(?:\s*h\s*(\d{2})?|:(\d{2}))?|(\d{1,2})(?:\s*h\s*(\d{2})?|:(\d{2})))\b(?![:\d]|\s*h\b)/gu;
const dayOnlyPattern = /^(?:(?:pode ser|pode confirmar|prefiro|consigo|quero (?:agendar|marcar) (?:uma |a )?(?:reuniao|demonstracao|visita|consulta|call)) )?(?:(?:para|pra|na|no) )?(?:dia )?(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?|hoje|amanha|domingo|segunda(?:-feira)?|terca(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|sabado)[.!?]*$/u;
const hourOnlyPattern = /^(?:(?:pode ser|pode confirmar|prefiro|consigo) )?((?:as )\d{1,2}(?:\s*h\s*\d{0,2}|:\d{2})?|\d{1,2}(?:\s*h\s*\d{0,2}|:\d{2}))[.!?]*$/u;

function unresolvedCondition(input: string, time: RegExpMatchArray) {
  const afterTime = input.slice((time.index ?? 0) + time[0].length);
  const condition = /\bse\s+(.+)/u.exec(afterTime)?.[1]?.replace(/[.!?,;]+$/u, "").trim();
  return Boolean(condition && !/^(?:possivel|der|estiver livre|estiver disponivel|houver disponibilidade|tiver (?:vaga|disponibilidade|horario livre))$/u.test(condition)) ||
    /^se (?:eu|nos|meu|minha|meus|minhas|nosso|nossa)\b/u.test(input);
}

function normalizePreference(message: string) {
  return message.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim()
    .replace(/^.{0,52}\bnao (?:vou conseguir|consigo|posso)(?: (?:mais|ir))?\s*[.!;,]\s*/u, "");
}

export function hasUnresolvedAppointmentCondition(message: string) {
  const input = normalizePreference(message);
  const [time] = input.matchAll(clockPattern);
  return Boolean(time && unresolvedCondition(input, time));
}

function civilDate(mark: string, today: Date) {
  if (mark === "hoje") return today.toISOString().slice(0, 10);
  if (mark === "amanha") return new Date(today.getTime() + dayMs).toISOString().slice(0, 10);
  const weekday = weekdays.indexOf(mark.replace(/-feira$/, ""));
  if (weekday >= 0) {
    const days = (weekday - today.getUTCDay() + 7) % 7;
    return days ? new Date(today.getTime() + days * dayMs).toISOString().slice(0, 10) : null;
  }
  if (mark.includes("-")) return mark;
  const [day, month, year] = mark.split("/");
  const make = (chosenYear: string | number) => String(chosenYear) + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0");
  const date = make(year || today.getUTCFullYear());
  return !year && date < today.toISOString().slice(0, 10) ? make(today.getUTCFullYear() + 1) : date;
}

/** A date-only answer is anchored to the message in which the customer gave the day. */
export function readAppointmentDayOnly(message: string, receivedAt: number, configuredTimeZone: unknown): CustomerAppointmentDay | null {
  if (!message || message.length > 160 || !Number.isFinite(receivedAt)) return null;
  const day = dayOnlyPattern.exec(normalizePreference(message))?.[1];
  const timeZone = appointmentTimeZone(configuredTimeZone);
  if (!day || !timeZone) return null;
  const localDate = companyDateKeyFormatter(timeZone)(new Date(receivedAt));
  const today = new Date(localDate + "T12:00:00Z");
  const selected = civilDate(day, today);
  if (!selected) return null;
  const parsed = new Date(selected + "T12:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === selected &&
    parsed >= today && parsed.getTime() - today.getTime() <= 90 * dayMs ? {date: selected, timeZone} : null;
}

export function readAppointmentHourOnly(message: string) {
  if (!message || message.length > 120) return null;
  return hourOnlyPattern.exec(normalizePreference(message))?.[1] ?? null;
}

export function combineAppointmentDayAndHour(day: string, hourMessage: string, receivedAt: number, timeZone: unknown) {
  const hour = readAppointmentHourOnly(hourMessage);
  return hour ? readExplicitAppointmentPreference(day + " " + hour, receivedAt, timeZone) : null;
}

/** Resolves one explicit date and time from a customer message, anchored to when it was received. */
export function readExplicitAppointmentPreference(message: string, receivedAt: number, configuredTimeZone: unknown) {
  if (!Number.isFinite(receivedAt) || !message || message.length > 800) return null;
  const timeZone = appointmentTimeZone(configuredTimeZone);
  if (!timeZone) return null;
  const input = normalizePreference(message);
  if (/\b(?:ou|entre|proxim[oa]|que vem|qualquer|aproximadamente|por volta|depois das?|antes das?|a partir das?|ate as|nao|exceto|talvez|sem ser|fuso|utc|gmt|horario de|horario local|minha hora|hora daqui)\b/u.test(input)) return null;
  const date = [...input.matchAll(datePattern)];
  const time = [...input.matchAll(clockPattern)];
  if (date.length !== 1 || time.length !== 1 || time[0].index < date[0].index) return null;
  if (unresolvedCondition(input, time[0])) return null;
  const separator = input.slice(date[0].index + date[0][0].length, time[0].index);
  if (!/^\s*[,\-]?\s*(?:as\s+)?$/u.test(separator)) return null;

  const hour = Number(time[0][1] ?? time[0][4]);
  const minute = Number(time[0][2] ?? time[0][3] ?? time[0][5] ?? time[0][6] ?? 0);
  if (hour >= 24 || minute >= 60) return null;
  const today = new Date(companyDateKeyFormatter(timeZone)(new Date(receivedAt)) + "T12:00:00Z");
  const selected = civilDate(date[0][0], today);
  if (!selected) return null;
  try {
    const startAt = appointmentWallTimeToIso(selected + "T" + String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0"), timeZone);
    const start = Date.parse(startAt);
    if (start <= receivedAt || start - receivedAt > 90 * dayMs) return null;
    return {startAt, endAt: new Date(start + 3600_000).toISOString(), timeZone};
  } catch {
    return null;
  }
}

export function canApplyCustomerAppointmentPreference(preference: CustomerAppointmentPreference | null | undefined, now = Date.now()) {
  return Boolean(preference && Date.parse(preference.startAt) > now && Date.parse(preference.endAt) > Date.parse(preference.startAt));
}
