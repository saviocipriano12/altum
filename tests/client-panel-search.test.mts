import assert from "node:assert/strict";
import test from "node:test";
import { commercialHref, commercialReturn } from "../lib/client-commercial-navigation.ts";
import { panelSearchGroups, panelSearchHref } from "../lib/client-panel-search.ts";

test("search navigation uses the company that authorized the result", () => {
  const path = "/cliente/painel/inbox?chatId=abc&tenantId=other#details";
  assert.equal(panelSearchHref(path, "company-a"), "/cliente/painel/inbox?chatId=abc&tenantId=company-a#details");
  assert.equal(panelSearchHref("/cliente/painel", "company-a"), "/cliente/painel?tenantId=company-a");
  for (const unsafe of ["//example.com", "/cliente/painel-extra", "/cliente/painel/../../admin", "https://example.com/cliente/painel"]) {
    assert.equal(panelSearchHref(unsafe, "company-a"), null);
  }
});

test("records preserve the selected entity, transaction tab and task in the destination", () => {
  const groups = panelSearchGroups({
    leads: [{ id: "lead-a", name: "Joana", opportunityTitle: "Primeira compra" }],
    chats: [{ id: "chat-1", contactName: "Joana" }],
    budgets: [{ id: "draft-1", title: "Proposta", leadId: "lead-a" }],
    finance: [{ id: "bill-1", description: "Cobrança", leadId: "lead-a" }],
    tasks: [{ id: "task-1", title: "Ligar", leadId: "lead-a", status: "done" }],
    orders: [{ id: "order-1", orderNumber: "11", customerName: "Joana" }],
  }, true);
  assert.deepEqual(groups.map(group => group.items[0].href), [
    "/cliente/painel/crm?leadId=lead-a",
    "/cliente/painel/inbox?chatId=chat-1",
    "/cliente/painel/comercial?leadId=lead-a&recordId=draft-1",
    "/cliente/painel/comercial?leadId=lead-a&tab=finance&recordId=bill-1",
    "/cliente/painel/agenda?leadId=lead-a&taskId=task-1&view=returns",
    "/cliente/painel/configuracoes/integracoes?aba=pedidos",
  ]);
});

test("return links restore the selected task within its company", () => {
  const tenantId = "company-a";
  const leadId = "lead-a";
  const returnTo = commercialHref("agenda", { tenantId, leadId, taskId: "task-1", view: "returns", create: "return" });
  const params = new URL(commercialHref("inbox", { tenantId, leadId, returnTo }), "https://cyprian.invalid").searchParams;
  const back = commercialReturn(params, tenantId, leadId);
  assert.equal(new URL(back!.href, "https://cyprian.invalid").searchParams.get("taskId"), "task-1");
  assert.equal(commercialReturn(params, "company-b", leadId), null);
  assert.equal(commercialHref("agenda", { taskId: "../other" }), "/cliente/painel/agenda");
  assert.doesNotMatch(returnTo, /create=/);
});

test("order records without contacts require access to the integrations view", () => {
  const data = { orders: [{ id: "order-1", orderNumber: "12", customerName: "Joana" }] };
  assert.deepEqual(panelSearchGroups(data, false), []);
});
