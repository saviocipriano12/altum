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
