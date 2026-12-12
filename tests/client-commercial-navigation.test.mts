import assert from "node:assert/strict";
import test from "node:test";
import {
  closeConversationMessage, commercialConversationOrigin, commercialHref, commercialRecordId, commercialReturn,
  commercialSalesFilter, commercialSalesTab, commercialSalesTabFrom, commercialSalesTabHref, CRM_LIST_SEARCH_LIMIT,
  crmChannelFilter, crmLeadSelection, crmPostSaleLead, readCrmList, readInboxQueue, rememberCrmList, rememberInboxQueue, selectInboxConversation,
} from "../lib/client-commercial-navigation.ts";
import { activeSalesChargeReview, commercialFinanceStatus, proposalChargeReviews, upcomingSalesCharges } from "../lib/client-commercial-finance.ts";
import { campaignReplyHref, campaignRunFromQuery, campaignRunHref } from "../lib/campaign-run-results.ts";

test("a proposal only displays charge reviews from that proposal and customer", () => {
  const action = { type: "review_charge", leadId: "cliente", status: "pending_approval", payload: { budgetId: "proposta" } };
  const selected = { ...action, id: "revisão-certa" };
  const rows = [
    { ...action, id: "outra-proposta", payload: { budgetId: "outra" } },
    { ...action, id: "outro-cliente", leadId: "outro" },
    { ...action, id: "avulsa", payload: { budgetId: null } },
    { ...action, id: "finalizada", status: "executed" },
    { ...action, id: "outro-tipo", type: "review_proposal" },
    selected,
  ];
  assert.deepEqual(proposalChargeReviews(rows, { id: "proposta", leadId: "cliente" }), [selected]);
  assert.deepEqual(proposalChargeReviews(rows, { id: "proposta" }), []);
  for (const status of ["pending_approval", "approved", "executing", "execution_failed"]) {
    assert.equal(activeSalesChargeReview({ ...action, status }), true);
  }
});
import { GET as legacyPipeline } from "../app/cliente/painel/pipeline/route.ts";

test("the agenda return restores its selected calendar date and ignores invalid preferences", () => {
  const leadId = "lead-a";
  const tenantId = "workspace-a";
  const returnTo = commercialHref("agenda", { tenantId, leadId, calendar: "week", date: "2026-12-04", view: "returns" });
  const params = new URL(commercialHref("inbox", { tenantId, leadId, returnTo }), "https://cyprian.invalid").searchParams;
  const restored = new URL(commercialReturn(params, tenantId, leadId)!.href, "https://cyprian.invalid").searchParams;
  assert.equal(restored.get("calendar"), "week");
  assert.equal(restored.get("date"), "2026-12-04");
  assert.equal(restored.get("view"), "returns");

  params.set("returnTo", "/cliente/painel/agenda?calendar=other&date=2026-12-99");
  assert.equal(commercialReturn(params, tenantId, leadId)?.href, "/cliente/painel/agenda?tenantId=workspace-a");
});

const tenantId = "workspace-1";
const leadId = "lead-1";
const query = (href: string) => new URL(href, "https://cyprian.invalid").searchParams;

test("opening another conversation preserves the company and queue without carrying over a previous message", () => {
  const current = new URL("/cliente/painel/inbox?tenantId=workspace-1&chatId=a&messageId=m&messageGeneration=1&messageRevision=2&messagePurpose=qualification&postSaleTaskId=t&confirmAppointmentId=meeting-1&resumeQueue=1&queue=assigned#thread", "https://cyprian.invalid");
  assert.equal(selectInboxConversation(current, "b"), "/cliente/painel/inbox?tenantId=workspace-1&chatId=b&queue=assigned#thread");
  assert.equal(selectInboxConversation(current, "b", true), "/cliente/painel/inbox?tenantId=workspace-1&chatId=b&queue=assigned&resumeQueue=1#thread");
  assert.equal(selectInboxConversation(current, null), "/cliente/painel/inbox?tenantId=workspace-1&queue=assigned#thread");
  assert.equal(selectInboxConversation(current, "a"), null);
  assert.equal(selectInboxConversation(current, "other/path"), null);
  assert.equal(selectInboxConversation(new URL("https://cyprian.invalid/cliente/painel/crm"), "b"), null);
});

test("a campaign reply opens its exact message and returns to the original dispatch", () => {
  const run = { campaignId: "campanha-a", runId: "envio-a" };
  const proof = { chatId: "conversa-a", messageId: "mensagem-a", generation: "001799999999:000000001" };
  const target = new URL(campaignReplyHref(tenantId, run, proof)!, "https://cyprian.invalid");
  assert.equal(target.pathname, "/cliente/painel/inbox");
  const expected = { chatId: proof.chatId, messageId: proof.messageId, messageGeneration: proof.generation, messagePurpose: "campaign_reply" };
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(target.searchParams.get(name), value);
  }
  assert.deepEqual(campaignRunFromQuery(target.searchParams, tenantId), run);
  assert.equal(campaignRunFromQuery(target.searchParams, "outra-empresa"), null);
  const closed = query(closeConversationMessage(target, proof.chatId, proof.messageId)!);
  assert.equal(closed.get("messageId"), null);
  assert.equal(campaignRunHref(tenantId, campaignRunFromQuery(closed, tenantId)!), campaignRunHref(tenantId, run));
  assert.equal(campaignRunFromQuery(query(selectInboxConversation(target, "nova")!), tenantId), null);
  assert.equal(campaignReplyHref(tenantId, run, { ...proof, generation: "old" }), null);
});
test("the first conversation chosen for an appointment can return to it, while switching threads clears the appointment context", () => {
  const agenda = commercialHref("agenda", { tenantId, leadId, appointmentId: "meeting-1", view: "appointments", calendar: "list" });
  const inbox = commercialHref("inbox", { tenantId, leadId, inboxQueue: "assigned", returnTo: agenda });
  const first = selectInboxConversation(new URL(inbox, "https://cyprian.invalid"), "chat-a")!;
  assert.equal(query(first).get("chatId"), "chat-a");
  assert.equal(normalizedHref(commercialReturn(query(first), tenantId, leadId)!.href), normalizedHref(agenda));
  assert.equal(commercialReturn(query(first), tenantId, "other-lead"), null);
  const second = selectInboxConversation(new URL(first, "https://cyprian.invalid"), "chat-b")!;
  assert.equal(query(second).get("chatId"), "chat-b");
  assert.equal(query(second).get("queue"), "assigned");
  for (const field of ["leadId", "returnLeadId", "returnTo"]) assert.equal(query(second).has(field), false);
});

test("a post-sale draft has an exact task to return to and keeps that task's CRM origin", () => {
  const crm = commercialHref("crm", { tenantId, leadId, view: "pipeline", crmFocus: "hot" });
  const taskId = "delivery-thank-you";
  const agenda = commercialHref("agenda", { tenantId, leadId, taskId, view: "returns", returnTo: crm });
  const inbox = commercialHref("inbox", { tenantId, leadId, chatId: "chat-a", postSaleTaskId: taskId, returnTo: agenda });
  assert.equal(query(inbox).get("postSaleTaskId"), taskId);
  const agendaReturn = commercialReturn(query(inbox), tenantId, leadId)!;
  assert.equal(query(agendaReturn.href).get("taskId"), taskId);
  assert.equal(normalizedHref(commercialReturn(query(agendaReturn.href), tenantId, leadId)!.href), normalizedHref(crm));
  assert.equal(query(commercialHref("inbox", { tenantId, leadId, postSaleTaskId: taskId })).has("postSaleTaskId"), false);
  const foreign = commercialHref("agenda", { tenantId, leadId: "other-lead", taskId, view: "returns" });
  const invalid = query(inbox);
  invalid.set("returnTo", foreign);
  assert.equal(commercialReturn(invalid, tenantId, leadId), null);
});
function normalizedHref(href: string) {
  const url = new URL(href, "https://cyprian.invalid");
  url.searchParams.sort();
  return url.pathname + url.search + url.hash;
}

test("the legacy pipeline bookmark keeps repeated filters and validates the selected customer", () => {
  const response = legacyPipeline(new Request(
    "https://cyprian.invalid/cliente/painel/pipeline?tenantId=workspace-1&filter=active&filter=pending&view=list&leadId=lead-1&leadId=lead-1",
  ));
  assert.equal(response.status, 307);
  const location = new URL(response.headers.get("location")!, "https://cyprian.invalid");
  assert.equal(location.pathname, "/cliente/painel/crm");
  assert.deepEqual(location.searchParams.getAll("view"), ["pipeline"]);
  assert.deepEqual(location.searchParams.getAll("filter"), ["active", "pending"]);
  assert.equal(location.searchParams.get("tenantId"), tenantId);
  assert.deepEqual(crmLeadSelection(location.searchParams), { id: leadId, invalid: false });
  location.searchParams.append("leadId", "other-customer");
  assert.deepEqual(crmLeadSelection(location.searchParams), { id: null, invalid: true });
  assert.deepEqual(crmLeadSelection(new URLSearchParams({ leadId: "invalid/customer" })), { id: null, invalid: true });
  assert.deepEqual(crmLeadSelection(new URLSearchParams()), { id: null, invalid: false });
});

test("the CRM restores a valid channel on return to the same customer and company", () => {
  const origin = commercialHref("crm", { tenantId, leadId, view: "pipeline", crmChannel: "META_ADS" });
  const agenda = query(commercialHref("agenda", { tenantId, leadId, returnTo: origin }));
  assert.equal(query(commercialReturn(agenda, tenantId, leadId)!.href).get("channel"), "meta_ads");
  assert.equal(commercialReturn(agenda, "other-tenant", leadId), null);
  assert.equal(crmChannelFilter(" ".repeat(70)), "all");
  assert.equal(crmChannelFilter("a\nb"), "all");
});

test("a CRM return can resume the same customer list without adding its filters to the URL", () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const snapshot = { search: "Mariana", stage: "negociacao", heat: "quente", owner: "Vendedora 1" };
  assert.equal(rememberCrmList(tenantId, "manager", leadId, snapshot, storage), true);
  assert.deepEqual(readCrmList(tenantId, "manager", leadId, storage), snapshot);
  assert.equal(readCrmList(tenantId, "seller", leadId, storage), null);
  assert.equal(readCrmList("other-tenant", "manager", leadId, storage), null);
  assert.equal(readCrmList(tenantId, "manager", "other-lead", storage), null);
  const origin = commercialHref("crm", { tenantId, leadId, view: "pipeline", crmChannel: "instagram", crmResumeList: true });
  const agenda = query(commercialHref("agenda", { tenantId, leadId, returnTo: origin }));
  const destination = commercialReturn(agenda, tenantId, leadId);
  assert.equal(destination?.page, "crm");
  const restoredParams = query(destination!.href);
  const originParams = query(origin);
  restoredParams.sort();
  originParams.sort();
  assert.deepEqual([...restoredParams], [...originParams]);
  assert.equal(query(origin).get("resumeList"), "1");
  assert.equal(query(origin).get("q"), null);
  assert.equal(origin.includes(snapshot.search), false);
  assert.equal(query(commercialHref("crm", { tenantId, crmResumeList: true })).has("resumeList"), false);
  assert.equal(rememberCrmList(tenantId, "manager", leadId, { ...snapshot, search: "a".repeat(500) }, storage), true);
  assert.equal(readCrmList(tenantId, "manager", leadId, storage)?.search.length, CRM_LIST_SEARCH_LIMIT);
  const disabled = { getItem() { throw new Error(); }, setItem() { throw new Error(); } };
  assert.equal(rememberCrmList(tenantId, "manager", leadId, snapshot, disabled), false);
  assert.equal(readCrmList(tenantId, "manager", leadId, disabled), null);
});

test("a return can be scheduled directly and points to the exact conversation and message", () => {
  const original = new URLSearchParams({ tenantId, chatId: "second-chat", messageId: "message-4", queue: "assigned" });
  const origin = commercialConversationOrigin(original, tenantId, "second-chat");
  const params = query(commercialHref("agenda", { tenantId, leadId, create: "return", view: "returns", returnTo: origin }));
  assert.equal(params.get("create"), "return");
  assert.equal(params.get("view"), "returns");
  assert.equal(params.get("leadId"), leadId);
  assert.deepEqual(commercialReturn(params, tenantId, leadId), {
    page: "inbox", href: origin, label: "Voltar à conversa",
  });
  assert.equal(query(origin!).get("chatId"), "second-chat");
  assert.equal(query(origin!).get("messageId"), "message-4");
  assert.equal(query(origin!).get("queue"), "assigned");
});

test("the CRM opens the exact agenda record and restores the opportunity with its source conversation", () => {
  const chat = commercialHref("inbox", { tenantId, leadId, chatId: "source-chat", inboxQueue: "assigned" });
  const crm = commercialHref("crm", {
    tenantId, leadId, view: "pipeline", crmResumeList: true, crmChannel: "site_chat", returnTo: chat,
  });
  for (const [idKey, target] of [
    ["taskId", { taskId: "call-1", view: "returns" }],
    ["appointmentId", { appointmentId: "meeting-1", view: "appointments" }],
  ] as const) {
    const agenda = query(commercialHref("agenda", { tenantId, leadId, calendar: "list", returnTo: crm, ...target }));
    assert.equal(agenda.get(idKey), idKey === "taskId" ? "call-1" : "meeting-1");
    assert.equal(agenda.get("view"), target.view);
    const opportunity = commercialReturn(agenda, tenantId, leadId);
    assert.equal(opportunity?.page, "crm");
    assert.equal(normalizedHref(opportunity!.href), normalizedHref(crm));
    assert.equal(normalizedHref(commercialReturn(query(opportunity!.href), tenantId, leadId)!.href), normalizedHref(chat));
  }

  for (const scope of [{ tenantId: "foreign-tenant", leadId }, { tenantId, leadId: "other-lead" }]) {
    const foreignChat = commercialHref("inbox", { ...scope, chatId: "other-chat" });
    const invalidOrigin = query(crm);
    invalidOrigin.set("returnTo", foreignChat);
    const safeReturn = commercialHref("agenda", { tenantId, leadId, taskId: "call-1", returnTo: `/cliente/painel/crm?${invalidOrigin}` });
    const opportunity = commercialReturn(query(safeReturn), tenantId, leadId);
    assert.equal(opportunity?.page, "crm");
    assert.equal(commercialReturn(query(opportunity!.href), tenantId, leadId), null);
  }
});

test("selecting a new conversation drops links specific to the previous one", () => {
  const original = new URLSearchParams({
    tenantId, chatId: "old-chat", leadId: "old-lead", messageId: "old-message", postSaleTaskId: "old-task", queue: "unassigned",
  });
  const params = query(commercialConversationOrigin(original, tenantId, "new-chat")!);
  assert.equal(params.get("chatId"), "new-chat");
  assert.equal(params.get("queue"), "unassigned");
  for (const field of ["messageId", "leadId", "postSaleTaskId"]) assert.equal(params.has(field), false);
});

test("a return link is scoped to the selected workspace and lead and rejects unrelated paths", () => {
  const params = new URLSearchParams({ returnLeadId: leadId, returnTo: "/cliente/painel/inbox?tenantId=workspace-2&chatId=foreign" });
  assert.equal(commercialReturn(params, tenantId, leadId), null);
  for (const href of ["//cyprian.invalid/cliente/painel/inbox", "https://other.invalid/cliente/painel/inbox", "/cliente/painel/../billing", "/cliente/painel/settings"]) {
    params.set("returnTo", href);
    assert.equal(commercialReturn(params, tenantId, leadId), null, href);
  }
  params.set("returnTo", "/cliente/painel/crm?view=list&create=proposal&returnTo=ignored");
  assert.equal(commercialReturn(params, tenantId, "different-lead"), null);
  assert.equal(commercialReturn(params, undefined, leadId), null);
  assert.equal(commercialReturn(params, tenantId, leadId)?.href, "/cliente/painel/crm?view=list&tenantId=workspace-1");
});

test("an exact capture entry stays linked through the origin conversation and proposal", () => {
  const capture = commercialHref("capture", { tenantId, leadId, submissionId: "entrada-7", view: "entradas" });
  const chat = commercialHref("inbox", { tenantId, leadId, chatId: "chat-site", returnTo: capture });
  const origin = commercialConversationOrigin(query(chat), tenantId, "chat-site");
  const proposal = commercialHref("proposals", { tenantId, leadId, create: "proposal", returnTo: origin });
  const restoredChat = commercialReturn(query(proposal), tenantId, leadId)!;
  assert.equal(query(restoredChat.href).get("chatId"), "chat-site");
  const restoredEntry = commercialReturn(query(restoredChat.href), tenantId, leadId)!;
  assert.equal(restoredEntry.page, "capture");
  assert.equal(restoredEntry.label, "Voltar à captação");
  assert.equal(normalizedHref(restoredEntry.href), normalizedHref(capture));
  assert.equal(commercialReturn(query(restoredChat.href), "other-tenant", leadId), null);
  assert.equal(commercialReturn(query(restoredChat.href), tenantId, "other-lead"), null);
  const forged = query(restoredChat.href);
  forged.set("returnTo", capture.replace("leadId=lead-1", "leadId=other-lead"));
  assert.equal(commercialReturn(forged, tenantId, leadId), null);
});

test("only supported pages launch a form and explicit appointments stay in detail mode", () => {
  assert.equal(query(commercialHref("agenda", { tenantId, leadId, appointmentId: "apt", create: "appointment" })).has("create"), false);
  assert.equal(query(commercialHref("agenda", { tenantId, create: "appointment" })).get("create"), "appointment");
  assert.equal(query(commercialHref("agenda", { tenantId, create: "return" })).has("create"), false);
  assert.equal(query(commercialHref("proposals", { tenantId, create: "proposal" })).has("create"), false);
  assert.equal(query(commercialHref("inbox", { tenantId, leadId, create: "return" })).has("create"), false);
  assert.equal(query(commercialHref("proposals", { tenantId, leadId, create: "proposal" })).get("create"), "proposal");
  assert.equal(commercialRecordId("workspace/1"), null);
  assert.equal(commercialRecordId(".."), null);
  assert.equal(commercialRecordId(" leading-space"), null);
});

test("changing sales tabs retains the exact lead, company and back link", () => {
  const task = commercialHref("inbox", { tenantId, leadId, chatId: "conversation" });
  const start = commercialHref("proposals", { tenantId, leadId, returnTo: task });
  const current = new URL(start + "#revisao", "https://cyprian.invalid");
  const finance = commercialSalesTabHref(current, "finance")!;
  const location = new URL(finance, "https://cyprian.invalid");
  assert.equal(location.hash, "#revisao");
  assert.equal(commercialSalesTab(location.searchParams.get("tab")), "finance");
  assert.equal(location.searchParams.get("leadId"), leadId);
  assert.equal(location.searchParams.get("tenantId"), tenantId);
  assert.equal(normalizedHref(commercialReturn(location.searchParams, tenantId, leadId)!.href), normalizedHref(task));
  assert.equal(commercialSalesTabHref(location, "proposals"), start + "#revisao");
  assert.equal(commercialSalesTab(current.searchParams.get("tab")), "proposals");
  assert.equal(commercialSalesTab("other"), "proposals");
  assert.equal(commercialSalesTabHref(new URL(task, "https://cyprian.invalid"), "finance"), null);
});

test("the customer record returns to the associated sales tab with a safe fallback", () => {
  const charges = commercialHref("proposals", { tenantId, leadId, salesTab: "finance" });
  assert.equal(query(charges).get("tab"), "finance");
  const customer = query(commercialHref("crm", { tenantId, leadId, returnTo: charges }));
  assert.equal(normalizedHref(commercialReturn(customer, tenantId, leadId)!.href), normalizedHref(charges));
  assert.equal(commercialReturn(customer, "another-company", leadId), null);
  customer.set("returnTo", charges.replace("tab=finance", "tab=invalid"));
  assert.equal(normalizedHref(commercialReturn(customer, tenantId, leadId)!.href), normalizedHref(commercialHref("proposals", { tenantId, leadId })));
  assert.equal(query(commercialHref("proposals", { tenantId, leadId, salesTab: "finance", create: "proposal" })).has("tab"), false);
});

test("a sales detail survives an opportunity visit with its invoice, filter and original conversation", () => {
  const origin = commercialHref("inbox", { tenantId, leadId, chatId: "conversation" });
  const sale = commercialHref("proposals", { tenantId, leadId, salesTab: "finance", recordId: "charge-exact", salesStatus: "due_soon", returnTo: origin });
  const customer = query(commercialHref("crm", { tenantId, leadId, returnTo: sale }));
  const restored = commercialReturn(customer, tenantId, leadId)!;
  assert.equal(restored.page, "proposals");
  assert.equal(restored.label, "Voltar à cobrança");
  assert.equal(query(restored.href).get("recordId"), "charge-exact");
  assert.equal(query(restored.href).get("financeStatus"), "due_soon");
  assert.equal(normalizedHref(commercialReturn(query(restored.href), tenantId, leadId)!.href), normalizedHref(origin));
  assert.equal(commercialReturn(customer, tenantId, "different-lead"), null);

  customer.set("returnTo", sale.replace("returnLeadId=lead-1", "returnLeadId=other-lead"));
  assert.equal(query(commercialReturn(customer, tenantId, leadId)!.href).has("returnTo"), false);
  const stale = new URL(sale, "https://cyprian.invalid");
  const previous = query(commercialSalesTabHref(stale, "proposals", { recordId: "exact-proposal" })!);
  assert.equal(previous.get("recordId"), "exact-proposal");
  assert.equal(previous.has("financeStatus"), false);
  assert.equal(previous.get("returnLeadId"), leadId);
  assert.equal(commercialSalesTabFrom(new URLSearchParams({ financeStatus: "pendente" })), "finance");
  assert.equal(commercialSalesTabFrom(new URLSearchParams({ financeStatus: "invalid" })), "proposals");
  assert.equal(commercialSalesFilter("finance", "Rascunho"), "all");
});

test("a linked proposal keeps the precise charge, finance filter and original opportunity", () => {
  const opportunity = commercialHref("crm", { tenantId, leadId, view: "pipeline", crmChannel: "instagram" });
  const charge = commercialHref("proposals", {
    tenantId, leadId, salesTab: "finance", salesStatus: "pago", recordId: "paid-charge", returnTo: opportunity,
  });
  const proposal = commercialHref("proposals", { tenantId, leadId, recordId: "accepted-deal", returnTo: charge });
  const back = commercialReturn(query(proposal), tenantId, leadId, "proposals");
  assert.equal(back?.label, "Voltar à cobrança");
  assert.equal(normalizedHref(back!.href), normalizedHref(charge));
  assert.equal(normalizedHref(commercialReturn(query(back!.href), tenantId, leadId, "proposals")!.href), normalizedHref(opportunity));

  const customer = commercialHref("crm", { tenantId, leadId, returnTo: proposal });
  const restored = commercialReturn(query(customer), tenantId, leadId);
  assert.equal(normalizedHref(restored!.href), normalizedHref(proposal));
  const selected = new URL(proposal, "https://cyprian.invalid");
  const changed = query(commercialSalesTabHref(selected, "proposals", { recordId: "another-proposal" })!);
  assert.equal(commercialReturn(changed, tenantId, leadId, "proposals")?.page, "crm");
  const closed = query(commercialSalesTabHref(selected, "proposals", { recordId: null })!);
  assert.equal(commercialReturn(closed, tenantId, leadId, "proposals")?.page, "crm");

  const inverse = commercialHref("proposals", { tenantId, leadId, salesTab: "finance", recordId: "another-charge", returnTo:
    commercialHref("proposals", { tenantId, leadId, recordId: "accepted-deal", salesStatus: "Aprovado" }) });
  const proposalBack = commercialReturn(query(inverse), tenantId, leadId, "proposals");
  assert.equal(proposalBack?.label, "Voltar à proposta");
  assert.equal(query(proposalBack!.href).get("proposalStatus"), "Aprovado");
});

test("linked sale returns require an exact record in the other tab for the same customer and company", () => {
  const target = { tenantId, leadId, recordId: "expected-proposal" };
  const finance = { ...target, salesTab: "finance" as const, recordId: "expected-charge" };
  const invalidOrigins = [
    commercialHref("proposals", { ...finance, leadId: "other-customer" }),
    commercialHref("proposals", { ...finance, tenantId: "other-company" }),
    commercialHref("proposals", { ...finance, recordId: null, chargeId: "charge-review" }),
    commercialHref("proposals", { ...target, recordId: "another-proposal" }),
  ];
  for (const returnTo of invalidOrigins) {
    assert.equal(query(commercialHref("proposals", { ...target, returnTo })).has("returnTo"), false);
    assert.equal(commercialReturn(new URLSearchParams({ recordId: target.recordId, returnLeadId: leadId, returnTo }),
      tenantId, leadId, "proposals"), null);
  }
  const charge = commercialHref("proposals", finance);
  assert.equal(query(commercialHref("proposals", { tenantId, leadId, create: "proposal", returnTo: charge })).has("returnTo"), false);
});

test("an agenda task can return to the customer's post-sale and the precise paid charge", () => {
  const charge = commercialHref("proposals", { tenantId, leadId, salesTab: "finance", salesStatus: "pago", recordId: "charge-paid" });
  const crm = commercialHref("crm", { tenantId, leadId, crmPostSale: true, returnTo: charge });
  assert.equal(crmPostSaleLead(query(crm)), leadId);
  const agenda = commercialHref("agenda", { tenantId, leadId, taskId: "post-sale-task", returnTo: crm });
  const fromAgenda = commercialReturn(query(agenda), tenantId, leadId);
  assert.equal(fromAgenda?.page, "crm");
  assert.equal(crmPostSaleLead(query(fromAgenda!.href)), leadId);
  const fromCrm = commercialReturn(query(fromAgenda!.href), tenantId, leadId, "crm");
  assert.equal(fromCrm?.label, "Voltar à cobrança");
  assert.equal(normalizedHref(fromCrm!.href), normalizedHref(charge));

  const invalid = query(crm);
  invalid.append("leadId", "other-customer");
  assert.equal(crmPostSaleLead(invalid), null);
  assert.equal(crmPostSaleLead(new URLSearchParams({ postSale: "1" })), null);

  const foreign = query(crm);
  foreign.set("returnTo", charge.replace("leadId=lead-1", "leadId=other-customer"));
  assert.equal(commercialReturn(foreign, tenantId, leadId, "crm"), null);
});

test("the upcoming charge filter uses the same billable records on the dashboard and list", () => {
  const due = { status: "pendente", tipo: "Receita", vencimento: "2026-12-05" };
  const result = upcomingSalesCharges([
    { ...due, id: "today" },
    { ...due, id: "last-day", vencimento: "2026-12-10" },
    { ...due, id: "outside", vencimento: "2026-12-11" },
    { ...due, id: "past", vencimento: "2026-12-04" },
    { ...due, id: "paid", status: "pago" },
    { ...due, id: "refunded", status: "estornado" },
    { ...due, id: "expense", tipo: "Despesa" },
    { ...due, id: "subscription", asaasSubscriptionId: "plan-cyprian" },
    { ...due, id: "asaas_subscription_legacy", asaasSubscriptionId: "plan-legacy", contractAutoBilling: true },
    { ...due, id: "malformed", vencimento: "2026-12-99" },
    { ...due, id: "proposal-forecast", orcamentoId: "proposal-a", sourceMutationId: "approved-a" },
    { ...due, id: "budget_revenue_reserved", orcamentoId: "proposal-c", commercialAgentActionId: "awaiting-asaas" },
    { ...due, id: "issued-from-proposal", orcamentoId: "proposal-b", sourceMutationId: "approved-b", asaasChargeId: "asaas-b" },
  ], "2026-12-05", "plan-cyprian");
  assert.deepEqual(result.map(row => [row.item.id, row.dueDay]), [
    ["today", "2026-12-05"], ["last-day", "2026-12-10"], ["issued-from-proposal", "2026-12-05"],
  ]);
});

test("commercial charges distinguish overdue, refunded and refund pending provider records", () => {
  const asaasChargeId = "payment-1";
  assert.equal(commercialFinanceStatus({ status: "atrasado", asaasChargeId }), "vencido");
  assert.equal(commercialFinanceStatus({ status: "cancelado", asaasChargeId, asaasEvent: "PAYMENT_REFUNDED" }), "estornado");
  assert.equal(commercialFinanceStatus({ status: "cancelado", asaasChargeId, asaasEvent: "PAYMENT_REFUND_IN_PROGRESS" }), "estorno_em_andamento");
  assert.equal(commercialFinanceStatus({ status: "cancelado", asaasChargeId, asaasEvent: "PAYMENT_DELETED" }), "cancelado");
  assert.equal(commercialFinanceStatus({ status: "pago", asaasChargeId, asaasEvent: "PAYMENT_REFUNDED" }), "pago");
  assert.equal(commercialFinanceStatus({ status: "cancelado", asaasEvent: "PAYMENT_REFUNDED" }), "cancelado");
  assert.equal(commercialSalesFilter("finance", "estorno_em_andamento"), "estorno_em_andamento");
});

test("queue context is kept in the tab and scoped to the actor and exact conversation", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  const state = { search: "cliente de teste", unreadOnly: true, waitingCustomerOnly: false };
  assert.equal(rememberInboxQueue(tenantId, "user-a", "chat-a", state, storage), true);
  assert.deepEqual(readInboxQueue(tenantId, "user-a", "chat-a", storage), state);
  assert.equal(readInboxQueue(tenantId, "user-a", "chat-b", storage), null);
  assert.equal(readInboxQueue(tenantId, "user-b", "chat-a", storage), null);
  assert.equal(readInboxQueue("other", "user-a", "chat-a", storage), null);
  assert.equal(query(commercialConversationOrigin(new URLSearchParams(), tenantId, "chat-a")!).get("resumeQueue"), "1");
  assert.equal(query(commercialConversationOrigin(new URLSearchParams("conversationType=contacts"), tenantId, "chat-a")!).get("conversationType"), "contacts");
  assert.equal(rememberInboxQueue(tenantId, "user-a", "chat-a", state, {
    ...storage, setItem: () => { throw new Error("storage unavailable"); },
  }), false);
});

test("closing the referenced message preserves the Inbox destination and its filters", () => {
  const url = new URL("/cliente/painel/inbox?chatId=a&messageId=b&messageRevision=2&resumeQueue=1#thread", "https://cyprian.invalid");
  assert.equal(closeConversationMessage(url, "a", "b"), "/cliente/painel/inbox?chatId=a&resumeQueue=1#thread");
  assert.equal(closeConversationMessage(url, "a", "old"), null);
});
