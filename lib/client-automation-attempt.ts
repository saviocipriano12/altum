type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type AutomationAttemptScope = { tenantId: string; userId: string };
export type AutomationSaveAttempt = { requestId: string; automationId?: string; expectedRevision?: string; payload: Record<string, unknown> };
const validId = (value: unknown): value is string => typeof value === "string" && !!value && value === value.trim() && value.length <= 180 && !/[\/\u0000-\u001f\u007f]/.test(value) && value !== "." && value !== "..";
const invalid = () => new Error("Não foi possível conferir a alteração anterior. Ela precisa ser revisada antes de iniciar outra.");
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
function validPayload(payload: Record<string, unknown>) {
  if (payload.enabled !== undefined && typeof payload.enabled !== "boolean") return false;
  if (payload.status !== undefined && !["active", "paused"].includes(String(payload.status))) return false;
  if (payload.enabled !== undefined && payload.status !== undefined && (payload.enabled ? "active" : "paused") !== payload.status) return false;
  if (payload.name !== undefined && (typeof payload.name !== "string" || !payload.name.trim())) return false;
  if (payload.description !== undefined && typeof payload.description !== "string") return false;
  if (payload.trigger !== undefined && !["lead_created", "lead_stage_changed", "waiting_for_reply", "ai_next_action", "budget_approved", "finance_paid"].includes(String(payload.trigger))) return false;
  if (payload.conditions !== undefined) {
    if (!object(payload.conditions)) return false;
    for (const key of ["stageIn", "sourceIn", "channelIn", "aiNextActionIn"]) {
      const list = payload.conditions[key];
      if (list !== undefined && (!Array.isArray(list) || list.some(value => typeof value !== "string"))) return false;
    }
    for (const key of ["scoreGte", "waitAtLeastHours"]) {
      const value = payload.conditions[key];
      if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value))) return false;
    }
  }
  if (payload.actions !== undefined) {
    if (!Array.isArray(payload.actions) || payload.actions.length < 1 || payload.actions.length > 8) return false;
    for (const action of payload.actions) {
      if (!object(action) || !["create_task", "follow_up", "send_message", "add_note", "add_tag", "set_priority", "move_stage", "alert_human"].includes(String(action.type))) return false;
      for (const key of ["title", "text", "tag", "priority", "taskType", "stageId", "ownerUserId", "ownerName", "reasonCode"]) if (action[key] !== undefined && typeof action[key] !== "string") return false;
      for (const key of ["dueInHours", "waitInHours", "sequenceOrder"]) if (action[key] !== undefined && action[key] !== null && (typeof action[key] !== "number" || !Number.isFinite(action[key]))) return false;
    }
  }
  return true;
}
function checked(value: unknown): AutomationSaveAttempt {
  const row = value as AutomationSaveAttempt;
  if (!row || typeof row !== "object" || typeof row.requestId !== "string" || !/^[a-zA-Z0-9_-]{12,100}$/.test(row.requestId) || !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload)) throw invalid();
  if (row.automationId !== undefined && (!validId(row.automationId) || !/^\d+:\d{1,9}\|\d+:\d{1,9}$/.test(row.expectedRevision || ""))) throw invalid();
  const keys = ["name", "description", "trigger", "enabled", "status", "conditions", "actions"];
  const payload = Object.fromEntries(Object.entries(row.payload).filter(([key]) => keys.includes(key)));
  if (!Object.keys(payload).length || !validPayload(payload) || JSON.stringify(payload).length > 60_000) throw invalid();
  return { requestId: row.requestId, ...(row.automationId ? { automationId: row.automationId, expectedRevision: row.expectedRevision } : {}), payload };
}
function key(scope: AutomationAttemptScope) {
  if (!validId(scope.tenantId) || !validId(scope.userId)) throw invalid();
  return `cyprian:automation-save:v1:${JSON.stringify([scope.tenantId, scope.userId])}`;
}
export function readAutomationAttempt(storage: StorageAccess, scope: AutomationAttemptScope) {
  const raw = storage.getItem(key(scope));
  if (!raw) return null;
  if (raw.length > 64_000) throw invalid();
  return checked(JSON.parse(raw));
}
export function rememberAutomationAttempt(storage: StorageAccess, scope: AutomationAttemptScope, value: AutomationSaveAttempt) {
  const attempt = checked(value), previous = readAutomationAttempt(storage, scope);
  if (previous && JSON.stringify(previous) !== JSON.stringify(attempt)) throw invalid();
  storage.setItem(key(scope), JSON.stringify(attempt));
  if (JSON.stringify(readAutomationAttempt(storage, scope)) !== JSON.stringify(attempt)) throw invalid();
  return attempt;
}
export function finishAutomationAttempt(storage: StorageAccess, scope: AutomationAttemptScope, value: AutomationSaveAttempt) {
  if (JSON.stringify(readAutomationAttempt(storage, scope)) !== JSON.stringify(checked(value))) throw invalid();
  storage.removeItem(key(scope));
  if (readAutomationAttempt(storage, scope)) throw invalid();
}
export function automationAttemptRequest(scope: AutomationAttemptScope, value: AutomationSaveAttempt) {
  key(scope);
  const attempt = checked(value);
  return { url: `/api/tenant/${encodeURIComponent(scope.tenantId)}/automations${attempt.automationId ? `/${encodeURIComponent(attempt.automationId)}` : ""}`,
    method: attempt.automationId ? "PATCH" : "POST", body: { ...attempt.payload, requestId: attempt.requestId,
      ...(attempt.automationId ? { expectedRevision: attempt.expectedRevision } : {}) } };
}
