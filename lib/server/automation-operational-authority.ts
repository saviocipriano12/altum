import type { Transaction } from "firebase-admin/firestore";
import { adminDb } from "@/app/lib/server/firebase-admin";
import { buildLegacyTenantEntitlements, hasTenantModule, normalizeTenantEntitlements } from "@/lib/tenant-entitlements";
import { getTenantBillingAccessDenial } from "@/lib/tenant-billing-access";
import { TenantAccessError } from "@/lib/server/tenant";

export class AutomationOperationalAuthorityError extends TenantAccessError {
  constructor() { super("automation_operational_denied", "CRM_STAGE_AUTOMATION_OPERATIONAL_REVOKED: automacoes indisponiveis para esta empresa."); }
}

/** Quota measures volume; it never authorizes an operational effect. Keep the
 * entitlement/billing reads in the same transaction as each effect/attempt. */
export async function assertAutomationOperationalAuthority(tenantId: string, transaction?: Transaction) {
  if (!tenantId || tenantId !== tenantId.trim() || tenantId.includes("/")) throw new AutomationOperationalAuthorityError();
  const check = async (tx: Transaction) => {
    const [tenant, entitlement] = await Promise.all([
      tx.get(adminDb.collection("tenants").doc(tenantId)),
      tx.get(adminDb.collection("tenant_entitlements").doc(tenantId)),
    ]);
    if (!tenant.exists || getTenantBillingAccessDenial(tenant.data() || {})) throw new AutomationOperationalAuthorityError();
    const entitlements = entitlement.exists ? normalizeTenantEntitlements(tenantId, entitlement.data() || {}) : buildLegacyTenantEntitlements(tenantId);
    if (!hasTenantModule(entitlements, "automation")) throw new AutomationOperationalAuthorityError();
  };
  if (transaction) await check(transaction); else await adminDb.runTransaction(check);
}
