import { getDefaultPipelineStages, getPipelineStageLabel, normalizePipelineStageId, type PipelineStageDefinition } from "./pipeline";
import { isPostSaleWon } from "./crm-post-sale";

/** Saved tenant order first; retain legacy populated stages so no lead disappears. */
export function crmPipelineStageOptions(stages: PipelineStageDefinition[], leadStages: string[]) {
  const configured = (stages.length ? stages : getDefaultPipelineStages()).slice().sort((a, b) => a.position - b.position);
  return Array.from(new Set([...configured.map((stage) => stage.id), ...leadStages.map((stage) => normalizePipelineStageId(stage))]));
}

/** Null means a historical stage needs review; do not invent an active/closed status. */
export function crmPipelineStageIsActive(stage: string, stages: PipelineStageDefinition[]): boolean | null {
  const id = normalizePipelineStageId(stage);
  if (isPostSaleWon(id) || id === "perdido") return false;
  const definition = stages.find(item => item.id === id);
  return definition ? !definition.isTerminal : null;
}

export function crmPipelineDistribution(records: Array<{ stage: string; value: number | null }>, stages: PipelineStageDefinition[]) {
  const order = stages.slice().sort((a, b) => a.position - b.position).map(stage => stage.id);
  const groups = new Map<string, { id: string; label: string; count: number; value: number }>();
  for (const record of records) {
    const id = normalizePipelineStageId(record.stage);
    const group = groups.get(id) || { id, label: getPipelineStageLabel(id, stages), count: 0, value: 0 };
    group.count++;
    group.value += record.value !== null && Number.isFinite(record.value) ? record.value : 0;
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => {
    const first = order.indexOf(a.id), second = order.indexOf(b.id);
    return (first < 0 ? order.length : first) - (second < 0 ? order.length : second) || a.label.localeCompare(b.label, "pt-BR");
  });
}
