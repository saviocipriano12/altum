import assert from "node:assert/strict";
import test from "node:test";
import { automationActivation, automationFieldNumber, automationSearchText, isActiveAutomation } from "../lib/client-automation-rules.ts";

test("legacy disabled rules are paused even when their stored label is active", () => {
  assert.equal(isActiveAutomation({ enabled: false, status: "active" }), false);
  assert.equal(isActiveAutomation({ enabled: true, status: "paused" }), false);
  assert.equal(isActiveAutomation({ enabled: true, status: "active" }), true);
  assert.deepEqual(automationActivation(true), { enabled: true, status: "active" });
  assert.deepEqual(automationActivation(false), { enabled: false, status: "paused" });
});

test("Portuguese rule and execution searches are accent-insensitive", () => {
  assert.equal(automationSearchText(" Pós-venda em ação "), "pos-venda em acao");
});

test("duration fields accept a Portuguese decimal without confusing blank or zero", () => {
  assert.equal(automationFieldNumber("2,5"), 2.5);
  assert.equal(automationFieldNumber("2.5"), 2.5);
  assert.equal(automationFieldNumber("0"), 0);
  assert.equal(automationFieldNumber("  "), null);
  assert.equal(automationFieldNumber("Infinity"), null);
});
