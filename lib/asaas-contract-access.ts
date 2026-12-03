import { getTenantBillingAccessDenial } from "./tenant-billing-access";

/** Project the tenant's effective access and its separate billing lifecycle. */
export function projectAsaasContractAccess(tenant: Record<string, unknown>, now = Date.now()) {
  const billingStatus = typeof tenant.billingStatus === "string" ? tenant.billingStatus.trim().toLowerCase() : "";
  const status = typeof tenant.status === "string" ? tenant.status.trim().toLowerCase() : "";
  const denied = getTenantBillingAccessDenial({ ...tenant, status, billingStatus }, now);
  const accessStatus = denied ? "blocked"
    : billingStatus === "trial" ? "trial"
      : status === "active" || (!status && billingStatus === "active") ? "active" : "pending";

  return {
    accessStatus,
    platformAccessStatus: accessStatus,
    ...(billingStatus ? { billingStatus } : {}),
  };
}
