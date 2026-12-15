import type { TenantModuleId } from "./tenant-entitlements";

export type AutomaticReturnPolicy = {
  revision: string | null; enabled: boolean; stageId: string; hours: 24 | 48;
  siteText: string; channelId: string; templateId: string;
};
export type AutomaticReturnOption = { id: string; label: string };
export type AutomaticReturnTemplate = { id: string; templateName: string; displayText: string };
export type AutomaticReturnSettings = { policy: AutomaticReturnPolicy; stages: AutomaticReturnOption[]; channels: AutomaticReturnOption[] };

export function canConfigureAutomaticReturn(access: {
  hasCapability: (capability: string) => boolean; hasModule: (module: TenantModuleId) => boolean;
}) {
  return access.hasCapability("manage_ai") && access.hasCapability("respond_inbox") && access.hasModule("ai") && access.hasModule("crm");
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const id = (value: unknown): value is string => text(value, 200) && Boolean(value.trim()) && !/[\/\\\u0000-\u001f]/.test(value);

export function readAutomaticReturnPolicy(value: unknown): AutomaticReturnPolicy | null {
  if (!object(value) || !(value.revision === null || id(value.revision)) || typeof value.enabled !== "boolean" ||
      (value.hours !== 24 && value.hours !== 48) || !text(value.stageId, 200) || !text(value.siteText, 1024) ||
      !text(value.channelId, 200) || !text(value.templateId, 200)) return null;
  return { revision: value.revision, enabled: value.enabled, stageId: value.stageId, hours: value.hours,
    siteText: value.siteText, channelId: value.channelId, templateId: value.templateId };
}

function options(value: unknown): AutomaticReturnOption[] | null {
  if (!Array.isArray(value) || value.some(item => !object(item) || !id(item.id) || !text(item.label, 500))) return null;
  if (new Set(value.map(item => item.id)).size !== value.length) return null;
  return value.map(item => ({ id: item.id, label: item.label }));
}

export function readAutomaticReturnSettings(value: unknown): AutomaticReturnSettings | null {
  if (!object(value)) return null;
  const policy = readAutomaticReturnPolicy(value.policy), stages = options(value.stages), channels = options(value.channels);
  return policy && stages && channels ? { policy, stages, channels } : null;
}

export function readAutomaticReturnTemplates(value: unknown): AutomaticReturnTemplate[] | null {
  if (!Array.isArray(value) || value.some(item => !object(item) || !id(item.id) || !text(item.templateName, 500) || !text(item.displayText, 16384))) return null;
  if (new Set(value.map(item => item.id)).size !== value.length) return null;
  return value.map(item => ({ id: item.id, templateName: item.templateName, displayText: item.displayText }));
}
