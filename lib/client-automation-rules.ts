import { normalizePipelineStageId, type PipelineStageDefinition } from "./pipeline";

export const AUTOMATION_ACTION_LIMIT = 8;

export function isActiveAutomation(rule: { enabled?: boolean; status?: string }) {
  return rule.enabled !== false && rule.status !== "paused";
}

export function automationActivation(active: boolean) {
  return { enabled: active, status: active ? "active" as const : "paused" as const };
}

export function automationSearchText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

export function automationFieldNumber(value: string) {
  if (!value.trim()) return null;
  const number = Number(value.trim().replace(",", "."));
  return Number.isFinite(number) ? number : null;
}
export function automationPipelineIssues(rule: { stageIn?: string[]; actions?: Array<{ type: string; stageId?: string }> }, stages: PipelineStageDefinition[], ready: boolean) {
  const moves = rule.actions?.filter(action => action.type === "move_stage") || [];
  if (!ready && (rule.stageIn?.length || moves.length)) return ["Atualize as etapas do funil antes de salvar ou ativar este fluxo."];
  return moves.some(action => !stages.some(stage => stage.id === normalizePipelineStageId(action.stageId, "")))
    ? ["Escolha uma etapa de destino que exista no funil atual da empresa."] : [];
}

/** Event-specific templates already have their commercial condition. Do not
 * invent proposal/closing IDs in a tenant's differently configured funnel. */
export function automationTemplateStageFilter(key: string, stages: PipelineStageDefinition[]) {
  if (key !== "lead_hot") return [];
  const first = stages.slice().sort((a, b) => a.position - b.position).find(stage => !stage.isTerminal);
  return first ? [first.id] : [];
}
