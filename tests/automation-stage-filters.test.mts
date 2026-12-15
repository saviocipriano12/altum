import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AutomationStageFilters } from "../app/cliente/painel/automacoes/automation-stage-filters.tsx";
import type { PipelineStageDefinition } from "../lib/pipeline.ts";
const stages: PipelineStageDefinition[] = [{ id: "triagem", label: "Entender a operação", position: 0, description: "", color: "#ff7900" }];
const render = (selected: string[], disabled = false) => renderToStaticMarkup(React.createElement(AutomationStageFilters, { stages, selected, disabled, onChange: () => {} }));

test("stage filters expose touch-friendly checkboxes with company labels instead of a native multiselect", () => {
  const html = render([]);
  assert.match(html, /<legend>Etapas alvo<\/legend>/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /Entender a operação/);
  assert.match(html, /Todas as etapas/);
  assert.match(html, /Sem seleção, o fluxo considera todas as etapas/);
  assert.doesNotMatch(html, /<select/);
});
test("a saved historical filter remains checked and visible until explicitly removed", () => {
  const html = render(["etapa_antiga"]);
  assert.match(html, /etapa_antiga.*etapa anterior/);
  assert.match(html, /checked=""/);
  assert.match(html, /Usar todas as etapas/);
});
test("stage filters cannot be changed while configuration is unavailable", () => {
  assert.match(render(["triagem"], true), /<fieldset[^>]*disabled=""/);
});
