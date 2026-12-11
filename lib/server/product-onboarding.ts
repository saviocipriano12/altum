import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import type { BusinessBlueprintInput } from "@/lib/business-blueprint";
import { normalizeBusinessProfileId } from "@/lib/business-profiles";
import { inferSalesMotion, type SalesMotion } from "@/lib/sales-journey";

export function onboardingStep(value: unknown) {
  const step = Math.trunc(Number(value));
  return Number.isFinite(step) ? Math.max(1, Math.min(6, step)) : 1;
}

function clean(value: unknown, max = 80) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function productSetupStatus(onboarding: unknown) {
  const product = record(record(onboarding).product);
  if (product.status === "ready" && !product.hasPendingDraft) return "ready";
  return product.state && typeof product.state === "object" ? "in_progress" : "not_started";
}

function cleanLines(value: unknown, maxItems = 12, maxLength = 180) {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\n|;/) : [];
  return items.map((item) => clean(item, maxLength)).filter(Boolean).slice(0, maxItems);
}

export function normalizeProductOnboarding(value: unknown) {
  const data = record(value);
  const company = record(data.company);
  const offer = record(data.offer);
  const sales = record(data.sales);
  const imports = record(data.imports);
  const offeringType = clean(offer.offeringType, 20).toLowerCase();
  const serviceStyle = clean(sales.serviceStyle, 30).toLowerCase();
  const salesMotion = clean(sales.salesMotion, 30).toLowerCase();
  const normalizedSalesMotion = ["consultative", "appointment", "store_visit", "assisted_purchase", "direct_checkout", "digital_delivery"].includes(salesMotion)
    ? salesMotion
    : inferSalesMotion({
        lead: {},
        settings: {
          niche: company.segment,
          businessProfileId: company.businessProfileId,
          businessContext: { company, offer, sales },
        },
      });
  return {
    currentStep: onboardingStep(data.currentStep),
    company: {
      name: clean(company.name, 180),
      segment: clean(company.segment, 120),
      location: clean(company.location, 240),
      website: clean(company.website, 300),
      instagram: clean(company.instagram, 120),
      description: clean(company.description, 1200),
      audience: clean(company.audience, 500),
      businessHours: clean(company.businessHours, 300),
      toneOfVoice: clean(company.toneOfVoice, 180),
      businessProfileId: normalizeBusinessProfileId(company.businessProfileId),
    },
    offer: {
      offeringType: (offeringType === "products" || offeringType === "services" || offeringType === "both" ? offeringType : "both") as BusinessBlueprintInput["offer"]["offeringType"],
      summary: clean(offer.summary, 1000),
      paymentMethods: clean(offer.paymentMethods, 500),
      deliveryPolicy: clean(offer.deliveryPolicy, 700),
      exchangePolicy: clean(offer.exchangePolicy, 700),
      warrantyPolicy: clean(offer.warrantyPolicy, 700),
    },
    sales: {
      salesMotion: normalizedSalesMotion as SalesMotion,
      operationNarrative: clean(sales.operationNarrative, 2400),
      salesCycle: clean(sales.salesCycle, 80),
      averageTicket: clean(sales.averageTicket, 80),
      leadSources: cleanLines(sales.leadSources, 12, 100),
      serviceStyle: (serviceStyle === "human" || serviceStyle === "ai_assisted" || serviceStyle === "ai_first" ? serviceStyle : "ai_assisted") as NonNullable<BusinessBlueprintInput["sales"]["serviceStyle"]>,
      goals: cleanLines(sales.goals, 8, 180),
      commonQuestions: cleanLines(sales.commonQuestions, 20, 300),
      specialRules: cleanLines(sales.specialRules, 20, 300),
    },
    imports: {
      spreadsheet: imports.spreadsheet === true,
      catalog: imports.catalog === true,
      website: imports.website === true,
      ecommerce: imports.ecommerce === true,
    },
  };
}

export type ProductOnboardingState = ReturnType<typeof normalizeProductOnboarding>;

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
