import assert from "node:assert/strict";
import test from "node:test";
import { closeConversationMessage, readInboxQueue, rememberInboxQueue, commercialConversationOrigin, commercialHref, commercialRecordId, commercialReturn, commercialSalesTab, commercialSalesTabHref } from "../lib/client-commercial-navigation.ts";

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
function normalizedHref(href: string) {
  const url = new URL(href, "https://cyprian.invalid");
  url.searchParams.sort();
  return url.pathname + url.search + url.hash;
}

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

test("queue context is kept in the tab and scoped to the actor and exact conversation", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  const state = { search: "cliente de teste", unreadOnly: true, waitingCustomerOnly: false };
  rememberInboxQueue(tenantId, "user-a", "chat-a", state, storage);
  assert.deepEqual(readInboxQueue(tenantId, "user-a", "chat-a", storage), state);
  assert.equal(readInboxQueue(tenantId, "user-a", "chat-b", storage), null);
  assert.equal(readInboxQueue(tenantId, "user-b", "chat-a", storage), null);
  assert.equal(readInboxQueue("other", "user-a", "chat-a", storage), null);
  assert.equal(query(commercialConversationOrigin(new URLSearchParams(), tenantId, "chat-a")!).get("resumeQueue"), "1");
});

test("closing the referenced message preserves the Inbox destination and its filters", () => {
  const url = new URL("/cliente/painel/inbox?chatId=a&messageId=b&messageRevision=2&resumeQueue=1#thread", "https://cyprian.invalid");
  assert.equal(closeConversationMessage(url, "a", "b"), "/cliente/painel/inbox?chatId=a&resumeQueue=1#thread");
  assert.equal(closeConversationMessage(url, "a", "old"), null);
});
