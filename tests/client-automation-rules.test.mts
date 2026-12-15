import assert from "node:assert/strict";
import test from "node:test";
import { automationActivation, automationFieldNumber, automationSearchText, isActiveAutomation, automationPipelineIssues, automationTemplateStageFilter } from "../lib/client-automation-rules.ts";
import type { PipelineStageDefinition } from "../lib/pipeline.ts";

const stages: PipelineStageDefinition[] = [
  { id: "comercial", label: "Conversando sobre a operação", position: 1, description: "", color: "#ff7900" },
  { id: "entrada", label: "Contato recebido", position: 0, description: "", color: "#ff7900" },
  { id: "contrato", label: "Contrato confirmado", position: 2, description: "", color: "#ff7900", isTerminal: true },
];

test("a stage move can only target the company's configured funnel", () => {
  assert.deepEqual(automationPipelineIssues({ actions: [{ type: "move_stage", stageId: "comercial" }] }, stages, true), []);
  assert.equal(automationPipelineIssues({ actions: [{ type: "move_stage", stageId: "fechamento" }] }, stages, true).length, 1);
  assert.equal(automationPipelineIssues({ actions: [{ type: "move_stage" }] }, stages, true).length, 1);
});

test("unavailable configuration blocks stage-dependent changes while independent tasks remain editable", () => {
  assert.equal(automationPipelineIssues({ stageIn: ["comercial"] }, [], false).length, 1);
  assert.equal(automationPipelineIssues({ actions: [{ type: "move_stage", stageId: "comercial" }] }, stages, false).length, 1);
  assert.deepEqual(automationPipelineIssues({ actions: [{ type: "create_task" }] }, [], false), []);
  assert.deepEqual(automationPipelineIssues({ stageIn: ["etapa_historica"], actions: [{ type: "create_task" }] }, stages, true), [], "Existing stage filters may still match historical opportunities and cannot be silently removed");
});

test("new templates never invent nonexistent proposal or closing stages", () => {
  assert.deepEqual(automationTemplateStageFilter("lead_hot", stages), ["entrada"]);
  assert.deepEqual(automationTemplateStageFilter("budget_followup", stages), []);
  assert.deepEqual(automationTemplateStageFilter("payment_care", stages), []);
  assert.deepEqual(automationTemplateStageFilter("reply_recovery", stages), []);
  assert.deepEqual(automationTemplateStageFilter("lead_hot", []), []);
  assert.equal(stages[0].id, "comercial");
});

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
