import { normalizePipelineStages, normalizePipelineStageId, validateCustomizedPipelineStages, type PipelineStageDefinition } from "./pipeline";

export type PipelineStageKind = "open" | "closed" | "won" | "lost";
export function pipelineStageKind(stage: PipelineStageDefinition): PipelineStageKind {
  const id = normalizePipelineStageId(stage.id);
  if (["ganho", "won", "closed_won", "pago", "venda_concluida"].includes(id)) return "won";
  if (["perdido", "lost", "closed_lost"].includes(id)) return "lost";
  return stage.isTerminal ? "closed" : "open";
}
/** Results retain the canonical identities used by finance, AI and conversion
 * delivery. A saved ID is never renamed to reclassify existing customer data. */
export function changePipelineStageKind(stages: PipelineStageDefinition[], id: string, kind: PipelineStageKind, persistedIds: string[], newId: string) {
  const stage = stages.find(item => item.id === id);
  if (!stage) throw new Error("Etapa não encontrada.");
  const before = pipelineStageKind(stage);
  if (persistedIds.includes(id) && (["won", "lost"].includes(before) || ["won", "lost"].includes(kind)) && before !== kind) {
    throw new Error("O resultado de uma etapa salva é preservado. Adicione a etapa de resultado e mova as oportunidades que precisar.");
  }
  if (["won", "lost"].includes(kind) && stages.some(item => item.id !== id && pipelineStageKind(item) === kind)) {
    throw new Error("O funil já tem uma etapa com esse resultado. Você pode mudar o nome dela.");
  }
  const nextId = persistedIds.includes(id) || before === kind ? id : kind === "won" ? "ganho" : kind === "lost" ? "perdido" : ["won", "lost"].includes(before) ? newId : id;
  if (stages.some(item => item.id !== id && item.id === nextId)) throw new Error("Este identificador de etapa já está em uso.");
  return stages.map(item => item.id === id ? { ...item, id: nextId, isTerminal: kind !== "open",
    ...(kind !== "open" ? { slaHours: null, followUpHours: null } : {}) } : item);
}

export function pipelineEditorValidation(stages: PipelineStageDefinition[]) {
  return validateCustomizedPipelineStages(stages) || (!stages.some(stage => pipelineStageKind(stage) === "open") ? "Mantenha pelo menos uma etapa em andamento para receber novas oportunidades." : null);
}

export type PipelineSaveAttempt = { requestId: string; stages: PipelineStageDefinition[]; expectedStages: PipelineStageDefinition[] };
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function storageKey(tenantId: string, userId: string) {
  if (!tenantId || !userId) throw new Error("Empresa e usuário precisam estar identificados.");
  return `cyprian:pipeline-save:v1:${JSON.stringify([tenantId, userId])}`;
}
function checked(value: unknown): PipelineSaveAttempt {
  if (!value || typeof value !== "object") throw new Error("Não foi possível conferir a tentativa anterior.");
  const row = value as PipelineSaveAttempt;
  if (typeof row.requestId !== "string" || !/^[a-zA-Z0-9_-]{12,100}$/.test(row.requestId) || validateCustomizedPipelineStages(row.stages) || validateCustomizedPipelineStages(row.expectedStages)) throw new Error("Não foi possível conferir a tentativa anterior.");
  return { requestId: row.requestId, stages: normalizePipelineStages(row.stages), expectedStages: normalizePipelineStages(row.expectedStages) };
}
export function readPipelineSave(storage: StorageAccess, tenantId: string, userId: string) {
  const raw = storage.getItem(storageKey(tenantId, userId));
  if (!raw) return null;
  if (raw.length > 64_000) throw new Error("A tentativa anterior excede o tamanho permitido.");
  return checked(JSON.parse(raw));
}
export function rememberPipelineSave(storage: StorageAccess, tenantId: string, userId: string, value: PipelineSaveAttempt) {
  const next = checked(value), previous = readPipelineSave(storage, tenantId, userId);
  if (previous && JSON.stringify(previous) !== JSON.stringify(next)) throw new Error("Confira a tentativa anterior antes de iniciar outra.");
  storage.setItem(storageKey(tenantId, userId), JSON.stringify(next));
  if (JSON.stringify(readPipelineSave(storage, tenantId, userId)) !== JSON.stringify(next)) throw new Error("Não foi possível preservar a tentativa no navegador.");
  return next;
}
export function finishPipelineSave(storage: StorageAccess, tenantId: string, userId: string, attempt: PipelineSaveAttempt) {
  if (JSON.stringify(readPipelineSave(storage, tenantId, userId)) !== JSON.stringify(checked(attempt))) throw new Error("A tentativa preservada mudou. Confira antes de continuar.");
  storage.removeItem(storageKey(tenantId, userId));
  if (readPipelineSave(storage, tenantId, userId)) throw new Error("Não foi possível concluir a conferência no navegador.");
}
