import { type AgendaCalendarMode, agendaCalendarMode, parseAgendaDate } from "./agenda-calendar";

const PATHS = {
  inbox: "/cliente/painel/inbox",
  crm: "/cliente/painel/crm",
  agenda: "/cliente/painel/agenda",
  proposals: "/cliente/painel/comercial",
  followUps: "/cliente/painel/follow-ups",
} as const;

type CommercialPage = keyof typeof PATHS;
export type CommercialSalesTab = "proposals" | "finance";
type UrlParams = URLSearchParams | { toString: () => string };
const BASE = "https://cyprian.invalid";
const COMMON = ["leadId", "tenantId"];
const PARAMS: Record<CommercialPage, readonly string[]> = {
  inbox: [...COMMON, "chatId", "messageId", "messageGeneration", "messageRevision", "postSaleTaskId", "queue", "status", "priority", "channel", "channelAccount", "assignedUser", "temperature", "ai"],
  crm: [...COMMON, "view"],
  agenda: [...COMMON, "appointmentId", "view", "calendar", "date"],
  proposals: [...COMMON, "tab"],
  followUps: [...COMMON],
};

const RETURN_LABELS: Record<CommercialPage, string> = {
  inbox: "Voltar à conversa",
  crm: "Voltar à oportunidade",
  agenda: "Voltar à agenda",
  proposals: "Voltar às propostas",
  followUps: "Voltar aos retornos",
};

export function commercialRecordId(value: unknown): string | null {
  return typeof value === "string" && value.length <= 180 && value.trim() === value && !!value
    && !/[/\\\u0000-\u001f\u007f]/u.test(value) && value !== "." && value !== ".." ? value : null;
}

function appendQuery(path: string, query: URLSearchParams) {
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function commercialSalesTab(value: string | null | undefined): CommercialSalesTab {
  return value === "finance" ? "finance" : "proposals";
}

export function commercialSalesTabHref(current: URL, tab: CommercialSalesTab) {
  if (current.pathname !== PATHS.proposals) return null;
  const url = new URL(current.href);
  if (tab === "finance") url.searchParams.set("tab", tab);
  else url.searchParams.delete("tab");
  return url.pathname + url.search + url.hash;
}

function readReturn(raw: string | null | undefined, tenantId?: string) {
  if (!raw?.startsWith("/cliente/painel/") || raw.length > 2000) return null;
  try {
    const url = new URL(raw, BASE);
    if (url.origin !== BASE) return null;
    const page = (Object.keys(PATHS) as CommercialPage[]).find((name) => PATHS[name] === url.pathname);
    if (!page) return null;

    const sourceTenant = url.searchParams.get("tenantId");
    if (sourceTenant && tenantId && sourceTenant !== tenantId) return null;
    const search = new URLSearchParams();
    for (const param of PARAMS[page]) {
      const value = url.searchParams.get(param);
      if (page === "agenda" && param === "calendar" && !agendaCalendarMode(value)) continue;
      if (page === "agenda" && param === "date" && !parseAgendaDate(value)) continue;
      if (page === "proposals" && param === "tab" && value !== "finance") continue;
      if (value && value.length <= 300) search.set(param, value);
    }
    if (tenantId) search.set("tenantId", tenantId);
    return { page, href: appendQuery(PATHS[page], search), label: RETURN_LABELS[page] };
  } catch {
    return null;
  }
}

export function commercialReturn(params: Pick<URLSearchParams, "get">, tenantId: string | undefined, leadId: string | null | undefined) {
  const scopedLead = commercialRecordId(params.get("returnLeadId"));
  if (!tenantId || !scopedLead || scopedLead !== leadId) return null;
  return readReturn(params.get("returnTo"), tenantId);
}

export function commercialHref(page: CommercialPage, input: {
  tenantId?: string;
  leadId?: string | null;
  chatId?: string | null;
  appointmentId?: string | null;
  view?: "list" | "pipeline" | "analytics" | "appointments" | "returns";
  calendar?: AgendaCalendarMode;
  date?: string;
  salesTab?: CommercialSalesTab;
  create?: "appointment" | "return" | "proposal";
  returnTo?: string | null;
} = {}) {
  const search = new URLSearchParams();
  const { tenantId } = input;
  const leadId = commercialRecordId(input.leadId);
  const chatId = commercialRecordId(input.chatId);
  const appointmentId = commercialRecordId(input.appointmentId);
  if (tenantId) search.set("tenantId", tenantId);
  if (leadId) search.set("leadId", leadId);
  if (page === "inbox" && chatId) search.set("chatId", chatId);
  if (page === "agenda") {
    if (appointmentId) search.set("appointmentId", appointmentId);
    if (input.calendar) search.set("calendar", input.calendar);
    if (input.date && parseAgendaDate(input.date)) search.set("date", input.date);
  }
  if (input.view && PARAMS[page].includes("view")) search.set("view", input.view);
  if (page === "agenda" && !appointmentId && (input.create === "appointment" || (leadId && input.create === "return"))) {
    search.set("create", input.create);
  }
  if (page === "proposals" && leadId && input.create === "proposal") search.set("create", input.create);
  if (page === "proposals" && input.salesTab === "finance" && !search.has("create")) search.set("tab", "finance");

  const origin = leadId && tenantId && readReturn(input.returnTo, tenantId);
  if (origin && origin.page !== page) {
    search.set("returnLeadId", leadId);
    search.set("returnTo", origin.href);
  }
  return appendQuery(PATHS[page], search);
}

export function clearCommercialCreation(page: "agenda" | "proposals", leadId: string) {
  const url = new URL(window.location.href);
  if (url.pathname !== PATHS[page] || (url.searchParams.get("leadId") || "") !== leadId || !url.searchParams.has("create")) return;
  url.searchParams.delete("create");
  window.history.replaceState(null, "", url);
}

export function commercialConversationOrigin(params: UrlParams, tenantId: string | undefined, selectedChatId: string | null) {
  const chatId = commercialRecordId(selectedChatId);
  if (!tenantId || !chatId) return null;
  const current = new URLSearchParams(params.toString());
  if (current.get("chatId") !== chatId) {
    for (const param of ["leadId", "messageId", "messageGeneration", "messageRevision", "postSaleTaskId"]) current.delete(param);
  }
  current.set("tenantId", tenantId);
  current.set("chatId", chatId);
  return readReturn(appendQuery(PATHS.inbox, current), tenantId)?.href ?? null;
}
