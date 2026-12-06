export const DEFAULT_COMPANY_TIME_ZONE = "America/Sao_Paulo";

export function resolveCompanyTimeZone(value: unknown) {
  const configured = typeof value === "string" ? value.trim() : "";
  if (!configured || /^[+-]/.test(configured)) return DEFAULT_COMPANY_TIME_ZONE;

  try {
    return new Intl.DateTimeFormat("en", { timeZone: configured }).resolvedOptions().timeZone;
  } catch {
    return DEFAULT_COMPANY_TIME_ZONE;
  }
}

export function companyDateKeyFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit",
  });
  return (date: Date) => {
    const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
  };
}
