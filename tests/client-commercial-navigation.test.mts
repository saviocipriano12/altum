import assert from "node:assert/strict";
import test from "node:test";
import { commercialConversationOrigin, commercialHref, commercialRecordId, commercialReturn } from "../lib/client-commercial-navigation.ts";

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
