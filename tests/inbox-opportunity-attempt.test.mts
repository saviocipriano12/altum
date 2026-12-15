import assert from "node:assert/strict";
import test from "node:test";
import { completeInboxOpportunityAttempt as complete, inboxOpportunityRequest as request, readInboxOpportunityAttempt as read,
  saveInboxOpportunityAttempt as save, type InboxOpportunityAttempt } from "../lib/inbox-opportunity-attempt.ts";
const scope = { tenantId: "company", chatId: "chat", userId: "seller" };
const selection: InboxOpportunityAttempt = { kind: "selection", requestId: "selected-once", revision: "123:456", leadId: "purchase" };
function storage() {
  const rows = new Map<string, string>();
  return { rows, getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); } };
}
test("a pending request survives reload and reuses its exact identifier and payload", () => {
  const s = storage(); save(s, scope, selection);
  assert.deepEqual(read(s, scope), selection);
  assert.deepEqual(request(scope, read(s, scope)!), { url: "/api/tenant/company/chats/chat/commercial-context", method: "PATCH",
    body: { revision: "123:456", requestId: "selected-once", mode: "opportunity", leadId: "purchase" } });
  assert.deepEqual(save(s, scope, selection), selection);
});
test("support selection survives reload with an explicit null commercial target", () => {
  const s = storage(), attempt: InboxOpportunityAttempt = { kind: "relationship", requestId: "support-once", revision: "123:456" };
  save(s, scope, attempt);
  assert.deepEqual(request(scope, read(s, scope)!), { url: "/api/tenant/company/chats/chat/commercial-context", method: "PATCH",
    body: { revision: "123:456", requestId: "support-once", mode: "relationship", leadId: null } });
  assert.deepEqual(save(s, scope, attempt), attempt);
});
test("pending creation retains the original source when the conversation is linked elsewhere after a lost acknowledgement", () => {
  const s = storage(), creation: InboxOpportunityAttempt = { kind: "creation", requestId: "create-once", sourceLeadId: "old-purchase", sourceRevision: "100:22", title: "Renovação" };
  save(s, scope, creation);
  assert.equal(request(scope, read(s, scope)!).url, "/api/tenant/company/leads/old-purchase/opportunities");
  assert.equal(request(scope, read(s, scope)!).body.requestId, "create-once");
});
test("tenant, operator and conversation scopes cannot recover each other's pending operations", () => {
  const s = storage(); save(s, scope, selection);
  for (const other of [{ ...scope, tenantId: "other" }, { ...scope, userId: "other" }, { ...scope, chatId: "other" }]) assert.equal(read(s, other), null);
});
test("an unresolved intent cannot be overwritten or cleared by a different operation", () => {
  const s = storage(); save(s, scope, selection);
  const different = { ...selection, leadId: "another-purchase" };
  assert.throws(() => save(s, scope, different)); complete(s, scope, different);
  assert.deepEqual(read(s, scope), selection);
  complete(s, scope, selection); assert.equal(read(s, scope), null);
});
test("browser storage cannot supply an endpoint or escape the verified tenant/chat path", () => {
  const s = storage(); save(s, scope, { ...selection, url: "https://foreign.invalid", method: "DELETE" } as InboxOpportunityAttempt);
  assert.equal(request(scope, read(s, scope)!).method, "PATCH");
  assert.equal(request(scope, read(s, scope)!).url, "/api/tenant/company/chats/chat/commercial-context");
  assert.throws(() => request({ ...scope, tenantId: "../other" }, selection));
  assert.throws(() => save(s, scope, { ...selection, leadId: "../other" }));
});
test("unavailable or malformed storage blocks a write instead of losing its recovery identifier", () => {
  const s = storage(); save(s, scope, selection); s.rows.set([...s.rows.keys()][0], "invalid json");
  assert.throws(() => read(s, scope));
  assert.throws(() => save({ ...storage(), setItem: () => {} }, scope, selection));
});
test("managed creation preserves route and case versions on retry", () => {
  const attempt: InboxOpportunityAttempt = { kind: "managed", requestId: "managed-create", expectedLeadId: null, targetLeadId: null,
    expectedRouteVersion: 3, expectedCaseVersion: 7, createTitle: "Novo pedido" };
  const s = storage(); save(s, scope, attempt);
  assert.deepEqual(request(scope, read(s, scope)!).body, { switchId: "managed-create", expectedLeadId: null, targetLeadId: null,
    expectedRouteVersion: 3, expectedCaseVersion: 7, createTitle: "Novo pedido" });
  assert.throws(() => save(storage(), scope, { ...attempt, expectedCaseVersion: -1 }));
});

test("creating for the existing responsible seller preserves that assignment when a manager retries", () => {
  const s = storage(), creation: InboxOpportunityAttempt = { kind: "creation", requestId: "create-for-owner", sourceLeadId: "purchase",
    sourceRevision: "10:0", title: "Renovação", ownerUserId: "responsible-seller" };
  save(s, scope, creation);
  assert.deepEqual(request(scope, read(s, scope)!).body, { requestId: "create-for-owner", expectedSourceRevision: "10:0",
    title: "Renovação", ownerUserId: "responsible-seller" });
});
