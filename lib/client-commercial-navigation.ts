import { type AgendaCalendarMode, agendaCalendarMode, parseAgendaDate } from "./agenda-calendar";

const PATHS = {
  capture: "/cliente/painel/captacao",
  inbox: "/cliente/painel/inbox",
  crm: "/cliente/painel/crm",
  agenda: "/cliente/painel/agenda",
  proposals: "/cliente/painel/comercial",
  followUps: "/cliente/painel/follow-ups",
} as const;

type CommercialPage = keyof typeof PATHS;
export type CommercialSalesTab = "proposals" | "finance";
export type CrmFocusFilter = "all" | "today" | "needs_response" | "proposal" | "no_owner" | "hot";
type UrlParams = URLSearchParams | { toString: () => string };
const BASE = "https://cyprian.invalid";
const COMMON = ["leadId", "tenantId"];
const PARAMS: Record<CommercialPage, readonly string[]> = {
  capture: [...COMMON, "submissionId", "view"],
  inbox: [...COMMON, "chatId", "messageId", "messageGeneration", "messageRevision", "postSaleTaskId", "confirmAppointmentId", "appointmentNotice", "resumeQueue", "queue", "useSavedFilters", "status", "priority", "channel", "channelAccount", "assignedUser", "temperature", "ai", "conversationType", "campanha", "envio"],
  crm: [...COMMON, "view", "channel", "focus", "resumeList", "postSale"],
  agenda: [...COMMON, "appointmentId", "taskId", "view", "calendar", "date"],
  proposals: [...COMMON, "tab", "recordId", "chargeId", "proposalStatus", "financeStatus"],
  followUps: [...COMMON],
};

const RETURN_LABELS: Record<CommercialPage, string> = {
  capture: "Voltar à captação",
  inbox: "Voltar à conversa",
  crm: "Voltar à oportunidade",
  agenda: "Voltar à agenda",
  proposals: "Voltar às propostas",
  followUps: "Voltar aos retornos",
};

const NESTED_RETURN_PAGES: Partial<Record<CommercialPage, CommercialPage>> = {
  agenda: "crm",
  crm: "inbox",
  inbox: "capture",
  proposals: "inbox",
};
const INBOX_RECORD_PARAMS = ["leadId", "returnLeadId", "returnTo"] as const;
const INBOX_MESSAGE_PARAMS = ["messageId", "messageGeneration", "messageRevision", "messagePurpose", "postSaleTaskId", "confirmAppointmentId", "appointmentNotice"] as const;
const INBOX_CAMPAIGN_PARAMS = ["campanha", "envio"] as const;

export function commercialRecordId(value: unknown): string | null {
  return typeof value === "string" && value.length <= 180 && value.trim() === value && !!value
    && !/[/\\\u0000-\u001f\u007f]/u.test(value) && value !== "." && value !== ".." ? value : null;
}

export function crmLeadSelection(params: Pick<URLSearchParams, "getAll">) {
  const ids = params.getAll("leadId");
  const id = commercialRecordId(ids[0]);
  const invalid = ids.length > 0 && (!id || ids.some(value => value !== id));
  return { id: invalid ? null : id, invalid };
}

export function crmPostSaleLead(params: Pick<URLSearchParams, "getAll">) {
  const requested = params.getAll("postSale");
  return requested.length === 1 && requested[0] === "1" ? crmLeadSelection(params).id : null;
}

export function crmChannelFilter(value: string | null | undefined) {
  const channel = value?.trim().toLowerCase();
  return channel && channel !== "all" && channel.length <= 60 && !/[\u0000-\u001f\u007f]/u.test(channel)
    ? channel : "all";
}

export function crmFocusFilter(value: string | null | undefined): CrmFocusFilter {
  return value === "today" || value === "needs_response" || value === "proposal" || value === "no_owner" || value === "hot" ? value : "all";
}

export const CRM_LIST_SEARCH_LIMIT = 240;
type CrmListState = { search: string; stage: string; heat: string; owner: string };

function crmListKey(tenantId: string, userId: string) {
  return JSON.stringify(["cyprian-crm-list", tenantId, userId]);
}

export function rememberCrmList(tenantId: string, userId: string, leadId: string, state: CrmListState, storage?: QueueStorage) {
  if (!commercialRecordId(leadId)) return false;
  try {
    (storage ?? sessionStorage).setItem(crmListKey(tenantId, userId), JSON.stringify({
      leadId, ...state, search: state.search.slice(0, CRM_LIST_SEARCH_LIMIT),
    }));
    return true;
  } catch {
    return false;
  }
}

export function readCrmList(tenantId: string, userId: string, leadId: string, storage?: QueueStorage): CrmListState | null {
  try {
    const saved = JSON.parse((storage ?? sessionStorage).getItem(crmListKey(tenantId, userId)) || "null");
    if (saved?.leadId !== leadId || typeof saved.search !== "string") return null;
    const filter = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 240 ? value : "all";
    return {
      search: saved.search.slice(0, CRM_LIST_SEARCH_LIMIT),
      stage: filter(saved.stage), heat: filter(saved.heat), owner: filter(saved.owner),
    };
  } catch {
    return null;
  }
}

function appendQuery(path: string, query: URLSearchParams) {
  const suffix = query.toString();
  return suffix ? `${path}?${suffix}` : path;
}

export function commercialSalesTab(value: string | null | undefined): CommercialSalesTab {
  return value === "finance" ? "finance" : "proposals";
}

const SALES_FILTERS = {
  proposals: ["Rascunho", "Enviado", "Aprovado", "Perdido", "Substituída", "Vencida"],
  finance: ["pendente", "pago", "cancelado", "vencido", "estornado", "estorno_em_andamento", "due_soon"],
} satisfies Record<CommercialSalesTab, readonly string[]>;

export function commercialSalesFilter(tab: CommercialSalesTab, value: string | null | undefined) {
  return value && SALES_FILTERS[tab].includes(value) ? value : "all";
}

export function commercialSalesFilterKey(tab: CommercialSalesTab) {
  return tab === "finance" ? "financeStatus" : "proposalStatus";
}

export function commercialSalesTabFrom(params: Pick<URLSearchParams, "get">): CommercialSalesTab {
  const tab = params.get("tab");
  if (!tab && commercialSalesFilter("finance", params.get("financeStatus")) !== "all") return "finance";
  return commercialSalesTab(tab);
}

export function commercialSalesTabHref(current: URL, tab: CommercialSalesTab, options?: { recordId?: string | null; status?: string }) {
  if (current.pathname !== PATHS.proposals) return null;
  const url = new URL(current.href);
  const previousTab = commercialSalesTabFrom(current.searchParams);
  if (tab === "finance") url.searchParams.set("tab", tab);
  else url.searchParams.delete("tab");
  url.searchParams.delete(commercialSalesFilterKey(tab === "finance" ? "proposals" : "finance"));
  if (tab !== "finance" || options?.recordId !== undefined) url.searchParams.delete("chargeId");
  if (options?.recordId !== undefined) {
    const id = commercialRecordId(options.recordId);
    if (id) url.searchParams.set("recordId", id);
    else url.searchParams.delete("recordId");
  }
  if (options?.status !== undefined) {
    const status = commercialSalesFilter(tab, options.status);
    if (status === "all") url.searchParams.delete(commercialSalesFilterKey(tab));
    else url.searchParams.set(commercialSalesFilterKey(tab), status);
  }
  if (tab !== previousTab || url.searchParams.get("recordId") !== current.searchParams.get("recordId")) {
    const tenantId = current.searchParams.get("tenantId") || undefined;
    const leadId = current.searchParams.get("leadId");
    const origin = commercialReturn(current.searchParams, tenantId, leadId, "proposals");
    if (origin?.page === "proposals") {
      const previous = commercialReturn(new URL(origin.href, BASE).searchParams, tenantId, leadId, "proposals");
      if (previous && previous.page !== "proposals") url.searchParams.set("returnTo", previous.href);
      else {
        url.searchParams.delete("returnTo");
        url.searchParams.delete("returnLeadId");
      }
    }
  }
  return url.pathname + url.search + url.hash;
}

type CommercialReturn = { page: CommercialPage; href: string; label: string };

function isRelatedSaleReturn(current: Pick<URLSearchParams, "get">, origin: CommercialReturn, leadId: string) {
  if (origin.page !== "proposals" || !commercialRecordId(current.get("recordId")) || current.get("create")) return false;
  const source = new URL(origin.href, BASE).searchParams;
  return source.get("leadId") === leadId && Boolean(commercialRecordId(source.get("recordId"))) &&
    commercialSalesTabFrom(source) !== commercialSalesTabFrom(current);
}

function isExactChargeForLead(origin: Pick<URLSearchParams, "get">, leadId: string) {
  return origin.get("leadId") === leadId && commercialSalesTabFrom(origin) === "finance" &&
    Boolean(commercialRecordId(origin.get("recordId")));
}

function readReturn(raw: string | null | undefined, tenantId?: string, depth = 2): CommercialReturn | null {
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
      if (page === "capture" && param === "view" && value !== "entradas") continue;
      if (page === "capture" && param === "submissionId" && !commercialRecordId(value)) continue;
      if (page === "crm" && param === "channel") {
        const channel = crmChannelFilter(value);
        if (channel !== "all") search.set("channel", channel);
        continue;
      }
      if (page === "crm" && param === "focus" && crmFocusFilter(value) === "all") continue;
      if (page === "crm" && param === "resumeList" && (value !== "1" || !crmLeadSelection(url.searchParams).id)) continue;
      if (page === "crm" && param === "postSale" && !crmPostSaleLead(url.searchParams)) continue;
      if (page === "agenda" && param === "calendar" && !agendaCalendarMode(value)) continue;
      if (page === "agenda" && param === "date" && !parseAgendaDate(value)) continue;
      if (page === "proposals" && param === "tab" && value !== "finance") continue;
      if (page === "proposals" && param === "recordId" && !commercialRecordId(value)) continue;
      if (page === "proposals" && param === "chargeId" &&
        (url.searchParams.get("tab") !== "finance" || url.searchParams.has("recordId") || !commercialRecordId(value))) continue;
      if (page === "proposals" && (param === "proposalStatus" || param === "financeStatus")) {
        const tab = commercialSalesTabFrom(url.searchParams);
        if (param !== commercialSalesFilterKey(tab) || commercialSalesFilter(tab, value) === "all") continue;
      }
      if (param === "resumeQueue" && value !== "1") continue;
      if (page === "inbox" && param === "conversationType" && value !== "contacts" && value !== "groups") continue;
      if (page === "inbox" && (param === "campanha" || param === "envio") && !commercialRecordId(value)) continue;
      if (value && value.length <= 300) search.set(param, value);
    }
    if (tenantId) search.set("tenantId", tenantId);
    const nestedReturnPage = NESTED_RETURN_PAGES[page];
    if (depth > 0 && nestedReturnPage) {
      const leadId = commercialRecordId(search.get("leadId"));
      const returnLeadId = commercialRecordId(url.searchParams.get("returnLeadId"));
      if (leadId && leadId === returnLeadId) {
        const origin = readReturn(url.searchParams.get("returnTo"), tenantId, depth - 1);
        const originParams = origin ? new URL(origin.href, BASE).searchParams : null;
        const originLeadId = originParams?.get("leadId");
        const proposalFromOpportunity = page === "proposals" && origin?.page === "crm" && originLeadId === leadId;
        const relatedSale = page === "proposals" && origin && isRelatedSaleReturn(search, origin, leadId);
        const postSaleFromCharge = page === "crm" && search.has("postSale") && origin?.page === "proposals" &&
          originParams && isExactChargeForLead(originParams, leadId);
        if (origin && (origin.page === nestedReturnPage || proposalFromOpportunity || relatedSale || postSaleFromCharge) &&
          ((page !== "inbox" && page !== "agenda") || originLeadId === leadId) &&
          (page !== "crm" || !originLeadId || originLeadId === leadId)) {
          search.set("returnLeadId", leadId);
          search.set("returnTo", origin.href);
        }
      }
    }
    let label = RETURN_LABELS[page];
    if (page === "proposals") {
      const finance = commercialSalesTabFrom(search) === "finance";
      if (search.has("recordId") || search.has("chargeId")) label = finance ? "Voltar à cobrança" : "Voltar à proposta";
      else if (finance) label = "Voltar às cobranças";
    }
    return { page, href: appendQuery(PATHS[page], search), label };
  } catch {
    return null;
  }
}

export function commercialReturn(params: Pick<URLSearchParams, "get">, tenantId: string | undefined, leadId: string | null | undefined, fromPage?: CommercialPage) {
  const scopedLead = commercialRecordId(params.get("returnLeadId"));
  if (!tenantId || !scopedLead || scopedLead !== leadId) return null;
  const destination = readReturn(params.get("returnTo"), tenantId);
  if (fromPage === "proposals" && destination?.page === "proposals" && !isRelatedSaleReturn(params, destination, scopedLead)) return null;
  if (fromPage === "crm" && params.get("postSale") === "1" && destination?.page === "proposals" &&
    !isExactChargeForLead(new URL(destination.href, BASE).searchParams, scopedLead)) return null;
  if (destination?.page === "capture" || destination?.page === "agenda") {
    const destinationLead = new URL(destination.href, BASE).searchParams.get("leadId");
    if ((destination.page === "capture" || destinationLead) && destinationLead !== leadId) return null;
  }
  return destination;
}

export function commercialHref(page: CommercialPage, input: {
  tenantId?: string;
  leadId?: string | null;
  chatId?: string | null;
  appointmentId?: string | null;
  taskId?: string | null;
  postSaleTaskId?: string | null;
  submissionId?: string | null;
  view?: "list" | "pipeline" | "analytics" | "appointments" | "returns" | "overdue" | "entradas";
  crmChannel?: string | null;
  crmFocus?: CrmFocusFilter;
  crmResumeList?: boolean;
  crmPostSale?: boolean;
  inboxQueue?: "unassigned" | "assigned_waiting" | "sla_breached";
  calendar?: AgendaCalendarMode;
  date?: string;
  salesTab?: CommercialSalesTab;
  salesStatus?: string;
  recordId?: string | null;
  chargeId?: string | null;
  create?: "appointment" | "return" | "proposal";
  returnTo?: string | null;
} = {}) {
  const search = new URLSearchParams();
  const { tenantId, view, calendar, date, create, salesTab, salesStatus } = input;
  const leadId = commercialRecordId(input.leadId);
  const chatId = commercialRecordId(input.chatId);
  const appointmentId = commercialRecordId(input.appointmentId);
  const recordId = appointmentId || commercialRecordId(input.taskId);
  if (tenantId) search.set("tenantId", tenantId);
  if (leadId) search.set("leadId", leadId);
  if (page === "inbox" && chatId) {
    search.set("chatId", chatId);
    const postSaleTaskId = commercialRecordId(input.postSaleTaskId);
    if (postSaleTaskId) search.set("postSaleTaskId", postSaleTaskId);
  }
  if (page === "inbox" && input.inboxQueue) {
    search.set("queue", input.inboxQueue);
    search.set("useSavedFilters", "0");
  }
  const submissionId = commercialRecordId(input.submissionId);
  if (page === "capture" && submissionId) search.set("submissionId", submissionId);
  if (page === "agenda") {
    if (recordId) search.set(appointmentId ? "appointmentId" : "taskId", recordId);
    if (calendar) search.set("calendar", calendar);
    if (date && parseAgendaDate(date)) search.set("date", date);
  }
  if (view && PARAMS[page].includes("view")) search.set("view", view);
  if (page === "crm") {
    const channel = crmChannelFilter(input.crmChannel);
    if (channel !== "all") search.set("channel", channel);
    const focus = crmFocusFilter(input.crmFocus);
    if (focus !== "all") search.set("focus", focus);
    if (input.crmResumeList && leadId) search.set("resumeList", "1");
    if (input.crmPostSale && leadId) search.set("postSale", "1");
  }
  if (page === "agenda" && !recordId && (create === "appointment" || (leadId && create === "return"))) search.set("create", create);
  if (page === "proposals") {
    if (leadId && create === "proposal") {
      search.set("create", create);
    } else {
      const tab = salesTab || "proposals";
      if (tab === "finance") search.set("tab", "finance");
      const id = commercialRecordId(input.recordId);
      if (id) search.set("recordId", id);
      const chargeId = commercialRecordId(input.chargeId);
      if (tab === "finance" && !id && chargeId) search.set("chargeId", chargeId);
      const status = commercialSalesFilter(tab, salesStatus);
      if (status !== "all") search.set(commercialSalesFilterKey(tab), status);
    }
  }

  const origin = leadId && tenantId && readReturn(input.returnTo, tenantId);
  if (origin && (origin.page !== page || (page === "proposals" && isRelatedSaleReturn(search, origin, leadId)))) {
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
    for (const param of [...INBOX_MESSAGE_PARAMS, ...INBOX_RECORD_PARAMS, ...INBOX_CAMPAIGN_PARAMS]) current.delete(param);
  }
  current.set("tenantId", tenantId);
  current.set("chatId", chatId);
  current.set("resumeQueue", "1");
  return readReturn(appendQuery(PATHS.inbox, current), tenantId)?.href ?? null;
}

export function selectInboxConversation(current: URL, selectedChatId: string | null, resumeQueue = false) {
  if (selectedChatId !== null && !commercialRecordId(selectedChatId)) return null;
  if (current.pathname !== PATHS.inbox || current.searchParams.get("chatId") === selectedChatId) return null;
  const query = new URLSearchParams(current.search);
  for (const key of [...INBOX_MESSAGE_PARAMS, ...INBOX_CAMPAIGN_PARAMS, "resumeQueue"]) query.delete(key);
  const leadId = commercialRecordId(query.get("leadId"));
  const openingFromOpportunity = selectedChatId && !query.has("chatId") && leadId && query.get("returnLeadId") === leadId;
  if (!openingFromOpportunity) {
    for (const key of INBOX_RECORD_PARAMS) query.delete(key);
  }
  if (selectedChatId) {
    query.set("chatId", selectedChatId);
    if (resumeQueue) query.set("resumeQueue", "1");
  }
  else query.delete("chatId");
  return appendQuery(PATHS.inbox, query) + current.hash;
}

type InboxQueueState = { search: string; unreadOnly: boolean; waitingCustomerOnly: boolean };
type QueueStorage = Pick<Storage, "getItem" | "setItem">;

function inboxQueueReturnKey(tenantId: string, userId: string) {
  return JSON.stringify(["cyprian-inbox-queue", tenantId, userId]);
}

export function rememberInboxQueue(tenantId: string, userId: string, chatId: string, state: InboxQueueState, storage?: QueueStorage) {
  try {
    (storage ?? sessionStorage).setItem(inboxQueueReturnKey(tenantId, userId), JSON.stringify({
      chatId, search: state.search.slice(0, 120), unreadOnly: state.unreadOnly, waitingCustomerOnly: state.waitingCustomerOnly,
    }));
    return true;
  } catch {
    return false;
  }
}

export function readInboxQueue(tenantId: string, userId: string, chatId: string, storage?: QueueStorage): InboxQueueState | null {
  try {
    const saved = JSON.parse((storage ?? sessionStorage).getItem(inboxQueueReturnKey(tenantId, userId)) || "null");
    return saved?.chatId === chatId && typeof saved.search === "string" ? {
      search: saved.search.slice(0, 120), unreadOnly: saved.unreadOnly === true, waitingCustomerOnly: saved.waitingCustomerOnly === true,
    } : null;
  } catch { return null; }
}

export function closeConversationMessage(current: URL, chatId: string, messageId: string) {
  const url = new URL(current.href);
  if (url.pathname !== PATHS.inbox || url.searchParams.get("chatId") !== chatId || url.searchParams.get("messageId") !== messageId) return null;
  for (const field of ["messageId", "messageRevision", "messageGeneration", "messagePurpose"]) url.searchParams.delete(field);
  return url.pathname + url.search + url.hash;
}
