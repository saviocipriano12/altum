import { normalizePipelineStageId, type PipelineStageDefinition } from "./pipeline";

/** A removed current stage is readable, never offered as a new destination. */
export function inboxStageChoices(stages: PipelineStageDefinition[], currentStage: string) {
  const current = normalizePipelineStageId(currentStage);
  const choices = stages.slice().sort((a, b) => a.position - b.position)
    .map(stage => ({ id: stage.id, label: stage.label, disabled: false }));
  if (!choices.some(stage => stage.id === current)) choices.push({ id: current,
    label: stages.length ? `${current} · fora do funil atual` : current, disabled: true });
  return choices;
}

export function inboxStageConfirmation(from: string, to: string, stages: PipelineStageDefinition[]) {
  const terminal = (id: string) => id === "ganho" || id === "perdido" || Boolean(stages.find(stage => stage.id === id)?.isTerminal);
  if (to === "ganho") return "Registrar venda";
  if (to === "perdido") return "Marcar como perdida";
  if (terminal(from) && !terminal(to)) return "Reabrir oportunidade";
  return terminal(to) ? "Confirmar encerramento" : null;
}
