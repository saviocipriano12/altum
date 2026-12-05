import { readClientPreference, removeClientPreference, writeClientPreference } from "./client-storage";
import { getDefaultPlatformPlan, type PlatformPlanId } from "./platform-plans";

export const REGISTRATION_LOGIN_HREF = "/cliente/login?retomarCadastro=1";

type RegistrationDraft = { companyName: string; planId: PlatformPlanId };

const draftLifetime = 7 * 24 * 60 * 60 * 1000;
const draftKey = (uid: string) => `cyprian:registration:${uid}`;

export function registrationPlan(value: unknown): PlatformPlanId {
  const plan = getDefaultPlatformPlan(value);
  return plan?.active && plan.trialEligible && plan.checkoutEnabled ? plan.id : "essencial";
}

export function readRegistrationDraft(uid: string): RegistrationDraft | null {
  const raw = readClientPreference(draftKey(uid));
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (typeof saved?.savedAt === "number" && saved.savedAt <= Date.now() && Date.now() - saved.savedAt < draftLifetime &&
      typeof saved.companyName === "string" && saved.companyName.trim()) {
      return { companyName: saved.companyName.trim().slice(0, 180), planId: registrationPlan(saved.planId) };
    }
  } catch { /* The older value can be discarded without affecting a registration. */ }
  clearRegistrationDraft(uid);
  return null;
}

export function saveRegistrationDraft(uid: string, draft: RegistrationDraft) {
  writeClientPreference(draftKey(uid), JSON.stringify({ companyName: draft.companyName, planId: draft.planId, savedAt: Date.now() }));
}

export function clearRegistrationDraft(uid: string) {
  removeClientPreference(draftKey(uid));
}
