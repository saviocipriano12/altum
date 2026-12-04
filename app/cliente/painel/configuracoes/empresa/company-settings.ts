export type CompanyDetails = {
  name: string;
  niche: string;
  businessProfileId: string;
  responsibleName: string;
  responsibleEmail: string;
  phone: string;
  website: string;
  addressLine: string;
  city: string;
  state: string;
};

export type CompanyHours = { timezone: string; businessHours: string };
export type DailyReportSettings = {
  enabled: boolean;
  ownerName: string;
  ownerPhone: string;
  sendHour: string;
  templateName: string;
  templateLanguage: string;
};

export type CompanySettings = CompanyDetails & CompanyHours & { dailyReport: DailyReportSettings };
export type ReportChannel = { type?: string; status?: string; outboundReady?: boolean; source?: string; metadata?: { source?: string } };

export function changedSettings<T extends object>(saved: T, draft: T): Partial<T> {
  const entries = (Object.keys(draft) as Array<keyof T>).flatMap(key => {
    const oldValue = saved[key];
    const newValue = draft[key];
    const value = typeof newValue === "string" ? newValue.trim() : newValue;
    return value !== oldValue ? [[key, value]] : [];
  });
  return Object.fromEntries(entries) as Partial<T>;
}

const hourPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function isCompanyHour(value: string) {
  return hourPattern.test(value);
}

export function readCompanyHours(value: string) {
  const range = value.match(/(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})/);
  const readTime = (time: string | undefined, fallback: string) => {
    const padded = time?.padStart(5, "0");
    return padded && isCompanyHour(padded) ? padded : fallback;
  };
  const weekdays = /seg\s*[-a]\s*sex|mon\s*[-a]\s*fri/i.test(value) || !/sab|dom|sat|sun/i.test(value);
  return { opening: readTime(range?.[1], "09:00"), closing: readTime(range?.[2], "18:00"), weekdays };
}

export function businessHoursForRouting(opening: string, closing: string, weekdays: boolean) {
  return `${weekdays ? "Seg-Sex" : "Seg-Dom"} ${opening}-${closing}`;
}

export function isStandardCompanyHours(value: string) {
  return /^seg\s*[-–]\s*(?:sex|dom)\s+\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}$/i.test(value.trim());
}

export function isCompanyTimezone(timezone: string) {
  if (!timezone || /^[-+]/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function isReportPhone(value: string) {
  const text = value.trim();
  if (!/^\+?[0-9(). -]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+")) return /^[1-9]\d{7,14}$/.test(digits);
  return /^[1-9]\d{9,10}$/.test(digits) || /^55[1-9]\d{9,10}$/.test(digits) || /^[1-9]\d{11,14}$/.test(digits);
}

export function hasCompanyReportChannel(items: ReportChannel[]) {
  return items.some(item => item.type === "whatsapp" && item.status === "active" && item.outboundReady === true &&
    item.source !== "agency_env" && item.metadata?.source !== "agency_env");
}
