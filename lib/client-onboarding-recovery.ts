import { normalizeProductOnboarding, type ProductOnboardingState } from "./product-onboarding-state";

export type OnboardingRecovery = {
  state: ProductOnboardingState;
  baseRevision: string | null;
  attemptedStep: number | null;
};

type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type SavedDraft = { revision: string | null; state: ProductOnboardingState };

export function onboardingRecoveryKey(tenantId?: string, userId?: string) {
  return tenantId && userId ? JSON.stringify(["cyprian:onboarding-recovery:v1", tenantId, userId]) : null;
}

export function readOnboardingRecovery(key: string, storage?: StorageAccess): OnboardingRecovery | null {
  try {
    const raw = (storage ?? window.sessionStorage).getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<OnboardingRecovery> | null;
    if (!saved?.state || typeof saved.state !== "object" || Array.isArray(saved.state) ||
      (saved.baseRevision !== null && typeof saved.baseRevision !== "string") ||
      (saved.attemptedStep !== null && (typeof saved.attemptedStep !== "number" || !Number.isInteger(saved.attemptedStep) ||
        saved.attemptedStep < 1 || saved.attemptedStep > 6))) return null;
    return { state: normalizeProductOnboarding(saved.state), baseRevision: saved.baseRevision, attemptedStep: saved.attemptedStep };
  } catch {
    return null;
  }
}

export function writeOnboardingRecovery(key: string, draft: OnboardingRecovery | null, storage?: StorageAccess) {
  try {
    const target = storage ?? window.sessionStorage;
    if (draft) target.setItem(key, JSON.stringify(draft));
    else target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function onboardingRecoveryStatus(recovery: OnboardingRecovery, saved: SavedDraft) {
  const expected = normalizeProductOnboarding({
    ...recovery.state, currentStep: recovery.attemptedStep ?? recovery.state.currentStep,
  });
  // The shared content revision excludes navigation. Verify the requested step too.
  if (saved.revision !== null && JSON.stringify(normalizeProductOnboarding(saved.state)) === JSON.stringify(expected)) return "saved";
  return recovery.baseRevision === saved.revision ? "unsaved" : "conflict";
}
