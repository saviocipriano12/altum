import "server-only";
import { buildLegacyTenantEntitlements, hasTenantModule, normalizeTenantEntitlements } from "@/lib/tenant-entitlements";
import { getTenantBillingAccessDenial } from "@/lib/tenant-billing-access";

/** Internal composition only. The webhook coordinator derives this preview
 * from transaction reads and commits it with the original financial service.
 * It is never accepted from an HTTP body or a commercial user's mutation. */
export type AsaasMutationExecution = {
  transaction: FirebaseFirestore.Transaction;
  platform?: {
    tenantId: string;
    tenant: FirebaseFirestore.DocumentData;
    entitlements: FirebaseFirestore.DocumentData | null;
    projection?: { id: string; data: FirebaseFirestore.DocumentData };
  };
};

export function asaasPlannedCrmAccess(execution: AsaasMutationExecution | undefined, tenantId: string) {
  const preview = execution?.platform;
  if (!preview || preview.tenantId !== tenantId) return undefined;
  const entitlements = preview.entitlements
    ? normalizeTenantEntitlements(tenantId, preview.entitlements)
    : buildLegacyTenantEntitlements(tenantId);
  return !getTenantBillingAccessDenial(preview.tenant) && hasTenantModule(entitlements, "crm");
}
