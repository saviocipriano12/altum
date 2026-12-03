import "server-only";

import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { getPlatformPlanEntitlements, PLATFORM_TRIAL_ENTITLEMENTS } from "@/lib/platform-plan-entitlements";
import { normalizeTenantEntitlements } from "@/lib/tenant-entitlements";
import type { TenantEntitlementsSnapshot } from "@/lib/tenant-entitlements";

function timestampToMillis(value: unknown) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && "toMillis" in value && typeof (value as { toMillis?: unknown }).toMillis === "function") {
    return Number((value as { toMillis: () => number }).toMillis());
  }
  if (typeof value === "object" && "toDate" in value && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  const parsed = new Date(String(value)).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function hasSameTrialAccess(current: Pick<TenantEntitlementsSnapshot, "modules" | "limits"> | null | undefined) {
  if (!current) return false;
  const expected = PLATFORM_TRIAL_ENTITLEMENTS;
  return Object.entries(expected.modules).every(([key, value]) => current.modules[key as keyof typeof current.modules] === value)
    && Object.entries(expected.limits).every(([key, value]) => current.limits[key as keyof typeof current.limits] === value);
}

function isAdminManagedAccess(current: Pick<TenantEntitlementsSnapshot, "mode" | "entitlementSource"> | null | undefined) {
  const source = String(current?.entitlementSource || "");
  // Registros criados antes de entitlementSource também usavam mode custom
  // na área administrativa. Trials self-service sempre foram gravados com
  // source "trial", portanto mantemos a compatibilidade sem reabrir módulos.
  return source.startsWith("admin_") || (current?.mode === "custom" && source !== "trial");
}

export async function applyPlatformPlanEntitlements(input: {
  tenantId: string;
  planId: unknown;
  source: "trial" | "asaas_webhook" | "asaas_subscription_upgrade" | "asaas_reconciliation" | "admin";
  actorId?: string;
  actorName?: string;
}, transaction?: FirebaseFirestore.Transaction) {
  const tenantId = String(input.tenantId || "").trim();
  if (!tenantId) throw new Error("Tenant obrigatorio para aplicar o plano.");
  const entitlementRef = adminDb.collection("tenant_entitlements").doc(tenantId);
  const currentSnap = await (transaction ? transaction.get(entitlementRef) : entitlementRef.get());
  const current = currentSnap.exists
    ? normalizeTenantEntitlements(tenantId, currentSnap.data() as Record<string, unknown>)
    : null;

  // A reconciliação financeira só confirma cobrança e acesso. Ela não pode
  // apagar módulos que foram liberados manualmente para um cliente.
  if (input.source !== "admin" && isAdminManagedAccess(current)) {
    return current;
  }

  const entitlements = getPlatformPlanEntitlements(input.planId);
  const patch = {
    version: 1,
    tenantId,
    mode: "custom",
    modules: entitlements.modules,
    limits: entitlements.limits,
    entitlementSource: input.source,
    platformPlan: String(input.planId || "essencial"),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: input.actorId || input.source,
    updatedByName: input.actorName || input.source,
  };
  if (transaction) transaction.set(entitlementRef, patch, { merge: true });
  else await entitlementRef.set(patch, { merge: true });
  return entitlements;
}

export async function ensureActiveTrialFullAccess(input: {
  tenantId: string;
  tenantData?: Record<string, unknown>;
  currentEntitlements?: Pick<TenantEntitlementsSnapshot, "modules" | "limits" | "mode" | "entitlementSource" | "isLegacyFallback"> | null;
  actorId?: string;
}) {
  const tenantId = String(input.tenantId || "").trim();
  if (!tenantId) return { activeTrial: false, changed: false, entitlements: null };

  const tenantData = input.tenantData || (
    (await adminDb.collection("tenants").doc(tenantId).get()).data() as Record<string, unknown> | undefined
  ) || {};
  const activeTrial = String(tenantData.billingStatus || "").toLowerCase() === "trial"
    && timestampToMillis(tenantData.trialEndsAt) > Date.now();
  if (!activeTrial) return { activeTrial: false, changed: false, entitlements: null };

  // Um trial dá acesso integral até que a Altum monte uma oferta específica.
  // A partir desse momento, a oferta comercial sempre vence a regra de trial.
  if (input.currentEntitlements && isAdminManagedAccess(input.currentEntitlements)) {
    return { activeTrial: true, changed: false, entitlements: null };
  }

  // Uma leitura de sessão nunca deve reabrir módulos de um contrato já
  // existente. O trial é criado no cadastro; esta reconciliação fica somente
  // para tenants legados que ainda não têm registro de entitlement.
  if (input.currentEntitlements && !input.currentEntitlements.isLegacyFallback) {
    return { activeTrial: true, changed: false, entitlements: null };
  }

  const entitlements = PLATFORM_TRIAL_ENTITLEMENTS;
  if (hasSameTrialAccess(input.currentEntitlements)) {
    return { activeTrial: true, changed: false, entitlements };
  }

  await adminDb.collection("tenant_entitlements").doc(tenantId).set({
    version: 1,
    tenantId,
    mode: "custom",
    modules: entitlements.modules,
    limits: entitlements.limits,
    entitlementSource: "trial",
    platformPlan: String(tenantData.platformPlan || "essencial"),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: input.actorId || "trial_reconciliation",
    updatedByName: "Trial completo Altum",
  }, { merge: true });
  return { activeTrial: true, changed: true, entitlements };
}
