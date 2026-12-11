import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { normalizeProductOnboarding, type ProductOnboardingState } from "@/lib/product-onboarding-state";

export { normalizeProductOnboarding, onboardingStep, type ProductOnboardingState } from "@/lib/product-onboarding-state";

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function productSetupStatus(onboarding: unknown) {
  const product = record(record(onboarding).product);
  if (product.status === "ready" && !product.hasPendingDraft) return "ready";
  return product.state && typeof product.state === "object" ? "in_progress" : "not_started";
}

export function onboardingContentRevision(state: ProductOnboardingState) {
  return createHash("sha256").update(JSON.stringify([state.company, state.offer, state.sales, state.imports])).digest("hex");
}

export function savedOnboardingRevision(value: unknown) {
  return Object.keys(record(value)).length ? onboardingContentRevision(normalizeProductOnboarding(value)) : null;
}

export function onboardingProfilePatch(state: ProductOnboardingState, actorId: string, actorName: string) {
  const { businessProfileId, ...company } = state.company;
  const profile = {
    name: company.name,
    niche: company.segment,
    location: company.location,
    website: company.website,
    businessProfileId,
    updatedAt: FieldValue.serverTimestamp(),
  };
  return {
    tenant: profile,
    settings: {
      ...profile,
      businessHours: company.businessHours,
      businessContext: {
        version: 1,
        source: "product_onboarding",
        company,
        offer: state.offer,
        sales: state.sales,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: actorId,
      },
      updatedBy: actorId,
      updatedByName: actorName,
    },
  };
}
