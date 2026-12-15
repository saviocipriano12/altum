import test from "node:test";
import assert from "node:assert/strict";
import { changePipelineStageKind, pipelineStageKind, pipelineEditorValidation, rememberPipelineSave, readPipelineSave, finishPipelineSave } from "../lib/pipeline-editor.ts";
import { normalizePipelineStages, type PipelineStageDefinition } from "../lib/pipeline.ts";
import { crmPipelineStageIsActive } from "../lib/crm-pipeline-view.ts";
import { isPostSaleWon } from "../lib/crm-post-sale.ts";
const stages = normalizePipelineStages([{ id: "entrada", label: "Entrada" }, { id: "analise", label: "Entender necessidade" }, { id: "arquivado", label: "Contrato concluído", isTerminal: true }]);
const nextStage = { id: "temporaria", label: "Contrato assinado", position: 3, color: "#ff7900", description: "" } satisfies PipelineStageDefinition;
const storage = () => { const rows = new Map<string, string>(); return { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); }, removeItem: (key: string) => { rows.delete(key); } }; };

test("a closed custom stage is never inferred to be a sale from its label", () => {
  assert.equal(pipelineStageKind(stages[2]), "closed");
  assert.equal(crmPipelineStageIsActive(stages[2].id, stages), false);
  assert.equal(isPostSaleWon(stages[2].id), false);
});
test("new won/lost stages use stable identities understood by existing sale workflows", () => {
  const result = changePipelineStageKind([...stages, nextStage], nextStage.id, "won", stages.map(stage => stage.id), "new-id");
  assert.equal(result[3].id, "ganho"); assert.equal(result[3].label, "Contrato assinado"); assert.equal(result[3].isTerminal, true);
  assert.equal(isPostSaleWon(result[3].id), true); assert.equal(crmPipelineStageIsActive("ganho", result), false);
  const lost = changePipelineStageKind([...stages, nextStage], nextStage.id, "lost", [], "new-id");
  assert.equal(lost[3].id, "perdido"); assert.equal(pipelineStageKind(lost[3]), "lost");
});
test("editing a name never converts existing opportunities into sales or rewrites their identity", () => {
  assert.throws(() => changePipelineStageKind(stages, "arquivado", "won", stages.map(stage => stage.id), "new-id"));
  const won = normalizePipelineStages([...stages, { ...nextStage, id: "ganho", isTerminal: false }]);
  assert.equal(won[3].isTerminal, true);
  assert.throws(() => changePipelineStageKind(won, "ganho", "open", ["ganho"], "new-id"));
});
test("duplicate sale results are rejected and a new unsaved result can be changed back", () => {
  const won = changePipelineStageKind([...stages, nextStage], nextStage.id, "won", [], "new-id");
  assert.throws(() => changePipelineStageKind([...won, { ...nextStage, id: "outra" }], "outra", "won", [], "new-id"));
  const reopened = changePipelineStageKind(won, "ganho", "open", [], "nova_aberta");
  assert.equal(reopened[3].id, "nova_aberta"); assert.equal(reopened[3].isTerminal, false);
});
test("pipeline validation requires valid names, distinct identities and an open receiving stage", () => {
  assert.equal(pipelineEditorValidation(stages), null);
  assert.ok(pipelineEditorValidation(stages.map(stage => ({ ...stage, isTerminal: true }))));
  assert.ok(pipelineEditorValidation(stages.map(stage => ({ ...stage, label: "" }))));
  assert.ok(pipelineEditorValidation([...stages, { ...nextStage, id: "entrada" }]));
});
test("the exact pending intent survives reload and cannot be replaced by another edit", () => {
  const s = storage(), attempt = { requestId: "save-pipeline-0001", stages, expectedStages: stages };
  const saved = rememberPipelineSave(s, "company", "owner", attempt);
  assert.deepEqual(readPipelineSave(s, "company", "owner"), saved);
  assert.throws(() => rememberPipelineSave(s, "company", "owner", { ...attempt, requestId: "save-pipeline-0002" }));
  assert.equal(readPipelineSave(s, "another", "owner"), null); assert.equal(readPipelineSave(s, "company", "peer"), null);
  finishPipelineSave(s, "company", "owner", saved); assert.equal(readPipelineSave(s, "company", "owner"), null);
});
test("silent storage failure and malformed saved data stop a new request", () => {
  const s = storage(); s.setItem = () => {};
  assert.throws(() => rememberPipelineSave(s, "company", "owner", { requestId: "save-pipeline-0001", stages, expectedStages: stages }));
  assert.throws(() => readPipelineSave({ ...s, getItem: () => JSON.stringify({ requestId: 12345678901234, stages, expectedStages: stages }) }, "company", "owner"));
  assert.throws(() => readPipelineSave({ ...s, getItem: () => JSON.stringify({ requestId: "save-pipeline-0001", stages: stages.map(stage => ({ ...stage, isTerminal: "false" })), expectedStages: stages }) }, "company", "owner"));
});
