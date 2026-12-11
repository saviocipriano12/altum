import "server-only";
import { getTenantSettings } from "@/lib/server/tenant";
import { assertTenantModule } from "@/lib/server/tenant-entitlements";
import { readTransactionalTenantSettings } from "@/lib/server/tenant-operation-authority";

export class CompanyAiResponsesPaused extends Error {
  constructor() {
    super("As respostas automáticas da IA estão pausadas para esta empresa.");
  }
}

export async function assertCompanyAiResponseAllowed(tenantId: string, tx?: FirebaseFirestore.Transaction) {
  const [, settings] = await Promise.all([
    assertTenantModule(tenantId, "ai", tx),
    tx ? readTransactionalTenantSettings(tx, tenantId) : getTenantSettings(tenantId),
  ]);
  if (settings?.ai?.enabled === false || settings?.ai?.responsePaused === true) {
    throw new CompanyAiResponsesPaused();
  }
}
