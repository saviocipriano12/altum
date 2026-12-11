import assert from "node:assert/strict";
import test from "node:test";
import { commercialConversationSourceHref, conversationSourceHref, proposalDeliveryConversationHref, selectReferencedMessage, referencedMessageChanged, scopeConversationSourceHref } from "../lib/conversation-source-link.ts";
import { commercialHref, commercialReturn } from "../lib/client-commercial-navigation.ts";
test("CRM source links encode exact message and generation while legacy conversation links still work", () => {
  const href = conversationSourceHref("chat & one", "message ? one", "001234567890:000000001")!;
  const url = new URL(href, "http://localhost");
  assert.equal(url.searchParams.get("chatId"), "chat & one"); assert.equal(url.searchParams.get("messageId"), "message ? one");
  assert.equal(url.searchParams.get("messageGeneration"), "001234567890:000000001");
  assert.equal(conversationSourceHref("chat"), "/cliente/painel/inbox?chatId=chat");
  assert.equal(conversationSourceHref("invalid/path", "message"), null);
  assert.equal(conversationSourceHref("chat", "invalid/path"), "/cliente/painel/inbox?chatId=chat");
  const longId = "m".repeat(300);
  assert.equal(new URL(conversationSourceHref("chat", longId)!, "http://localhost").searchParams.get("messageId"), longId);
  assert.equal(selectReferencedMessage({ items: [{ id: longId }] }, longId).id, longId);
  assert.throws(() => selectReferencedMessage({ items: [{ id: `${longId}x` }] }, `${longId}x`), /não está disponível/);
});
test("a changed message revision is explicit while timestamp padding does not invent a change", () => {
  assert.equal(referencedMessageChanged("001234567890:000000001", "1234567890:1"), false);
  assert.equal(referencedMessageChanged("001234567890:000000002", "1234567890:1"), true);
  assert.equal(referencedMessageChanged(undefined, "1234567890:1"), true);
  assert.equal(referencedMessageChanged("001234567890:000000001", undefined), false);
});
test("direct lookup accepts only the requested single source and refuses a recreated message", () => {
  const message = { id: "source", generation: "001234567890:000000001", text: "Mensagem fictícia" };
  assert.equal(selectReferencedMessage({ items: [message] }, "source", message.generation), message);
  for (const items of [[], [{ ...message, id: "other" }], [message, message]])
    assert.throws(() => selectReferencedMessage({ items }, "source"), /não está disponível/);
  assert.throws(() => selectReferencedMessage({ items: [message] }, "source", "001234567890:000000002"), /foi substituída/);
  assert.throws(() => selectReferencedMessage({ items: [{ id: "source" }] }, "source", message.generation), /foi substituída/);
  assert.throws(() => selectReferencedMessage({ items: [message] }, "../other"), /não está disponível/);
});

test("CRM source links keep an explicit company when another tab changes the active workspace", () => {
  const href = scopeConversationSourceHref(conversationSourceHref("chat-a", "message-a"), "workspace-a");
  assert.equal(href, "/cliente/painel/inbox?chatId=chat-a&messageId=message-a&tenantId=workspace-a");
  assert.equal(scopeConversationSourceHref("https://example.com/inbox?chatId=a", "workspace-a"), null);
});

test("a meeting source keeps its message revision and returns to the exact meeting and then to the CRM", () => {
  const tenantId = "workspace-a", leadId = "lead-a";
  const crm = commercialHref("crm", { tenantId, leadId, view: "list", crmChannel: "site_chat" });
  const returnTo = commercialHref("agenda", { tenantId, leadId, appointmentId: "meeting-a", view: "appointments", calendar: "list", returnTo: crm });
  const href = commercialConversationSourceHref(conversationSourceHref("chat-a", "source-a", "001234567890:000000001", "1234567890:2"),
    { tenantId, leadId, returnTo });
  const params = new URL(href!, "http://localhost").searchParams;
  assert.equal(params.get("chatId"), "chat-a");
  assert.equal(params.get("messageId"), "source-a");
  assert.equal(params.get("messageGeneration"), "001234567890:000000001");
  assert.equal(params.get("messageRevision"), "1234567890:2");
  const agenda = commercialReturn(params, tenantId, leadId);
  const restored = new URL(agenda!.href, "http://localhost").searchParams;
  assert.equal(agenda?.page, "agenda");
  assert.equal(restored.get("appointmentId"), "meeting-a");
  assert.equal(commercialReturn(restored, tenantId, leadId)?.page, "crm");
  assert.equal(commercialConversationSourceHref("https://other.invalid/cliente/painel/inbox?chatId=a", { tenantId, leadId, returnTo }), null);
});

test("a proposal message returns to the exact proposal and retains the originating opportunity", () => {
  const tenantId = "workspace-a", leadId = "lead-a";
  const crm = commercialHref("crm", { tenantId, leadId, view: "pipeline", crmChannel: "site_chat" });
  const returnTo = commercialHref("proposals", { tenantId, leadId, recordId: "proposal-a", returnTo: crm });
  const proof = { chatId: "chat-a", messageId: "message-a", generation: "001234567890:000000001" };
  const link = proposalDeliveryConversationHref(proof, { tenantId, leadId, returnTo });
  assert.ok(link);
  const chat = new URL(link, "https://app.invalid").searchParams;
  assert.equal(chat.get("chatId"), proof.chatId);
  assert.equal(chat.get("messageId"), proof.messageId);
  assert.equal(chat.get("messageGeneration"), proof.generation);
  assert.equal(chat.get("messagePurpose"), "proposal_delivery");
  const sale = commercialReturn(chat, tenantId, leadId);
  assert.equal(sale?.label, "Voltar à proposta");
  assert.equal(commercialReturn(chat, tenantId, "lead-b"), null);
  const destination = new URL(sale!.href, "https://app.invalid").searchParams;
  assert.equal(destination.get("recordId"), "proposal-a");
  const restored = commercialReturn(destination, tenantId, leadId);
  assert.equal(restored?.page, "crm");
  assert.equal(new URL(restored!.href, "https://app.invalid").searchParams.get("view"), "pipeline");
  for (const invalid of [
    commercialHref("proposals", { tenantId: "workspace-b", leadId, recordId: "proposal-b" }),
    commercialHref("proposals", { tenantId, leadId: "lead-b", recordId: "proposal-b" }),
    commercialHref("proposals", { tenantId, leadId, salesTab: "finance", recordId: "charge-a" }),
    commercialHref("proposals", { tenantId, leadId }),
  ]) assert.equal(proposalDeliveryConversationHref(proof, { tenantId, leadId, returnTo: invalid }), null);
  assert.equal(proposalDeliveryConversationHref({ ...proof, generation: "" }, { tenantId, leadId, returnTo }), null);
});
