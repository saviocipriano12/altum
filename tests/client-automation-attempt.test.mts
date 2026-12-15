import test from "node:test";
import assert from "node:assert/strict";
import { automationAttemptRequest, finishAutomationAttempt, readAutomationAttempt, rememberAutomationAttempt, type AutomationSaveAttempt } from "../lib/client-automation-attempt.ts";
const scope = { tenantId: "company", userId: "seller" };
const create: AutomationSaveAttempt = { requestId: "create-once-12345", payload: { name: "Conferir clientes", enabled: false, actions: [{ type: "create_task", title: "Revisar" }] } };
function storage() { const rows = new Map<string, string>(); return { rows, getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); } }; }
test("an interrupted creation retains its exact identifier and payload across a reload", () => {
  const saved = storage(); rememberAutomationAttempt(saved, scope, create);
  const reloaded = readAutomationAttempt(saved, scope)!;
  assert.deepEqual(reloaded, create);
  assert.deepEqual(automationAttemptRequest(scope, reloaded), { url: "/api/tenant/company/automations", method: "POST", body: { ...create.payload, requestId: create.requestId } });
});
test("an edit retains the revision that the user reviewed rather than upgrading it on retry", () => {
  const saved = storage(), update = { ...create, automationId: "existing", expectedRevision: "100:1|200:2" };
  rememberAutomationAttempt(saved, scope, update);
  assert.deepEqual(automationAttemptRequest(scope, readAutomationAttempt(saved, scope)!).body, { ...create.payload, requestId: create.requestId, expectedRevision: "100:1|200:2" });
});
test("a second intent cannot replace an unconfirmed attempt", () => {
  const saved = storage(); rememberAutomationAttempt(saved, scope, create);
  assert.throws(() => rememberAutomationAttempt(saved, scope, { ...create, requestId: "different-request-123" }));
  assert.deepEqual(readAutomationAttempt(saved, scope), create);
});
test("companies and signed-in users do not share pending writes", () => {
  const saved = storage(); rememberAutomationAttempt(saved, scope, create);
  assert.equal(readAutomationAttempt(saved, { ...scope, tenantId: "other" }), null);
  assert.equal(readAutomationAttempt(saved, { ...scope, userId: "other" }), null);
});
test("storage cannot redirect a resumed write to another endpoint or operation", () => {
  const saved = storage(); rememberAutomationAttempt(saved, scope, { ...create, payload: { ...create.payload, url: "https://example.invalid", requestId: "forged" }, url: "https://example.invalid", method: "DELETE" } as AutomationSaveAttempt);
  const request = automationAttemptRequest(scope, readAutomationAttempt(saved, scope)!);
  assert.equal(request.method, "POST"); assert.equal(request.url, "/api/tenant/company/automations"); assert.equal(request.body.requestId, create.requestId);
  assert.equal("url" in request.body, false);
});
test("unavailable or silently dropping storage prevents starting a recoverable write", () => {
  assert.throws(() => rememberAutomationAttempt({ getItem: () => null, setItem: () => {}, removeItem: () => {} }, scope, create));
  assert.throws(() => rememberAutomationAttempt({ getItem: () => { throw new Error("blocked"); }, setItem: () => {}, removeItem: () => {} }, scope, create));
});
test("confirmation removes only the exact pending intent", () => {
  const saved = storage(); rememberAutomationAttempt(saved, scope, create);
  assert.throws(() => finishAutomationAttempt(saved, scope, { ...create, requestId: "other-request-123" }));
  assert.deepEqual(readAutomationAttempt(saved, scope), create);
  finishAutomationAttempt(saved, scope, create); assert.equal(readAutomationAttempt(saved, scope), null);
});
test("corrupted stored types cannot turn a resumed pause into an activation", () => {
  for (const payload of [{ enabled: "false", status: "active" }, { enabled: false, status: "active" },
    { actions: [{ type: "delete_all" }] }, { actions: [{ type: "create_task", title: 123 }] }]) {
    assert.throws(() => rememberAutomationAttempt(storage(), scope, { ...create, payload }));
  }
});
