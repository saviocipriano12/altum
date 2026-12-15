import assert from "node:assert/strict";
import test from "node:test";
import { inboxStageChoices, inboxStageConfirmation } from "../lib/inbox-stage-change.ts";
import type { PipelineStageDefinition } from "../lib/pipeline.ts";

const stages: PipelineStageDefinition[] = [
  { id: "diagnostico", label: "Entender a operação", description: "", color: "#ff7900", position: 1 },
  { id: "entrada", label: "Primeira conversa", description: "", color: "#ff7900", position: 0 },
  { id: "concluido", label: "Contrato concluído", description: "", color: "#ff7900", position: 2, isTerminal: true },
];

test("the conversation keeps the company names and order without inventing default destinations", () => {
  assert.deepEqual(inboxStageChoices(stages, "diagnostico").map(stage => [stage.id, stage.label, stage.disabled]), [
    ["entrada", "Primeira conversa", false], ["diagnostico", "Entender a operação", false], ["concluido", "Contrato concluído", false],
  ]);
  assert.equal(stages[0].id, "diagnostico", "Reading choices must not reorder the shared configuration");
});
test("a retired current stage stays visible but cannot be selected as a destination", () => {
  const choices = inboxStageChoices(stages, "etapa_antiga");
  assert.deepEqual(choices.at(-1), { id: "etapa_antiga", label: "etapa_antiga · fora do funil atual", disabled: true });
  assert.equal(choices.length, 4);
});
test("unavailable configuration does not silently offer a different company's default funnel", () => {
  assert.deepEqual(inboxStageChoices([], "diagnostico"), [{ id: "diagnostico", label: "diagnostico", disabled: true }]);
});
test("terminal destinations and reopening require explicit confirmation", () => {
  assert.equal(inboxStageConfirmation("entrada", "concluido", stages), "Confirmar encerramento");
  assert.equal(inboxStageConfirmation("concluido", "diagnostico", stages), "Reabrir oportunidade");
  assert.equal(inboxStageConfirmation("entrada", "ganho", stages), "Registrar venda");
  assert.equal(inboxStageConfirmation("entrada", "perdido", stages), "Marcar como perdida");
  assert.equal(inboxStageConfirmation("ganho", "diagnostico", stages), "Reabrir oportunidade");
  assert.equal(inboxStageConfirmation("entrada", "diagnostico", stages), null);
});
